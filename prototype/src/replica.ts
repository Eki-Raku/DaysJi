import type { Data, Entry, Plan, Chain } from './types'

export type Session = { token: string; userId: string; email: string; deviceId: string }
export type Profile = Omit<Session, 'token'> & {
  devices: { id: string; name: string }[]
  ai: boolean
  configured: boolean
  provider: string
  retention: string
}
export type Digest = {
  id: string
  version: number
  status: 'ready' | 'pending' | 'failed'
  tags?: string[]
  object?: string
  action?: string
  summary?: string
  state?: 'fact' | 'pending' | 'negative'
  evidence?: string
}
export type Flags = {
  due: boolean
  memory: boolean
  month: boolean
  year: boolean
  delivery: string
  omitted: string[]
  timeZone?: string
  deviceIds?: string[]
}
type Kind = 'entry' | 'plan' | 'chain' | 'preferences' | 'vault' | 'envelope'
export type Row = {
  kind: Kind
  id: string
  version: number
  deleted: boolean
  value: object | null
  device?: string
  timestamp?: number
}
export type Change = Omit<Row, 'version'> & { base: number; opId: string }
export type Response = { items: Row[]; conflicts: Row[] }
export type Replica = {
  versions: Record<string, { version: number; hash: string }>
  conflicts: Row[]
  removed: Entry[]
  modified?: number
  synced?: number
  dirty?: boolean
  cloud?: boolean
  optOut?: boolean
  results?: Digest[]
  queue?: string[]
  clear?: boolean
}
export const fresh = (): Replica => ({ versions: {}, conflicts: [], removed: [] })
export const keyOf = (r: Pick<Row, 'kind' | 'id'>) => r.kind + '/' + r.id
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return (
    '{' +
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
      .join(',') +
    '}'
  )
}
export async function fingerprint(data: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(data)))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function publicRows(data: Data, p: Flags): Row[] {
  const ordinary = data.entries.filter((e) => !e.private)
  const ids = new Set(ordinary.map((e) => e.id))
  const row = (kind: Kind, id: string, value: object): Row => ({
    kind,
    id,
    value,
    version: 0,
    deleted: false,
  })
  const visible = (id: string) => ids.has(id)
  return [
    ...ordinary.map(({ draftRemind, draftChain, ...e }) =>
      row('entry', e.id, { ...e, source: e.source && visible(e.source) ? e.source : undefined }),
    ),
    ...data.plans
      .filter((x) => !x.private)
      .map((x) =>
        row('plan', x.id, {
          ...x,
          source: x.source && visible(x.source) ? x.source : undefined,
          completed: x.completed?.filter(visible),
        }),
      ),
    ...data.chains
      .filter((x) => !x.private)
      .map((x) => row('chain', x.id, { ...x, ids: x.ids.filter(visible) })),
    row('preferences', 'main', {
      due: p.due,
      memory: p.memory,
      month: p.month,
      year: p.year,
      delivery: p.delivery,
      omitted: p.omitted.filter((k) => visible(k.replace(/^\d{4}(-\d{2})?-/, ''))),
      timeZone: p.timeZone,
      deviceIds: p.deviceIds,
    }),
  ]
}

export function hydrate<T extends Flags>(rows: Row[], data: Data, pref: T) {
  const live = rows.filter((r) => !r.deleted && r.value && !('private' in r.value && r.value.private))
  function extract<T extends { id: string; private?: boolean }>(kind: Kind, all: T[]): T[] {
    const records = live.filter((r) => r.kind === kind).map((r) => r.value as T)
    return [...records, ...all.filter((r) => r.private)]
  }
  const entries = extract<Entry>('entry', data.entries)
  const ids = new Set(entries.filter((e) => !e.private).map((e) => e.id))
  const plans = extract<Plan>('plan', data.plans).map((p) =>
    p.private
      ? p
      : {
          ...p,
          source: p.source && ids.has(p.source) ? p.source : undefined,
          completed: p.completed?.filter((id) => ids.has(id)),
        },
  )
  const chains = extract<Chain>('chain', data.chains).map((c) =>
    c.private ? c : { ...c, ids: c.ids.filter((id) => ids.has(id)) },
  )
  const settings = live.find((r) => r.kind === 'preferences')?.value as Flags | undefined
  const options: T = { ...pref }
  if (settings) {
    const { due, memory, month, year, delivery, timeZone, deviceIds, omitted } = settings
    const hidden = pref.omitted.filter((k) => entries.some((e) => e.private && k.endsWith('-' + e.id)))
    Object.assign(options, {
      due,
      memory,
      month,
      year,
      delivery,
      timeZone,
      deviceIds,
      omitted: [...omitted, ...hidden],
    })
  }
  return { data: { entries, plans, chains }, pref: options }
}

// An absent row means deletion only when this device saw the earlier live version.
export async function reconcile(local: Row[], remote: Row[], meta: Replica, scope: string) {
  const changes: Change[] = [],
    conflicts: Row[] = [],
    merged: Row[] = []
  const next = { ...meta.versions }
  const removed = [...meta.removed]
  const own = new Map(local.map((row) => [keyOf(row), row]))
  const incoming = new Map(
    remote.filter((r) => r.kind !== 'vault' && r.kind !== 'envelope').map((r) => [keyOf(r), r]),
  )
  const keys = [...new Set([...own.keys(), ...incoming.keys(), ...Object.keys(meta.versions)])]
  for (const key of keys) {
    const here = own.get(key)
    const there = incoming.get(key)
    const previous = meta.versions[key]
    if (!there && previous) throw Error('同步清单不完整，已保留本机副本')
    const value = here?.value ?? null
    const hash = here ? await fingerprint(value) : ''
    const other = there && !there.deleted ? await fingerprint(there.value) : ''
    if (there && there.version < (previous?.version || 0)) throw Error('服务版本较旧，已保留本机副本')
    if (
      there &&
      (there.deleted ||
        hash === other ||
        hash === (previous?.hash ?? '') ||
        (!previous && there.kind === 'preferences'))
    ) {
      if (
        there.deleted &&
        here?.kind === 'entry' &&
        previous?.hash !== hash &&
        !removed.some((e) => e.id === here.id)
      )
        removed.push(here.value as Entry)
      next[key] = { version: there.version, hash: other }
      if (!there.deleted) merged.push(there)
      continue
    }
    // Deleting locally suppresses older remote edits. Concurrent edits are always presented.
    if (here && there && there.version !== (previous?.version ?? 0)) {
      merged.push(here)
      conflicts.push(there)
      continue
    }
    const row = here || there
    if (!row) continue
    const base = there?.version ?? 0
    const opId = await fingerprint([scope, key, base, hash])
    changes.push({ opId, kind: row.kind, id: row.id, base, deleted: !here, value })
    if (here) merged.push(here)
  }
  return { changes, merged, meta: { ...meta, versions: next, removed, conflicts } }
}

// A rolling completion and its recalculated due date are one user decision.
export function completionConflict(meta: Replica, data: Data, entry: Row) {
  if (entry.kind !== 'entry' || !entry.value) return
  const local = data.entries.find((e) => !e.private && e.id === entry.id)
  if (!local || local.date === (entry.value as Entry).date) return
  const plan = data.plans.find(
    (p) =>
      !p.private &&
      p.completed?.includes(entry.id) &&
      meta.conflicts.some(
        (r) => r.kind === 'plan' && r.id === p.id && (r.value as Plan | null)?.completed?.includes(entry.id),
      ),
  )
  if (!plan) return
  const row = meta.conflicts.find((r) => r.kind === 'plan' && r.id === plan.id)!
  return { plan, row, remote: row.value as Plan }
}

export async function settle(meta: Replica, row: Row, useRemote: boolean, rows: Row[]) {
  const key = keyOf(row)
  const versions = { ...meta.versions, [key]: { version: row.version, hash: await fingerprint(row.value) } }
  const chosen = useRemote ? [...rows.filter((item) => keyOf(item) !== key), row] : rows
  return {
    rows: chosen,
    meta: { ...meta, dirty: true, versions, conflicts: meta.conflicts.filter((item) => keyOf(item) !== key) },
  }
}

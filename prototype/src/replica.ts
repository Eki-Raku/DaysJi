import type { Data, Entry, Plan, Chain, ReviewCover } from './types'
import { isMotif, motifLabels } from './composerLogic.ts'

export type Session = { provider?: 'google'; token: string; userId: string; email: string; deviceId: string }
export type Profile = Omit<Session, 'token'> & {
  devices: { id: string; name: string }[]
  ai: boolean
  aiEpoch?: number
  syncPages?: number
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
  people?: string[]
  places?: string[]
  objects?: string[]
  eventTime?: { text: string; date?: string }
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
const kinds = ['entry', 'plan', 'chain', 'preferences'] as const
type Kind = typeof kinds[number]
const isOrdinaryKind = (kind: string): kind is Kind => kinds.some((ordinary) => ordinary === kind)
export const isOrdinaryRow = (row: Pick<Row, 'kind' | 'value'>) =>
  isOrdinaryKind(row.kind) && !(row.value as { private?: boolean } | null)?.private
export type Row = {
  kind: Kind
  id: string
  version: number
  deleted: boolean
  value: object | null
  device?: string
  timestamp?: number
  withdrawn?: boolean
}
export type Change = Pick<Row, 'kind' | 'id' | 'deleted' | 'value'> & {
  base: number
  opId: string
  withdraw?: boolean
}
export type Response = { items: Row[]; conflicts: Row[] }
export type Replica = {
  versions: Record<string, { version: number; hash: string; completed?: string[] }>
  conflicts: Row[]
  removed: Entry[]
  modified?: number
  synced?: number
  dirty?: boolean
  cloud?: boolean
  aiEpoch?: number
  blockedTransfers?: Record<string, Row[]>
  optOut?: boolean
  results?: Digest[]
  queue?: string[]
  clear?: boolean
  deletions?: Record<string, true>
  transfers?: Record<string, true>
  importing?: string
  legacyMissing?: boolean
  previousReceiver?: string // Device-local evidence retained with the signed-out account shelf.
}
export const fresh = (): Replica => ({ versions: {}, conflicts: [], removed: [] })
export const keyOf = (r: Pick<Row, 'kind' | 'id'>) => r.kind + '/' + r.id
export const preferencesKey = 'preferences/main'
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

const coverId = /^review-cover:(period|chain):[a-f0-9]{64}$/
export const isReviewCoverRow = (r: Pick<Row, 'kind' | 'id'>) => r.kind === 'chain' && coverId.test(r.id)

export async function reviewCoverId(kind: ReviewCover['kind'], target: string) {
  return 'review-cover:' + kind + ':' + await fingerprint(target)
}

// Keep cover rows dormant in older clients, which already ignore frozen chains.
export function reviewCoverRows(covers: ReviewCover[] = []): Row[] {
  return covers.map(({ id, kind, target, icon, private: priv }) => ({
    kind: 'chain',
    id,
    version: 0,
    deleted: false,
    value: {
      id, ids: [], hidden: true, frozen: true, private: priv,
      name: (kind === 'period' ? target : '事件链') + '封面 · ' + (isMotif(icon) ? motifLabels[icon] : '自动'),
      reviewCover: { target, icon },
    },
  }))
}

export function readReviewCovers(rows: Row[]) {
  const covers = rows.flatMap((row): ReviewCover[] => {
    if (!isReviewCoverRow(row) || row.deleted || !row.value) return []
    const kind = coverId.exec(row.id)![1] as ReviewCover['kind']
    const value = row.value as { private?: true; reviewCover?: { target: string; icon: unknown } }
    const cover = value.reviewCover
    if (typeof cover?.target !== 'string') return []
    return [{
      id: row.id, kind, target: cover.target, icon: isMotif(cover.icon) ? cover.icon : null,
      ...(value.private ? { private: true } : {}),
    }]
  })
  return covers.length ? { reviewCovers: covers } : {}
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
    ...ordinary.map(({ draftRemind, draftChain, factBlocked, ...e }) =>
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
    ...reviewCoverRows(data.reviewCovers?.filter((cover) => !cover.private)),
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
  const live = rows.filter((r) => isOrdinaryRow(r) && !r.deleted && r.value)
  function extract<T extends { id: string; private?: boolean }>(kind: Kind, all: T[]): T[] {
    const records = live.filter((r) => r.kind === kind && !isReviewCoverRow(r)).map((r) => r.value as T)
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
  const covers = [
    ...(readReviewCovers(live).reviewCovers ?? []),
    ...(data.reviewCovers?.filter((cover) => cover.private) ?? []),
  ]
  return {
    data: { entries, plans, chains, ...(covers.length ? { reviewCovers: covers } : {}) },
    pref: options,
  }
}

export function recordDeletions(meta: Replica, before: Row[], after: Row[]) {
  const remaining = new Set(after.map(keyOf))
  const deletions = { ...meta.deletions }
  for (const row of before) {
    const key = keyOf(row)
    if (!remaining.has(key)) deletions[key] = true
  }
  return Object.keys(deletions).length ? deletions : undefined
}

export async function versionOf(row: Row) {
  return {
    version: row.version,
    hash: row.deleted ? '' : await fingerprint(row.value),
    ...(row.kind === 'plan' && !row.deleted ? { completed: (row.value as Plan).completed || [] } : {}),
  }
}

// A deletion intent survives even if the initial upload was never acknowledged.
export async function reconcile(local: Row[], remote: Row[], meta: Replica, scope: string) {
  const changes: Change[] = [],
    conflicts: Row[] = [],
    merged: Row[] = []
  const next = Object.fromEntries(Object.entries(meta.versions).filter(([key]) => isOrdinaryKind(key.split('/')[0])))
  const hidden = new Set(remote.filter((r) => r.kind === 'entry' && r.deleted && r.withdrawn).map((r) => r.id))
  const removed = meta.removed.filter((entry) => !entry.private && !hidden.has(entry.id))
  const deletions = Object.fromEntries(Object.entries(meta.deletions || {}).filter(([key]) => isOrdinaryKind(key.split('/')[0])))
  let legacyMissing = false
  const own = new Map(local.filter(isOrdinaryRow).map((row) => [keyOf(row), row]))
  const incoming = new Map(remote.filter(isOrdinaryRow).map((row) => [keyOf(row), row]))
  const keys = [...new Set([...own.keys(), ...incoming.keys(), ...Object.keys(next), ...Object.keys(deletions)])]
  for (const key of keys) {
    const here = own.get(key)
    const there = incoming.get(key)
    const previous = next[key]
    if (there && there.version < (previous?.version || 0)) throw Error('服务版本较旧，已保留本机副本')
    if (deletions[key]) {
      const pendingTransfer = key.startsWith('entry/') && meta.transfers?.[key.slice(6)]
      if (there?.deleted && (!pendingTransfer || there.withdrawn)) {
        next[key] = await versionOf(there)
        delete deletions[key]
      } else {
        const [kind, ...parts] = key.split('/')
        const id = parts.join('/')
        const base = there?.version ?? 0
        if (!isOrdinaryKind(kind)) continue
        changes.push({ kind, id, base, deleted: true, value: null,
          opId: await fingerprint([scope, key, base, 'delete']) })
      }
      continue
    }
    if (!there && previous) throw Error('同步清单不完整，已保留本机副本')
    if (!here && there?.kind === 'entry' && !there.deleted && previous?.hash) {
      // A pre-upgrade absence could also be an unrecorded move to a locked private area.
      legacyMissing = true
      continue
    }
    const value = here?.value ?? null
    const hash = here ? await fingerprint(value) : ''
    const other = there && !there.deleted ? await fingerprint(there.value) : ''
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
        !hidden.has(here.id) &&
        previous?.hash !== hash &&
        !removed.some((e) => e.id === here.id)
      )
        removed.push(here.value as Entry)
      next[key] = await versionOf(there)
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
  // Both copies can end or advance the same period to an identical plan value
  // while its deterministic completion record disagrees on the actual date.
  const conflictingKeys = new Set(conflicts.map(keyOf))
  for (const there of incoming.values()) {
    if (there.kind !== 'plan' || there.deleted || !there.value) continue
    const key = keyOf(there)
    if (conflictingKeys.has(key)) continue
    const here = own.get(key)
    const plan = here?.value as Plan | undefined
    const remotePlan = there.value as Plan
    const id = plan?.completed?.at(-1)
    if (!id || id !== remotePlan.completed?.at(-1)) continue
    const entryKey = 'entry/' + id
    if (!conflictingKeys.has(entryKey) || canonical(plan) !== canonical(remotePlan)) continue
    const previous = meta.versions[key]
    if (previous?.completed?.includes(id) && meta.versions[entryKey]) continue
    const localEntry = own.get(entryKey)?.value as Entry | undefined
    const remoteEntry = incoming.get(entryKey)?.value as Entry | undefined
    if (!localEntry || !remoteEntry || localEntry.date === remoteEntry.date) continue
    conflicts.push(there)
    // Keep the acknowledged period baseline until both conflict rows are settled.
    if (previous) next[key] = previous
    else delete next[key]
  }
  return { changes, merged, meta: { ...meta, versions: next, removed, conflicts, deletions, legacyMissing } }
}

// Pair the competing completions of the same plan even if the original records differ.
export function completionConflict(meta: Replica, data: Data, item: Row, remoteRows: Row[] = []) {
  if ((item.kind !== 'entry' && item.kind !== 'plan') || !item.value) return
  for (const row of meta.conflicts) {
    if (row.kind !== 'plan' || !row.value || (item.kind === 'plan' && item.id !== row.id)) continue
    const plan = data.plans.find((p) => !p.private && p.id === row.id)
    const remote = row.value as Plan
    if (!plan) continue
    const old = meta.versions[keyOf(row)]?.completed
    const latest = (ids?: string[]) => (old ? ids?.filter((id) => !old.includes(id)) : ids)?.at(-1)
    const sharedEdit = meta.conflicts.find((r) =>
      r.kind === 'entry' && plan.completed?.includes(r.id) && remote.completed?.includes(r.id),
    )?.id
    const localId = latest(plan.completed) ?? sharedEdit
    const remoteId = latest(remote.completed) ?? sharedEdit
    if (!localId || !remoteId || (item.kind === 'entry' && (localId !== item.id || remoteId !== item.id)))
      continue
    if (!plan.completed?.includes(localId) || !remote.completed?.includes(remoteId)) continue
    const here = data.entries.find((e) => !e.private && e.id === localId)
    const remoteEntry = [...meta.conflicts, ...remoteRows].find(
      (r) => r.kind === 'entry' && r.id === remoteId && !r.deleted,
    )
    const there = (remoteEntry?.value as Entry | undefined) ??
      data.entries.find((e) => !e.private && e.id === remoteId)
    if (here && there && (localId !== remoteId || here.date !== there.date))
      return { plan, row, remote, here, there, entryConflict: meta.conflicts.find(
        (r) => r.kind === 'entry' && r.id === localId && localId === remoteId,
      ) }
  }
}

export async function settle(meta: Replica, row: Row, useRemote: boolean, rows: Row[]) {
  const key = keyOf(row)
  const versions = { ...meta.versions, [key]: await versionOf(row) }
  const chosen = useRemote ? [...rows.filter((item) => keyOf(item) !== key), row] : rows
  return {
    rows: chosen,
    meta: { ...meta, dirty: true, versions, conflicts: meta.conflicts.filter((item) => keyOf(item) !== key) },
  }
}

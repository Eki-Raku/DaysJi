import type { Plan } from './types'
import { detachPlanEntry } from './composerLogic'
import { uid } from './model'
import { native } from './native'
import { blank, partition, type Journal } from './journal'
import {
  type Session,
  type Response,
  type Row,
  type Profile,
  type Replica,
  type Digest,
  type Change,
  type Flags,
  completionConflict,
  canonical,
  isOrdinaryRow,
  fingerprint,
  keyOf,
  preferencesKey,
  versionOf,
  publicRows,
  reconcile,
  hydrate,
  fresh,
  settle,
} from './replica'
import { activeReminderDevices } from './reminderTargets'
import { importReview, mergeImport, type Decisions } from './syncReview'

export function request<T>(op: string, body: object = {}, login?: Session) {
  return native('cloud', { op, body, token: login?.token }) as Promise<T>
}

export async function requestSync(login: Session, changes?: Change[]): Promise<Response> {
  if (changes?.some((change) => !isOrdinaryRow(change))) throw Error('同步请求包含不支持的资料')
  const response = await request<Response>('sync', changes ? { changes } : {}, login)
  return { items: response.items.filter(isOrdinaryRow), conflicts: response.conflicts.filter(isOrdinaryRow) }
}

const sessionErrors = new Set(['登录已失效，请重新登录', '请重新登录', '请先登录', '云端请求未成功（401）'])
export function isSessionError(error: unknown) {
  return error instanceof Error && sessionErrors.has(error.message)
}

export async function requestProfile(user: Session) {
  const profile = await request<Profile>('me', {}, user)
  if (profile.userId !== user.userId || profile.deviceId !== user.deviceId) throw Error('请重新登录')
  return profile
}

function shelf(s: Journal) {
  const { data, pref, drafts, providers, meta } = partition(s, false)
  return { data, pref, drafts, providers, meta }
}
export function previewImport(s: Journal, login: Session, remote: Row[]) {
  const account = s.shelves?.[login.userId] || blank()
  const server = remote.filter((row) => isOrdinaryRow(row) && row.kind !== 'preferences')
  const withdrawn = new Set(server.filter((row) => row.kind === 'entry' && row.deleted && row.withdrawn).map(keyOf))
  const importable = (row: Row) => row.kind !== 'preferences' && !withdrawn.has(keyOf(row))
  const cached = getRows(account).filter(importable)
  const local = getRows(s).filter(importable)
  const known = new Map(cached.map((row) => [keyOf(row), row]))
  const serverKeys = new Set(server.map(keyOf))
  const target = [...server, ...cached.filter((row) => !serverKeys.has(keyOf(row)))]
  return { local, server, target, known, reviews: importReview(local, target) }
}

export async function prepareImport(s: Journal, login: Session, remote: Row[], decisions: Decisions) {
  const preview = previewImport(s, login, remote)
  const account = s.shelves?.[login.userId] || blank()
  const source = await fingerprint(shelf(s))
  const versions = { ...account.meta?.versions }
  const merged = mergeImport(preview.local, preview.target, preview.reviews, decisions)
  const touched = new Set(preview.local.map(keyOf))
  const cloudRows = new Map(preview.server.map((row) => [keyOf(row), row]))
  for (const [key, cached] of preview.known) {
    const cloud = cloudRows.get(key)
    if (cloud && canonical(cached.value) !== canonical(cloud.value) &&
        (account.meta?.versions[key]?.hash !== await fingerprint(cached.value))) touched.delete(key)
  }
  for (const item of preview.reviews) {
    const row = item.remote!
    if (row.version > 0 && decisions[item.key] !== 'both' && !row.deleted) {
      const current = preview.known.get(keyOf(row))
      const previous = account.meta?.versions[keyOf(row)]
      if (current && canonical(current.value) !== canonical(row.value) &&
          (!previous || previous.hash !== await fingerprint(current.value))) {
        if (decisions[item.key] === 'merge')
          throw Error('此账号还有未同步的修改，请先进入账号核对，再合入本机记录')
        // An unsynced account edit remains the local side of the regular conflict.
        touched.delete(keyOf(row))
      } else {
        versions[keyOf(row)] = await versionOf(row)
        touched.add(keyOf(row))
      }
    }
  }
  const rows = new Map(preview.known)
  for (const row of merged) {
    const key = keyOf(row)
    if (!row.deleted && (touched.has(key) || row.version === 0)) rows.set(key, row)
  }
  return { rows: [...rows.values()], source, versions }
}

export function signIn(s: Journal, session: Session, merge: boolean, prepared?: Awaited<ReturnType<typeof prepareImport>>): Journal {
  if (s.session) throw Error('请先退出当前账号')
  const shelves = { ...s.shelves }
  const guest = shelf(s)
  const account = shelves[session.userId] || blank()
  delete shelves[session.userId]
  shelves.local = guest
  const first = account.meta === undefined
  const importNow = merge && !account.meta?.importing
  const pref = first && importNow ? guest.pref : account.pref
  const deviceIds = pref.deviceIds || [session.deviceId]
  const data = importNow
    ? hydrate(prepared?.rows ?? mergeImport(
        getRows(guest).filter((row) => row.kind !== 'preferences'),
        getRows(account).filter((row) => row.kind !== 'preferences'),
        previewImport(s, session, []).reviews, {},
      ), account.data, account.pref).data
    : account.data
  return {
    ...account,
    shelves,
    session,
    meta: { ...(account.meta || fresh()), dirty: true,
      ...(importNow ? { importing: prepared?.source ?? 'retained', versions: prepared?.versions ?? account.meta?.versions ?? {} } : {}),
    },
    data,
    drafts: importNow ? [...account.drafts, ...guest.drafts.filter((row) => !account.drafts.some((e) => e.id === row.id))] : account.drafts,
    pref: {
      ...pref,
      deviceIds,
      theme: s.pref.theme,
      timeZone: pref.timeZone || (first ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined),
    },
  }
}
export function signOut(s: Journal, deleted = false): Journal {
  if (!s.session) return s
  const shelves = { ...s.shelves },
    guest = shelves.local || blank()
  delete shelves.local
  if (!deleted) {
    const account = shelf(s)
    const ids = account.pref.deviceIds
    const previousReceiver = ids?.includes(s.session.deviceId) ? s.session.deviceId :
      ids?.length === 1 && ids[0] === account.meta?.previousReceiver ? account.meta.previousReceiver : undefined
    if (previousReceiver || account.meta?.previousReceiver)
      account.meta = { ...(account.meta || fresh()), previousReceiver }
    shelves[s.session.userId] = account
  }
  return { ...guest, pref: { ...guest.pref, theme: s.pref.theme }, shelves }
}

export const getRows = (s: Journal) => publicRows(s.data, s.pref)
type ReferenceValue = { source?: string; completed?: string[]; ids?: string[]; omitted?: string[] }
const omissionEntry = (item: string) => item.replace(/^\d{4}(-\d{2})?-/, '')

function referencesEntry(row: Pick<Row, 'value' | 'deleted' | 'kind'>, id: string) {
  if (row.deleted || !row.value) return false
  const value = row.value as ReferenceValue
  return value.source === id || value.completed?.includes(id) || value.ids?.includes(id) ||
    value.omitted?.some((item) => omissionEntry(item) === id)
}

export async function resolveTransferPlan(
  state: Journal, row: Row, choice: 'move' | 'detach' | 'cancel',
): Promise<Journal> {
  const meta = state.meta
  const pending = meta?.blockedTransfers
  const ids = Object.keys(pending || {}).filter((id) =>
    pending?.[id].some((item) => canonical(item) === canonical(row)),
  )
  if (!meta || !pending || row.kind !== 'plan' || !row.value || !ids.length)
    throw Error('关联计划已变化，请重新核对')
  const plan = row.value as Plan
  const originalIds = new Set(ids)
  const targets = state.transferTargets ?? {}
  if (choice === 'move' && ids.some((id) => !state.data.entries.some((entry) => entry.private && entry.id === targets[id])))
    throw Error('请先解锁私密区并核对加密记录')
  const key = keyOf(row)
  const deletions = { ...meta.deletions }
  if (choice !== 'detach') deletions[key] = true
  else delete deletions[key]
  const blockedTransfers = Object.fromEntries(Object.entries(pending)
    .map(([id, rows]) => [id, rows.filter((item) => keyOf(item) !== key)] as const)
    .filter(([, rows]) => rows.length))
  const updated: Replica = {
    ...meta,
    versions: { ...meta.versions, [key]: await versionOf(row) },
    conflicts: meta.conflicts.filter((item) => keyOf(item) !== key),
    deletions, blockedTransfers, dirty: true, modified: Date.now(),
  }
  const plans = state.data.plans.filter((item) => item.id !== row.id || item.private)
  if (choice === 'move') plans.push({
    ...plan, id: uid(), private: true,
    source: plan.source && originalIds.has(plan.source) ? targets[plan.source] : undefined,
    completed: plan.completed?.filter((id) => originalIds.has(id)).map((id) => targets[id]),
  })
  if (choice === 'detach') plans.push(ids.reduce(detachPlanEntry, plan))
  return { ...state, data: { ...state.data, plans }, meta: updated }
}

export async function syncBook(
  start: Journal,
  valid: () => boolean,
  progress?: (confirmed: number, total: number) => void,
  loadProfile = requestProfile,
) {
  const user = start.session!
  let meta = start.meta || fresh()
  const check = () => {
    if (!valid()) throw Error('资料已更新，等待下一次同步')
  }
  async function send<T>(op: string, body: object = {}) {
    check()
    const value = await request<T>(op, body, user)
    check()
    return value
  }
  check()
  const profile = await loadProfile(user)
  check()
  if (meta.optOut) {
    const consent = await send<{ aiEpoch: number }>('ai/consent', { enabled: false })
    profile.ai = false
    profile.aiEpoch = consent.aiEpoch
  }
  const sameConsent = profile.ai && profile.aiEpoch !== undefined &&
    meta.aiEpoch === profile.aiEpoch
  meta = {
    ...meta, aiEpoch: profile.aiEpoch, cloud: profile.ai, optOut: false,
    queue: sameConsent && !start.providers?.allowed ? meta.queue : [],
  }
  const transfers = Object.keys(meta.transfers || {})
  const sync = async (changes?: Change[]) => {
    check()
    const response = await requestSync(user, changes)
    check()
    return response
  }
  let remote = (await sync()).items
  const moved = new Map(remote.filter((r) => r.kind === 'entry' && r.deleted && r.withdrawn)
    .map((r) => [r.id, r]))
  const suppress = new Set([
    ...start.data.entries.filter((e) => !e.private).map((e) => e.id),
    ...meta.removed.map((e) => e.id),
    ...meta.conflicts.filter((r) => r.kind === 'entry').map((r) => r.id),
  ].filter((id) => moved.has(id)))
  if (suppress.size) {
    const versions = { ...meta.versions }
    for (const id of suppress) versions['entry/' + id] = await versionOf(moved.get(id)!)
    // Apply plan tombstones in this same save. Otherwise hydrate detaches
    // their source and exposes the old title until the next sync succeeds.
    const deletedPlans = new Set<string>()
    for (const row of remote) {
      if (row.kind !== 'plan' || !row.deleted || row.version < (versions[keyOf(row)]?.version ?? 0)) continue
      deletedPlans.add(row.id)
      versions[keyOf(row)] = await versionOf(row)
    }
    const keep = (row: Row) => !(row.kind === 'entry' && suppress.has(row.id)) &&
      !(row.kind === 'plan' && deletedPlans.has(row.id))
    const clean = hydrate(getRows(start).filter(keep), start.data, start.pref)
    // Apply the privacy boundary before unrelated uploads or inference can fail.
    return {
      ...start, ...clean,
      meta: {
        ...meta, versions, dirty: true, modified: Date.now(),
        removed: meta.removed.filter((e) => !suppress.has(e.id)),
        conflicts: meta.conflicts.filter(keep),
        queue: meta.queue?.filter((id) => !suppress.has(id)),
        results: meta.results?.filter((r) => !suppress.has(r.id)),
      },
    }
  }
  const rows = getRows(start)
  const plan = () => reconcile(rows, remote, meta, user.deviceId)
  let result: Omit<Awaited<ReturnType<typeof plan>>, 'meta'> & { meta: Replica } = await plan()
  async function push(changes: Change[], onConflict?: (response: Response) => boolean) {
    const response = await sync(changes)
    if (response.conflicts.length) {
      if (onConflict?.(response)) {
        remote = response.items
        result = await plan()
        return false
      }
      throw Error('另一台设备刚刚更新，请重试同步')
    }
    remote = response.items
    const confirmed = new Map(remote.map((row) => [keyOf(row), row]))
    for (const change of changes) {
      const row = confirmed.get(keyOf(change))
      if (!row || row.version < change.base || row.deleted !== change.deleted || canonical(row.value) !== canonical(change.value) ||
          (change.withdraw && !row.withdrawn))
        throw Error('部分记录待确认，请重新同步')
    }
    result = await plan()
    return true
  }
  const pendingKeys = new Set<string>()
  if (transfers.length) {
    const ids = new Set(transfers)
    const outgoing = result.changes.filter((r) => r.kind === 'entry' && ids.has(r.id))
    const already = remote.filter((r) => r.kind === 'entry' && r.deleted && r.withdrawn)
    if (transfers.some((id) => !outgoing.some((r) => r.id === id) && !already.some((r) => r.id === id)))
      throw Error('云端尚未确认迁入私密区，请重试同步')
    const changes: Change[] = await Promise.all(outgoing.map(async (r) => ({
      ...r, withdraw: true, opId: await fingerprint([r.opId, 'withdraw']),
    })))
    const related = new Set(remote.filter((row) => transfers.some((id) => referencesEntry(row, id))).map(keyOf))
    changes.push(...result.changes.filter((r) => related.has(keyOf(r)) && !ids.has(r.id)))
    const blocked = (rows: Row[], proposed: Change[] = []) => Object.fromEntries(transfers
      .map((id) => [id, rows.filter((row) => row.kind === 'plan' && referencesEntry(row, id) &&
        !(meta.versions[keyOf(row)]?.version === row.version &&
          proposed.some((change) => keyOf(change) === keyOf(row) && change.base === row.version &&
            !referencesEntry(change, id))))] as const)
      .filter(([, rows]) => rows.length))
    let pending = blocked(remote, changes)
    if (!Object.keys(pending).length) {
      // Newly observed non-plan references can be unlinked as part of the withdrawal.
      for (const row of remote) {
        const key = keyOf(row)
        if (!related.has(key) || row.kind === 'plan') continue
        const existing = changes.find((change) => keyOf(change) === key)
        if (existing?.deleted) continue
        const value = { ...(existing?.value ?? row.value) } as ReferenceValue
        if (value.source && ids.has(value.source)) delete value.source
        if (value.ids) value.ids = value.ids.filter((id) => !ids.has(id))
        if (value.omitted) value.omitted = value.omitted.filter((item) => !ids.has(omissionEntry(item)))
        const opId = await fingerprint([user.deviceId, key, row.version, value, 'withdrawReference'])
        const cleaned = { opId, kind: row.kind, id: row.id, base: row.version, deleted: false, value }
        if (existing) changes.splice(changes.indexOf(existing), 1, cleaned)
        else changes.push(cleaned)
      }
      // The local private record was saved before this ordinary withdrawal was queued.
      if (changes.length > 1000) throw Error('此次转换关联过多，请先分批处理，云端普通记录尚未撤下')
      if (changes.length) await push(changes, (response) => {
        pending = blocked(response.items, changes)
        return Object.keys(pending).length > 0
      })
    }
    if (Object.keys(pending).length) {
      for (const id of transfers) pendingKeys.add('entry/' + id)
      for (const row of remote)
        if (transfers.some((id) => referencesEntry(row, id))) pendingKeys.add(keyOf(row))
      meta = { ...meta, blockedTransfers: pending }
    } else {
      meta = { ...meta, transfers: undefined, blockedTransfers: undefined }
    }
  }
  const ordinaryChanges = () => result.changes.filter((change) => !pendingKeys.has(keyOf(change)))
  let remaining = ordinaryChanges()
  const total = remaining.length
  let confirmed = 0
  progress?.(confirmed, total)
  while (remaining.length) {
    const batch = remaining.slice(0, 1000)
    await push(batch)
    confirmed += batch.length
    progress?.(confirmed, total)
    remaining = ordinaryChanges()
  }
  if (pendingKeys.size) {
    result.merged = [...result.merged.filter((row) => !pendingKeys.has(keyOf(row))),
      ...rows.filter((row) => pendingKeys.has(keyOf(row)))]
    result.meta.conflicts = result.meta.conflicts.filter((row) => !pendingKeys.has(keyOf(row)))
    for (const key of pendingKeys) {
      const version = meta.versions[key]
      if (version) result.meta.versions[key] = version
      else delete result.meta.versions[key]
    }
  }
  const lastReceiver = meta.previousReceiver
  if (lastReceiver && !pendingKeys.has(preferencesKey) && !result.meta.conflicts.some((row) => keyOf(row) === preferencesKey)) {
    const devices = activeReminderDevices(profile.devices, user.deviceId)
    let settings = remote.find((row) => keyOf(row) === preferencesKey)
    const stillSelected = () => {
      const ids = !settings?.deleted && (settings?.value as Flags | null)?.deviceIds
      return ids && ids.length === 1 && ids[0] === lastReceiver
    }
    if (settings && stillSelected() && devices && !devices.has(lastReceiver)) {
      // Replay only the receiver change on the latest cloud preferences. A competing
      // takeover or shutoff changes the version and wins if it reached the server first.
      for (let attempt = 0; attempt < 2 && stillSelected(); attempt++) {
        const base = settings.version
        const value = { ...settings.value, deviceIds: [user.deviceId] }
        const opId = await fingerprint([user.deviceId, preferencesKey, base, value])
        const receipt = await sync([
          { opId, kind: settings.kind, id: settings.id, base, value, deleted: false },
        ])
        const confirmed: Row | undefined = receipt.items.find((row) => keyOf(row) === preferencesKey)
        if (!confirmed || confirmed.version <= base ||
            (!receipt.conflicts.length && canonical(confirmed.value) !== canonical(value)))
          throw Error('通知接收设备尚未确认，请重试同步')
        settings = confirmed
        if (!receipt.conflicts.length) break
      }
      result.merged = result.merged.filter((row) => keyOf(row) !== preferencesKey)
      if (!settings.deleted) result.merged.push(settings)
      result.meta.versions[preferencesKey] = await versionOf(settings)
    }
    result.meta.previousReceiver = stillSelected() ? lastReceiver : undefined
  }
  const merged = hydrate(result.merged, start.data, start.pref)
  for (const row of [...result.meta.conflicts]) {
    if (row.kind !== 'plan') continue
    const pair = completionConflict(result.meta, merged.data, row, remote)
    if (!pair || pair.here.date !== pair.there.date) continue
    const fields = ({ completed, ...rest }: Plan) => rest
    if (canonical(fields(pair.plan)) !== canonical(fields(pair.remote))) continue
    result.meta = (await settle(result.meta, row, true, result.merged)).meta
    merged.data.plans = merged.data.plans.map((p) => p.id === row.id ? pair.remote : p)
  }
  meta = {
    ...result.meta,
    transfers: meta.transfers,
    blockedTransfers: meta.blockedTransfers,
    dirty: !!meta.blockedTransfers || !!result.meta.conflicts.length || result.meta.legacyMissing,
    synced: result.meta.legacyMissing ? start.meta?.synced : Date.now(),
    queue: meta.queue,
  }
  if (meta.clear) {
    await send('ai/clear')
    meta.clear = false
    meta.results = []
  }
  const queue = new Set(meta.queue)
  const queuedEntries = new Map(rows.filter((row) => row.kind === 'entry' && queue.has(row.id))
    .map((row) => [row.id, row.value]))
  for (const id of Array.from(queue).slice(0, 10)) {
    const v = meta.versions['entry/' + id]
    if (v?.hash && queuedEntries.has(id) && v.hash === await fingerprint(queuedEntries.get(id)) &&
        !meta.conflicts.some((c) => c.kind === 'entry' && c.id === id)) {
      try {
        await send('ai/run', { id, version: v.version, aiEpoch: profile.aiEpoch })
      } catch (error) {
        if (isSessionError(error)) throw error
        continue
      }
    }
    queue.delete(id)
  }
  meta.queue = [...queue]
  let suggestions = meta.results ?? []
  try {
    suggestions = (await send<{ items: Digest[] }>('ai/results')).items
  } catch (error) {
    if (isSessionError(error)) throw error
    check()
  }
  meta.results = suggestions.filter(
    (r) =>
      meta.versions['entry/' + r.id]?.version === r.version &&
      !meta.conflicts.some((c) => c.kind === 'entry' && c.id === r.id) &&
      merged.data.entries.some((e) => !e.private && e.id === r.id),
  )
  let shelves = start.shelves
  if (meta.importing && !meta.transfers && !meta.conflicts.length && !meta.removed.length && !meta.legacyMissing) {
    const guest = shelves?.local
    if (guest && await fingerprint(guest) === meta.importing) {
      shelves = { ...shelves, local: {
        ...guest, data: blank().data, drafts: [], pref: { ...guest.pref, omitted: [] },
        providers: guest.providers && { ...guest.providers, results: [], queue: [] },
      } }
    }
    meta.importing = undefined
  }
  return { ...start, ...merged, meta, shelves }
}

export async function resolveConflict(s: Journal, row: Row, useRemote: boolean, editText?: string) {
  const pair = completionConflict(s.meta!, s.data, row)
  const planConflict = pair && s.meta!.conflicts.find((item) => item.kind === 'plan' && item.id === pair.plan.id)
  let result = await settle(s.meta!, row, useRemote, getRows(s))
  if (planConflict && keyOf(planConflict) !== keyOf(row))
    result = await settle(result.meta, planConflict, useRemote, result.rows)
  if (pair?.entryConflict && keyOf(pair.entryConflict) !== keyOf(row))
    result = await settle(result.meta, pair.entryConflict, useRemote, result.rows)
  const merged = hydrate(result.rows, s.data, s.pref)
  if (pair && !planConflict) {
    const chosen = useRemote ? pair.remote : pair.plan
    merged.data.plans = merged.data.plans.map((plan) => plan.id === chosen.id ? chosen : plan)
  }
  if (editText && row.kind === 'entry') {
    merged.data.entries = merged.data.entries.map((e) => (e.id === row.id ? { ...e, text: editText } : e))
  }
  return { ...s, ...merged, meta: result.meta }
}

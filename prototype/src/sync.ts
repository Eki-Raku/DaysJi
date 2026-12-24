import type { Plan } from './types'
import { detachPlanEntry } from './composerLogic'
import { uid } from './model'
import { native } from './native'
import { blank, join, partition, type Journal } from './journal'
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
import {
  recoveryCode, authorizedSecret, openSealed, encryptedChange, mergeSecret, reviewSecret, resolveSecret, type SealedBook,
  localForReview, quarantineDeletions,
} from './vaultSync'
import { bookRows, importReview, mergeImport, rowsBook, type Decisions } from './syncReview'

export function request<T>(op: string, body: object = {}, login?: Session) {
  return native('cloud', { op, body, token: login?.token }) as Promise<T>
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
  const cached = getRows(account).filter((row) => row.kind !== 'preferences')
  const local = getRows(s).filter((row) => row.kind !== 'preferences')
  const server = remote.filter((row) => ['entry', 'plan', 'chain'].includes(row.kind))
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
export function privateBook(s: Journal): SealedBook {
  const { data, pref } = partition(s, true)
  return { data, omitted: pref.omitted }
}
export function withPrivate(s: Journal, book: SealedBook) {
  const b = partition(s, true)
  return join(partition(s, false), { ...b, data: book.data, pref: { ...b.pref, omitted: book.omitted } })
}
export function sameVaultContext(before: Journal, current: Journal) {
  return before.session === current.session &&
    canonical(before.secret) === canonical(current.secret) &&
    canonical(privateBook(before)) === canonical(privateBook(current)) &&
    canonical(before.privateShelves?.local) === canonical(current.privateShelves?.local)
}

export function applyVaultRestore(current: Journal, before: Journal, restored: Journal): Journal {
  if (!sameVaultContext(before, current)) throw Error('私密资料已变化，请重新预览')
  const privateShelves = { ...current.privateShelves }
  if (restored.privateShelves?.local) privateShelves.local = restored.privateShelves.local
  return { ...withPrivate(current, privateBook(restored)), privateShelves, secret: restored.secret }
}

type ReferenceValue = { source?: string; completed?: string[]; ids?: string[]; omitted?: string[] }
const omissionEntry = (item: string) => item.replace(/^\d{4}(-\d{2})?-/, '')

function referencesEntry(row: Pick<Row, 'value' | 'deleted' | 'kind'>, id: string) {
  if (row.deleted || !row.value || row.kind === 'vault' || row.kind === 'envelope') return false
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
  const sec = authorizedSecret(start.secret, user.deviceId, profile.vaultAuthorized)
  let next = start.secret && !sec ? { ...start, secret: undefined } : start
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
  next = { ...next, meta }
  const transfers = Object.keys(meta.transfers || {})
  let remote = (await send<Response>('sync')).items
  const moved = new Map(remote.filter((r) => r.kind === 'entry' && r.deleted && r.privacyTransfer)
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
      ...next, ...clean,
      meta: {
        ...meta, versions, dirty: true, modified: Date.now(),
        removed: meta.removed.filter((e) => !suppress.has(e.id)),
        conflicts: meta.conflicts.filter(keep),
        queue: meta.queue?.filter((id) => !suppress.has(id)),
        results: meta.results?.filter((r) => !suppress.has(r.id)),
      },
    }
  }
  if (transfers.length && !sec) return next
  const rows = getRows(start)
  const plan = () => reconcile(rows, remote, meta, user.deviceId)
  let result: Omit<Awaited<ReturnType<typeof plan>>, 'meta'> & { meta: Replica } = await plan()
  async function push(changes: Change[], onConflict?: (response: Response) => boolean) {
    const response = await send<Response>('sync', { changes })
    if (response.conflicts.length) {
      if (onConflict?.(response)) return false
      throw Error('另一台设备刚刚更新，请重试同步')
    }
    remote = response.items
    const confirmed = new Map(remote.map((row) => [keyOf(row), row]))
    for (const change of changes) {
      const row = confirmed.get(keyOf(change))
      if (!row || row.version < change.base || row.deleted !== change.deleted || canonical(row.value) !== canonical(change.value) ||
          (change.privacyTransfer && !row.privacyTransfer))
        throw Error('部分记录待确认，请重新同步')
    }
    result = await plan()
    return true
  }
  const releaseIds = new Set(start.releaseCopies?.map(({ id }) => id))
  const confirmedReleases = () => {
    const ordinary = new Map(result.merged.filter((r) => r.kind === 'entry').map((r) => [r.id, r]))
    return new Set(remote.filter((r) => r.kind === 'entry' && releaseIds.has(r.id) &&
      (r.deleted || (ordinary.has(r.id) && canonical(r.value) === canonical(ordinary.get(r.id)?.value))) &&
      !result.meta.conflicts.some((conflict) => keyOf(conflict) === keyOf(r))).map((r) => r.id))
  }
  if (releaseIds.size) {
    // Publish the new ordinary ID before removing its original from the vault.
    // A later explicit deletion supersedes publication. A move back to private
    // must stay in the atomic vault + privacy tombstone batch below.
    const publications = result.changes.filter((r) => r.kind === 'entry' && releaseIds.has(r.id) && !transfers.includes(r.id))
    for (let offset = 0; offset < publications.length; offset += 1000)
      await push(publications.slice(offset, offset + 1000))
    const confirmed = confirmedReleases()
    if ([...releaseIds].some((id) => !confirmed.has(id) && !transfers.includes(id))) {
      if (result.meta.conflicts.some((r) => r.kind === 'entry' && releaseIds.has(r.id))) {
        const merged = hydrate(result.merged, next.data, next.pref)
        return { ...next, ...merged, meta: { ...result.meta, dirty: true } }
      }
      throw Error('转为普通的记录尚未核对，已保留私密副本')
    }
  }
  const version = remote.find((r) => r.kind === 'vault' && r.id === 'root')
  let sealed: Change | undefined
  let book: SealedBook | undefined
  if (sec) {
    book = localForReview(privateBook(start), sec.conflict)
    let prev = sec.previous
    if (!version || version.deleted || version.version < sec.version)
      throw Error('私密同步版本异常，已保留本机资料')
    if (version.version !== sec.version || transfers.length) {
      const incoming = await openSealed<SealedBook>(version, sec.key, user.userId)
      const merged = mergeSecret(sec.previous, book, incoming)
      if (!merged) {
        const { visible, withheld } = quarantineDeletions(sec.previous, book, incoming)
        return { ...withPrivate(next, visible), secret: { ...sec, conflict: { book: incoming, version: version.version, withheld } } }
      }
      prev = incoming
      book = merged
    }
    // A lost response can leave an already committed atomic transfer in
    // the local outbox. Reuse its receipt instead of writing a new version.
    if (transfers.some((id) => !moved.has(id)) || !prev || canonical(prev) !== canonical(book))
      sealed = await encryptedChange('vault', user.userId, version.version, book, sec.key)
    next = withPrivate(next, book)
    next.secret = { key: sec.key, deviceId: user.deviceId, version: version.version, previous: book }
  }
  if (transfers.length) {
    const privateIds = new Set(book?.data.entries.filter((e) => e.private).map((e) => e.id))
    if (transfers.some((id) => !privateIds.has(start.transferTargets?.[id] ?? ''))) throw Error('私密版本尚未确认，普通记录保留在云端')
    const ids = new Set(transfers)
    const outgoing = result.changes.filter((r) => r.kind === 'entry' && ids.has(r.id))
    const already = remote.filter((r) => r.kind === 'entry' && r.deleted && r.privacyTransfer)
    if (transfers.some((id) => !outgoing.some((r) => r.id === id) && !already.some((r) => r.id === id)))
      throw Error('云端尚未确认迁入私密区，请重试同步')
    const changes: Change[] = await Promise.all(outgoing.map(async (r) => ({
      ...r, privacyTransfer: true, opId: await fingerprint([r.opId, 'privacyTransfer']),
    })))
    const related = new Set(remote.filter((row) => transfers.some((id) => referencesEntry(row, id))).map(keyOf))
    changes.push(...result.changes.filter((r) => related.has(keyOf(r)) && !ids.has(r.id)))
    const blocked = (rows: Row[], proposed: Change[] = []) => Object.fromEntries(transfers
      .map((id) => [id, rows.filter((row) => row.kind === 'plan' && referencesEntry(row, id) &&
        !(meta.versions[keyOf(row)]?.version === row.version &&
          proposed.some((change) => keyOf(change) === keyOf(row) && change.base === row.version &&
            !referencesEntry(change, id))))] as const)
      .filter(([, rows]) => rows.length))
    const pending = blocked(remote, changes)
    const pause = (blockedTransfers: Record<string, Row[]>): Journal => {
      const waiting: Replica = { ...meta, blockedTransfers, dirty: true }
      // The local encrypted copy still belongs to start until the whole batch is acknowledged.
      return { ...start, meta: waiting }
    }
    if (Object.keys(pending).length) return pause(pending)
    // New non-plan references follow the same unlinking rule as the local move.
    // Keep any unrelated local edits pending in the regular replica flow.
    for (const row of remote) {
      const key = keyOf(row)
      if (!related.has(key) || row.kind === 'plan') continue
      const existing = changes.find((change) => keyOf(change) === key)
      if (existing?.deleted) continue
      const value = { ...(existing?.value ?? row.value) } as ReferenceValue
      if (value.source && ids.has(value.source)) delete value.source
      if (value.ids) value.ids = value.ids.filter((id) => !ids.has(id))
      if (value.omitted) value.omitted = value.omitted.filter((item) => !ids.has(omissionEntry(item)))
      const opId = await fingerprint([user.deviceId, key, row.version, value, 'privacyTransferReference'])
      const cleaned = { opId, kind: row.kind, id: row.id, base: row.version, deleted: false, value }
      if (existing) changes.splice(changes.indexOf(existing), 1, cleaned)
      else changes.push(cleaned)
    }
    // A move must never commit ordinary deletion apart from the encrypted copy.
    if (sealed) changes.unshift(sealed)
    if (changes.length > 1000) throw Error('此次转换关联过多，请先分批处理，云端普通记录尚未撤下')
    if (changes.length) {
      let concurrent: Record<string, Row[]> = {}
      if (!await push(changes, (response) => {
        concurrent = blocked(response.items, changes)
        return Object.keys(concurrent).length > 0
      })) return pause(concurrent)
    }
    sealed = undefined
    meta = { ...meta, transfers: undefined, blockedTransfers: undefined }
    next = { ...next, transferTargets: undefined }
  }
  if (sealed) await push([sealed])
  const total = result.changes.length
  let confirmed = 0
  progress?.(confirmed, total)
  while (result.changes.length) {
    const batch = result.changes.slice(0, 1000)
    await push(batch)
    confirmed += batch.length
    progress?.(confirmed, total)
  }
  const lastReceiver = meta.previousReceiver
  if (lastReceiver && !result.meta.conflicts.some((row) => keyOf(row) === preferencesKey)) {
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
        const receipt: Response = await send('sync', {
          changes: [{ opId, kind: settings.kind, id: settings.id, base, value, deleted: false }],
        })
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
  if (next.secret)
    next.secret.version = remote.find((r) => r.kind === 'vault' && r.id === 'root')?.version || 0
  const merged = hydrate(result.merged, next.data, next.pref)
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
    dirty: !!result.meta.conflicts.length || result.meta.legacyMissing,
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
  const completedReleases = releaseIds.size ? confirmedReleases() : new Set<string>()
  const releaseCopies = next.releaseCopies?.filter((copy) => !completedReleases.has(copy.id))
  if (releaseCopies?.length) meta.dirty = true
  let shelves = next.shelves
  if (meta.importing && !meta.conflicts.length && !meta.removed.length && !meta.legacyMissing) {
    const guest = shelves?.local
    if (guest && await fingerprint(guest) === meta.importing) {
      shelves = { ...shelves, local: {
        ...guest, data: blank().data, drafts: [], pref: { ...guest.pref, omitted: [] },
        providers: guest.providers && { ...guest.providers, results: [], queue: [] },
      } }
    }
    meta.importing = undefined
  }
  return { ...next, ...merged, meta, releaseCopies, shelves }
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

export async function previewVault(s: Journal, code: string, create: boolean, importGuest: boolean, valid = () => true) {
  const session = s.session!
  const remote = await request<Response>('sync', {}, session)
  const envelope = remote.items.find((r) => r.kind === 'envelope' && r.id === 'root')
  let vault = remote.items.find((r) => r.kind === 'vault' && r.id === 'root')
  if (create && (envelope || vault)) throw Error('已有私密区，请输入原恢复码')
  const user = session.userId
  let key: string
  let invitation: Row | undefined
  let registration: string | undefined
  if (create) {
    key = await importKey()
    registration = recoveryCode()
  } else {
    type Access = { key: string; proof: string; until?: number }
    let recovered: Access | string
    try {
      if (!envelope) throw Error('请核对恢复码')
      recovered = await openSealed<Access | string>(envelope, code, user)
    } catch (error) {
      invitation = remote.items.find((r) => r.kind === 'envelope' && r.id === session.deviceId)
      if (!invitation) throw error
      const temp = await openSealed<Access>(invitation, code, user)
      if (!temp.until || temp.until < Date.now()) throw Error('授权码已过期')
      recovered = temp
    }
    if (typeof recovered === 'string') {
      // Upgrade an existing recovery envelope only after opening it locally.
      key = recovered
      registration = recoveryCode()
    } else {
      key = recovered.key
      if (!recovered.proof) throw Error('请使用恢复码重新验证')
      // A preview can consume the grant before its reply arrives. The sealed
      // envelope remains usable to open an already authorized vault.
      if (!vault) {
        if (!valid()) throw Error('私密资料已变化，请重新预览')
        const unlocked = await request<Response>('sync', { vaultProof: recovered.proof }, session)
        vault = unlocked.items.find((r) => r.kind === 'vault' && r.id === 'root')
      }
    }
    if (!vault || vault.deleted) throw Error('未找到可恢复的私密资料，已保留本机记录')
  }
  const local = privateBook(s)
  const shelves = { ...s.privateShelves }
  const incoming = vault ? await openSealed<SealedBook>(vault, key, user) : undefined
  if (!valid()) throw Error('私密资料已变化，请重新预览')
  const guest = importGuest ? shelves.local : undefined
  const guestRows = guest ? bookRows(guest.data) : []
  const localRows = bookRows(local.data)
  const first = importReview(guestRows, localRows).filter((item) => !item.similar)
  const combineGuest = (decisions: Decisions): SealedBook => ({
    data: rowsBook(mergeImport(guestRows, localRows, first, decisions)),
    omitted: [...new Set([...local.omitted, ...(guest?.pref.omitted || [])])],
  })
  const review = (decisions: Decisions) => {
    const current = combineGuest(decisions)
    return reviewSecret(undefined, current, incoming ?? { data: blank().data, omitted: [] })
  }
  return { key, registration, envelope, invitation, vault, incoming, first, review, shelves, hasGuest: !!guest }
}

export async function enableVault(
  s: Journal, code: string, create: boolean, importGuest: boolean,
  preview?: Awaited<ReturnType<typeof previewVault>>,
  first: Decisions = {}, choices: Decisions = {}, valid = () => true,
) {
  const session = s.session!
  const { key, registration, envelope, invitation, vault, incoming, review, shelves, hasGuest } =
    preview ?? await previewVault(s, code, create, importGuest, valid)
  const book = resolveSecret(review(first), choices)
  const changes: Change[] = []
  if (invitation)
    changes.push(await encryptedChange(
      'envelope', session.userId, invitation.version, { expired: true }, await importKey(), invitation.id,
    ))
  if (registration) changes.push(await encryptedChange('envelope', session.userId, envelope?.version || 0, { key, proof: registration }, code))
  if (registration || !incoming || canonical(incoming) !== canonical(book))
    changes.push(await encryptedChange('vault', session.userId, vault?.version || 0, book, key))
  if (!valid()) throw Error('资料已变化，请重新确认')
  const saved = await request<Response>('sync', { changes, registerVault: registration }, session)
  const row = saved.items.find((r) => r.kind === 'vault' && r.id === 'root')
  if (saved.conflicts.length || !row || canonical(await openSealed<SealedBook>(row, key, session.userId)) !== canonical(book))
    throw Error('资料已变化，请重新确认')
  const profile = await request<Profile>('me', {}, session)
  if (profile.userId !== session.userId || profile.deviceId !== session.deviceId || !profile.vaultAuthorized)
    throw Error('私密设备授权尚未确认，已保留原资料')
  if (!valid()) throw Error('资料已变化，请重新确认')
  if (hasGuest) shelves.local = { ...shelves.local, data: blank().data, pref: { ...shelves.local.pref, omitted: [] } }
  return {
    ...withPrivate(s, book), privateShelves: shelves,
    secret: { key, deviceId: session.deviceId, version: row.version, previous: book },
  }
}
async function importKey() {
  const raw = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('raw', raw))))
}

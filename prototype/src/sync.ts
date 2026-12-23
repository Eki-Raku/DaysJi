import type { Data, Entry } from './types'
import { native } from './native'
import { blank, join, partition, type Journal } from './journal'
import {
  type Session,
  type Response,
  type Row,
  type Profile,
  type Digest,
  type Change,
  completionConflict,
  canonical,
  publicRows,
  reconcile,
  hydrate,
  fresh,
  settle,
} from './replica'
import { openSealed, encryptedChange, mergeSecret, type SealedBook } from './vaultSync'

export function request<T>(op: string, body: object = {}, login?: Session) {
  return native('cloud', { op, body, token: login?.token }) as Promise<T>
}

function shelf(s: Journal) {
  const { data, pref, drafts, providers, meta } = partition(s, false)
  return { data, pref, drafts, providers, meta }
}
function combine(a: Data, b: Data) {
  const both = <T extends { id: string }>(old: T[], next: T[]) => [
    ...old,
    ...next.filter((e) => !old.some((n) => n.id === e.id)),
  ]
  return {
    entries: both(a.entries, b.entries),
    plans: both(a.plans, b.plans),
    chains: both(a.chains, b.chains),
  }
}

export function signIn(s: Journal, session: Session, merge: boolean): Journal {
  if (s.session) throw Error('请先退出当前账号')
  const shelves = { ...s.shelves }
  const guest = shelf(s)
  const account = shelves[session.userId] || blank()
  delete shelves[session.userId]
  shelves.local = merge
    ? {
        ...guest,
        data: blank().data,
        drafts: [],
        pref: { ...guest.pref, omitted: [] },
        providers: guest.providers && { ...guest.providers, results: [], queue: [] },
      }
    : guest
  const first = account.meta === undefined
  const pref = first && merge ? guest.pref : account.pref
  const deviceIds = pref.deviceIds || [session.deviceId]
  return {
    ...account,
    shelves,
    session,
    meta: { ...(account.meta || fresh()), dirty: true },
    data: merge ? combine(account.data, guest.data) : account.data,
    drafts: merge ? [...account.drafts, ...guest.drafts] : account.drafts,
    pref: {
      ...pref,
      deviceIds,
      theme: s.pref.theme,
      timeZone: pref.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    },
  }
}
export function signOut(s: Journal, deleted = false): Journal {
  if (!s.session) return s
  const shelves = { ...s.shelves },
    guest = shelves.local || blank()
  delete shelves.local
  if (!deleted) shelves[s.session.userId] = shelf(s)
  return { ...guest, pref: { ...guest.pref, theme: s.pref.theme }, shelves }
}

export const getRows = (s: Journal) => publicRows(s.data, s.pref)
function privateBook(s: Journal): SealedBook {
  const { data, pref } = partition(s, true)
  return { data, omitted: pref.omitted }
}
export function withPrivate(s: Journal, book: SealedBook) {
  const b = partition(s, true)
  return join(partition(s, false), { ...b, data: book.data, pref: { ...b.pref, omitted: book.omitted } })
}
export async function syncBook(start: Journal, valid: () => boolean) {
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
  if (meta.optOut) {
    await send('ai/consent', { enabled: false })
    meta = { ...meta, optOut: false, cloud: false, queue: [] }
  }
  const profile = await send<Profile>('me')
  if (profile.userId !== user.userId || profile.deviceId !== user.deviceId) throw Error('请重新登录')
  let remote = (await send<Response>('sync')).items
  let next = start
  const rows = getRows(start)
  let result = await reconcile(rows, remote, meta, user.deviceId)
  const changes: Change[] = [...result.changes]
  const version = remote.find((r) => r.kind === 'vault' && r.id === 'root')
  if (start.secret) {
    const sec = start.secret
    let book = privateBook(start)
    let prev = sec.previous
    if (version && version.version !== sec.version) {
      const incoming = await openSealed<SealedBook>(version, sec.key, user.userId)
      const merged = mergeSecret(sec.previous, book, incoming)
      if (!merged)
        return { ...start, secret: { ...sec, conflict: { book: incoming, version: version.version } } }
      prev = incoming
      book = merged
    }
    if (!prev || canonical(prev) !== canonical(book))
      changes.push(await encryptedChange('vault', user.userId, version?.version || 0, book, sec.key))
    next = withPrivate(start, book)
    next.secret = { key: sec.key, version: version?.version || 0, previous: book }
  }
  if (changes.length) {
    if (changes.length > 1000) throw Error('本批变更超过同步上限，请分批导入')
    const response = await send<Response>('sync', { changes })
    if (response.conflicts.length) throw Error('另一台设备刚刚更新，请重试同步')
    remote = response.items
    result = await reconcile(rows, remote, meta, user.deviceId)
    if (result.changes.length) throw Error('部分记录待确认，请重新同步')
  }
  if (next.secret)
    next.secret.version = remote.find((r) => r.kind === 'vault' && r.id === 'root')?.version || 0
  const merged = hydrate(result.merged, next.data, next.pref)
  meta = {
    ...result.meta,
    dirty: false,
    synced: Date.now(),
    cloud: profile.ai,
    queue: profile.ai && !start.providers?.allowed ? meta.queue : [],
  }
  if (meta.clear) {
    await send('ai/clear')
    meta.clear = false
    meta.results = []
  }
  const queue = new Set(meta.queue)
  for (const id of Array.from(queue).slice(0, 10)) {
    const v = meta.versions['entry/' + id]
    if (profile.ai && v?.hash && !meta.conflicts.some((c) => c.kind === 'entry' && c.id === id)) {
      try {
        await send('ai/run', { id, version: v.version })
      } catch {
        continue
      }
    }
    queue.delete(id)
  }
  meta.queue = [...queue]
  const suggestions = await send<{ items: Digest[] }>('ai/results')
  meta.results = suggestions.items.filter(
    (r) =>
      meta.versions['entry/' + r.id]?.version === r.version &&
      !meta.conflicts.some((c) => c.kind === 'entry' && c.id === r.id) &&
      merged.data.entries.some((e) => !e.private && e.id === r.id),
  )
  const releaseCopies = next.releaseCopies?.filter(
    (copy) => !meta.versions['entry/' + copy.id]?.hash || meta.conflicts.some((c) => c.id === copy.id),
  )
  return { ...next, ...merged, meta, releaseCopies }
}

export async function resolveConflict(s: Journal, row: Row, useRemote: boolean, editText?: string) {
  const pair = completionConflict(s.meta!, s.data, row)
  let result = await settle(s.meta!, row, useRemote, getRows(s))
  if (pair) result = await settle(result.meta, pair.row, useRemote, result.rows)
  const merged = hydrate(result.rows, s.data, s.pref)
  if (editText && row.kind === 'entry') {
    merged.data.entries = merged.data.entries.map((e) => (e.id === row.id ? { ...e, text: editText } : e))
  }
  return { ...s, ...merged, meta: result.meta }
}

export async function enableVault(s: Journal, code: string, create: boolean, importGuest: boolean) {
  const session = s.session!
  const remote = await request<Response>('sync', {}, session)
  const envelope = remote.items.find((r) => r.kind === 'envelope' && r.id === 'root')
  const vault = remote.items.find((r) => r.kind === 'vault' && r.id === 'root')
  if (create && (envelope || vault)) throw Error('已有私密区，请输入原恢复码')
  if (!create && (!envelope || !vault)) throw Error('此账号还没有可恢复的私密区')
  const user = session.userId
  let key: string
  let invitation: Row | undefined
  if (create) key = await importKey()
  else {
    try {
      key = await openSealed<string>(envelope!, code, user)
    } catch (error) {
      invitation = remote.items.find((r) => r.kind === 'envelope' && r.id === session.deviceId)
      if (!invitation) throw error
      const temp = await openSealed<{ until: number; key: string }>(invitation, code, user)
      if (temp.until < Date.now()) throw Error('授权码已过期')
      key = temp.key
    }
  }
  let local = privateBook(s)
  const shelves = { ...s.privateShelves }
  if (importGuest && shelves.local) {
    const guest = shelves.local
    local = {
      data: combine(local.data, guest.data),
      omitted: [...new Set([...local.omitted, ...guest.pref.omitted])],
    }
    shelves.local = { ...guest, data: blank().data }
  }
  const incoming = vault ? await openSealed<SealedBook>(vault, key, user) : undefined
  const book = incoming ? mergeSecret(undefined, local, incoming) : local
  if (!book) throw Error('本机与云端存在不同版本，已保留原始资料')
  const changes: Change[] = []
  if (invitation)
    changes.push(
      await encryptedChange(
        'envelope',
        user,
        invitation.version,
        { expired: true },
        await importKey(),
        invitation.id,
      ),
    )
  if (create) changes.push(await encryptedChange('envelope', user, 0, key, code))
  if (!incoming || canonical(incoming) !== canonical(book))
    changes.push(await encryptedChange('vault', user, vault?.version || 0, book, key))
  const saved = changes.length ? await request<Response>('sync', { changes }, session) : remote
  const version = saved.items.find((r) => r.kind === 'vault' && r.id === 'root')?.version
  if (saved.conflicts.length || !version) throw Error('资料已变化，请重新确认')
  return { ...withPrivate(s, book), privateShelves: shelves, secret: { key, version, previous: book } }
}
async function importKey() {
  const raw = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('raw', raw))))
}

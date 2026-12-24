import type { Data, Entry } from './types'
import { bookRows, importReview, mergeImport, rowsBook, type Decisions, type Review } from './syncReview'
import { canonical, fingerprint, type Change, type Row } from './replica'

export type SealedBook = { data: Data; omitted: string[] }
export type Secret = {
  key: string
  deviceId?: string
  version: number
  previous?: SealedBook
  conflict?: { book: SealedBook; version: number; withheld?: Entry[] }
}

// The unresolved edit exists only inside the encrypted review. Normal screens use the visible book.
export function localForReview(book: SealedBook, conflict?: Secret['conflict']): SealedBook {
  const held = conflict?.withheld
  if (!held?.length) return book
  const existing = new Set(book.data.entries.map((e) => e.id))
  return { ...book, data: { ...book.data, entries: [...book.data.entries, ...held.filter((e) => !existing.has(e.id))] } }
}

export function quarantineDeletions(previous: SealedBook | undefined, local: SealedBook, incoming: SealedBook) {
  const live = new Set(incoming.data.entries.map((e) => e.id))
  const removed = new Set(previous?.data.entries.filter((e) => !live.has(e.id)).map((e) => e.id))
  const withheld = local.data.entries.filter((e) => removed.has(e.id))
  if (!withheld.length) return { visible: local, withheld: undefined }
  const data = local.data
  const visible = {
    data: {
      ...data,
      entries: data.entries.filter((e) => !removed.has(e.id)).map((e) =>
        e.source && removed.has(e.source) ? { ...e, source: undefined } : e),
      chains: data.chains.map((c) => ({ ...c, ids: c.ids.filter((id) => !removed.has(id)) })),
      plans: data.plans.map((p) => ({
        ...p, source: p.source && removed.has(p.source) ? undefined : p.source,
        completed: p.completed?.filter((id) => !removed.has(id)),
      })),
    },
    omitted: local.omitted.filter((key) => !removed.has(key.replace(/^\d{4}(-\d{2})?-/, ''))),
  }
  return { visible, withheld }
}
const encoder = new TextEncoder()
function encode(bytes: Uint8Array) {
  let raw = ''
  for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384))
  return btoa(raw)
}
function decode(text: string) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}
export function recoveryCode() {
  return encode(crypto.getRandomValues(new Uint8Array(32)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}
async function key(raw: string) {
  const bytes = decode(raw.trim().replace(/-/g, '+').replace(/_/g, '/'))
  if (bytes.length !== 32) throw Error('请核对恢复码')
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}
export async function seal(data: unknown, raw: string, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
    await key(raw),
    encoder.encode(JSON.stringify(data)),
  )
  const packet = new Uint8Array(12 + cipher.byteLength)
  packet.set(iv)
  packet.set(new Uint8Array(cipher), 12)
  return { ciphertext: encode(packet) }
}
export async function openSealed<T>(row: Row, raw: string, userId: string): Promise<T> {
  try {
    const bytes = decode((row.value as { ciphertext: string }).ciphertext)
    const additionalData = encoder.encode([userId, row.kind, row.id, row.version].join('/'))
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData },
      await key(raw),
      bytes.slice(12),
    )
    return JSON.parse(new TextDecoder().decode(plain))
  } catch {
    throw Error('恢复码不匹配或密文损坏，已保留原资料')
  }
}
export async function encryptedChange(
  kind: 'vault' | 'envelope',
  user: string,
  base: number,
  data: unknown,
  raw: string,
  id = 'root',
): Promise<Change> {
  const value = await seal(data, raw, [user, kind, id, base + 1].join('/'))
  return { kind, id, base, value, deleted: false, opId: await fingerprint(value) }
}

export function authorizedSecret(secret: Secret | undefined, deviceId: string, authorized?: boolean) {
  return secret?.deviceId === deviceId && authorized === true ? secret : undefined
}

export async function previewAuthorizedImport(secret: Secret, local: SealedBook, guest: SealedBook, vault: Row, userId: string) {
  if (vault.deleted || vault.version < secret.version) throw Error('私密同步版本异常，已保留本机资料')
  const incoming = await openSealed<SealedBook>(vault, secret.key, userId)
  const guestRows = bookRows(guest.data)
  const localRows = bookRows(local.data)
  const first = importReview(guestRows, localRows).filter((item) => !item.similar)
  const review = (decisions: Decisions) => reviewSecret(secret.previous, {
    data: rowsBook(mergeImport(guestRows, localRows, first, decisions)),
    omitted: [...new Set([...local.omitted, ...guest.omitted])],
  }, incoming)
  return { key: secret.key, vault, incoming, first, review, hasGuest: true }
}

// Unchanged items follow the changed side, while each concurrent edit is reviewed separately.
export function reviewSecret(previous: SealedBook | undefined, local: SealedBook, remote: SealedBook) {
  const key = (r: Row) => r.kind + '/' + r.id
  const index = (b?: SealedBook) => new Map((b ? bookRows(b.data) : []).map((r) => [key(r), r]))
  const before = index(previous), left = index(local), right = index(remote)
  const rows: Row[] = []
  const reviews: (Review & { deletion?: boolean })[] = []
  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const old = canonical(before.get(id)?.value)
    const a = left.get(id), b = right.get(id)
    const av = canonical(a?.value), bv = canonical(b?.value)
    if (av !== bv && av !== old && bv !== old) {
      const deletion = before.get(id)?.kind === 'entry' && (!a || !b)
      reviews.push({ key: id, local: a, remote: b, ...(deletion ? { deletion: true } : {}) })
    }
    else {
      const item = av === old ? b : a
      if (item) rows.push(item)
    }
  }
  if ([...left.values(), ...right.values()].some((r) => !(r.value as { private?: boolean }).private))
    throw Error('私密分区校验失败')
  const omitted = [...new Set([...local.omitted, ...remote.omitted])].filter(
    (k) => !previous?.omitted.includes(k) || (local.omitted.includes(k) && remote.omitted.includes(k)),
  )
  const deletedEntries = new Set(previous?.data.entries.filter(({ id }) =>
    !left.has('entry/' + id) || !right.has('entry/' + id)).map(({ id }) => id))
  return { rows, reviews, omitted, deletedEntries }
}

export function resolveSecret(review: ReturnType<typeof reviewSecret>, decisions: Decisions): SealedBook {
  if (review.reviews.some((item) => !decisions[item.key])) throw Error('请逐项确认不同版本')
  const regular = review.reviews.filter((item) => !item.deletion)
  const combine = regular.filter((item) => ['both', 'merge'].includes(decisions[item.key]))
  const picked = review.reviews.flatMap((item) => {
    const choice = decisions[item.key]
    if (item.deletion) {
      if (choice !== 'both') return []
      const edit = (item.local ?? item.remote)!
      const id = crypto.randomUUID()
      return [{ ...edit, id, value: { ...edit.value as Entry, id, source: undefined } }]
    }
    if (choice === 'both' || choice === 'merge') return []
    const row = choice === 'remote' ? item.remote : item.local
    return row ? [row] : []
  })
  const rows = mergeImport(
    combine.flatMap((item) => item.local ? [item.local] : []),
    [...review.rows, ...picked, ...combine.flatMap((item) => item.remote ? [item.remote] : [])],
    combine,
    decisions,
  )
  const data = rowsBook(rows)
  const deleted = review.deletedEntries
  if (!deleted.size) return { data, omitted: review.omitted }
  data.entries = data.entries.map((entry) => entry.source && deleted.has(entry.source)
    ? { ...entry, source: undefined } : entry)
  data.plans = data.plans.map((plan) => ({
    ...plan,
    source: plan.source && deleted.has(plan.source) ? undefined : plan.source,
    completed: plan.completed?.filter((id) => !deleted.has(id)),
  }))
  data.chains = data.chains.map((chain) => ({ ...chain, ids: chain.ids.filter((id) => !deleted.has(id)) }))
  return { data, omitted: review.omitted.filter((value) => !deleted.has(value.replace(/^\d{4}(-\d{2})?-/, ''))) }
}

export function mergeSecret(previous: SealedBook | undefined, local: SealedBook, remote: SealedBook) {
  const review = reviewSecret(previous, local, remote)
  return review.reviews.length ? undefined : resolveSecret(review, {})
}

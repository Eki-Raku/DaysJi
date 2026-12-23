import type { Data } from './types'
import { canonical, fingerprint, type Change, type Row } from './replica'

export type SealedBook = { data: Data; omitted: string[] }
export type Secret = {
  key: string
  version: number
  previous?: SealedBook
  conflict?: { book: SealedBook; version: number }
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

// Merge independent changes only. If either device edited the same item, require
// an explicit decision on an unlocked client. Neither draft nor recovery key travels.
export function mergeSecret(
  previous: SealedBook | undefined,
  local: SealedBook,
  remote: SealedBook,
): SealedBook | undefined {
  const merged: SealedBook = { data: { entries: [], plans: [], chains: [] }, omitted: [] }
  let conflict = false
  for (const kind of ['entries', 'plans', 'chains'] as const) {
    const before = new Map((previous?.data[kind] || []).map((o) => [o.id, o]))
    const left = new Map(local.data[kind].map((o) => [o.id, o]))
    const right = new Map(remote.data[kind].map((o) => [o.id, o]))
    const target: { id: string }[] = merged.data[kind]
    for (const id of new Set([...left.keys(), ...right.keys()])) {
      const old = before.get(id),
        a = left.get(id),
        b = right.get(id)
      if (old && (!a || !b)) {
        if ((a || b) && canonical(a || b) !== canonical(old)) conflict = true
        continue
      }
      if (
        a &&
        b &&
        canonical(a) !== canonical(old) &&
        canonical(b) !== canonical(old) &&
        canonical(a) !== canonical(b)
      )
        conflict = true
      const item = canonical(a) === canonical(old) ? b : a
      if (item) {
        if (!item.private) throw Error('私密分区校验失败')
        target.push(item)
      }
    }
  }
  const before = previous?.omitted ?? []
  merged.omitted = [...new Set([...local.omitted, ...remote.omitted])].filter(
    (k) => !before.includes(k) || (local.omitted.includes(k) && remote.omitted.includes(k)),
  )
  return conflict ? undefined : merged
}

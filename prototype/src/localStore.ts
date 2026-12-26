import { native } from './native'
import { restoreBook, reuseBlocks, splitBook } from './blocks'
import type { Journal } from './journal'

let revision: string | undefined
let ordinary: string[] = []
let privateBlocks: string[] = []
let uncertain = false
let obsolete = false

export function storageStatus() {
  return { incremental: revision !== undefined, obsolete }
}

export async function loadLocal() {
  const state = await native('load')
  const text = restoreBook(state.ordinary, state.parts)
  if (state.storage === 2 && typeof state.revision !== 'string') throw Error('无法核验本机存储版本')
  revision = state.storage === 2 ? state.revision : undefined
  obsolete = !!state.legacy
  ordinary = state.parts || []
  privateBlocks = []
  uncertain = false
  return text
}

export async function discardLegacy() {
  if (!obsolete || revision === undefined || uncertain) throw Error('请重新读取本机记录')
  await native('discardLegacy', { confirmed: true, revision })
}

export async function unlockLocal() {
  const result = await native('unlock')
  privateBlocks = result.parts || []
  return restoreBook(result.vault, result.parts)
}

export function forgetPrivate() {
  privateBlocks = []
}

export function stopWrites() {
  uncertain = true
  forgetPrivate()
}

export async function saveLocal(next: Journal, vault?: object) {
  if (uncertain) throw Error('请重新读取本机记录')
  if (revision === undefined) {
    await native('save', { ordinary: JSON.stringify(next), vault: vault && JSON.stringify(vault) })
    return
  }
  const parts = splitBook(next)
  const hidden = vault && splitBook(vault)
  // Alarms read only this header, without opening any record blocks.
  const result = await native('save', {
    revision,
    ordinary: JSON.stringify({
      pref: next.pref, session: next.session,
      meta: { versions: { 'preferences/main': next.meta?.versions['preferences/main'] } },
    }),
    parts: reuseBlocks(parts, ordinary),
    vault: hidden ? '{}' : undefined,
    privateParts: hidden && reuseBlocks(hidden, privateBlocks),
  })
  if (!result?.revision) {
    stopWrites()
    window.dispatchEvent(new Event('daysji-uncertain'))
    throw Error('未收到存储版本，请重新读取')
  }
  revision = result.revision
  ordinary = parts
  if (hidden && !uncertain) privateBlocks = hidden
}

// Materialize the latest committed state, including all accounts, never a
// stale pre-migration copy. The host verifies the revision and vault session.
export async function rollbackStorage() {
  if (revision === undefined || uncertain || obsolete) throw Error('请先核对旧资料并重新读取')
  const current = await native('load')
  if (current.revision !== revision) throw Error('本机资料已变化，请重新读取')
  const text = restoreBook(current.ordinary, current.parts)
  if (!text) throw Error('暂无记录需要转换')
  JSON.parse(text)
  try {
    const vault = await unlockLocal()
    if (vault) JSON.parse(vault)
    const saved = await native('save', { revision, ordinary: text, vault: vault ?? undefined, rollback: true })
    if (!saved?.revision) throw Error('未确认回退，请重新读取')
    revision = saved.revision
    ordinary = []
    uncertain = true
  } finally {
    forgetPrivate()
    await native('lock').catch(() => {})
  }
}

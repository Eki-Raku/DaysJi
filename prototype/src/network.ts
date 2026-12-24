import { useEffect, useRef, useState } from 'react'
import type { Journal, useJournal } from './journal'
import type { Entry } from './types'
import { signOut, syncBook } from './sync'
import { native, isNative } from './native'
import { prompt, suggestion } from './provider'
import { canonical, type Digest } from './replica'

const manualFields = (state: Journal, id: string) => state.providers?.manualFields?.[id]

export async function organizePersonal(
  snapshot: Journal,
  entry: Entry,
  current: () => Journal,
  commit: (update: (state: Journal) => Journal) => Promise<unknown>,
  active = () => true,
) {
  const chosen = snapshot.providers?.items.find((item) => item.id === snapshot.providers?.active)
  if (!chosen || !snapshot.providers?.allowed || entry.private) return
  const revision = canonical(entry)
  const manual = manualFields(snapshot, entry.id)
  const provider = canonical(chosen)
  const matches = (state: Journal) => active() && state.session === snapshot.session &&
    state.providers?.allowed && state.providers?.active === chosen.id &&
    state.providers.queue?.[0] === entry.id &&
    canonical(state.providers.items.find((item) => item.id === chosen.id)) === provider &&
    canonical(manualFields(state, entry.id)) === canonical(manual) &&
    state.data.entries.some((item) => item.id === entry.id && !item.private && canonical(item) === revision)
  if (!matches(current())) return
  let result: Digest
  try {
    const response = await native('inference', {
      base: chosen.base, key: chosen.key, model: chosen.model, text: prompt(entry),
    })
    result = suggestion(response.output || '', entry)
    if (manual?.object) {
      delete result.object
      delete result.objects
      delete result.people
    }
    if (manual?.action) delete result.action
    if (manual?.tags) delete result.tags
  } catch {
    result = { id: entry.id, status: 'failed', version: 0 }
  }
  if (!matches(current())) return
  await commit((state) => {
    const providers = state.providers
    if (!providers || !matches(state)) return state
    return {
      ...state,
      providers: {
        ...providers,
        queue: providers.queue?.slice(1),
        results: [result, ...(providers.results || []).filter((item) => item.id !== entry.id)],
      },
    }
  })
}

export function useNetwork(journal: ReturnType<typeof useJournal>) {
  const active = useRef<Promise<boolean> | undefined>(undefined)
  const again = useRef(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const [rev, setRev] = useState(0)
  const performSync = async () => {
    const before = journal.get()
    if (!before.session) return false
    setRunning(true)
    setProgress('')
    const valid = () => before === journal.get()
    try {
      const updated = await syncBook(before, valid, (confirmed, total) => {
        if (valid() && total > 1000) setProgress('同步中 · ' + confirmed + ' / ' + total)
      })
      if (valid()) {
        let applied = false
        const saved = await journal.change((s) => {
          if (s !== before) return s
          applied = true
          return updated
        })
        if (saved && applied) setError(Object.keys(updated.meta?.blockedTransfers || {}).length
          ? '另一台设备新增或修改了关联计划，请核对后继续转私密'
          : '')
        return saved && applied
      }
    } catch (err) {
      if (valid() && err instanceof Error && err.message === '登录已失效，请重新登录') {
        if (await journal.change((s) => (s.session === before.session ? signOut(s) : s))) journal.lock()
      } else if (valid()) setError(err instanceof Error ? err.message : '同步失败，请重试')
    } finally {
      setRunning(false)
      setProgress('')
      if (again.current) {
        again.current = false
        setRev((n) => n + 1)
      }
    }
    return false
  }
  const sync = () => {
    if (active.current) {
      again.current = true
      return active.current
    }
    active.current = performSync().finally(() => { active.current = undefined })
    return active.current
  }
  useEffect(() => {
    setError('')
    if (!journal.session) return
    const kick = () => setRev((n) => n + 1)
    const interval = setInterval(kick, 60000)
    window.addEventListener('online', kick)
    window.addEventListener('daysji-resume', kick)
    return () => {
      clearInterval(interval)
      window.removeEventListener('online', kick)
      window.removeEventListener('daysji-resume', kick)
    }
  }, [journal.session])
  useEffect(() => {
    if (!journal.session || !isNative) return
    const id = setTimeout(() => void sync(), 600)
    return () => clearTimeout(id)
  }, [
    journal.session,
    rev,
    journal.meta?.dirty,
    journal.meta?.modified,
    journal.meta?.optOut,
    !!journal.secret,
  ])
  const waiting = journal.meta?.results?.some((r) => r.status === 'pending')
  useEffect(() => {
    if (!waiting || !journal.session) return
    const timer = setInterval(() => {
      if (!document.hidden) setRev((n) => n + 1)
    }, 4500)
    return () => clearInterval(timer)
  }, [waiting, journal.session])
  const config = journal.providers
  const chosen = config?.items.find((p) => p.id === config.active)
  const id = config?.queue?.[0]
  const entry = journal.data.entries.find((e) => e.id === id && !e.private)
  const entryRevision = canonical(entry)
  const manual = entry && canonical(manualFields(journal.get(), entry.id))
  useEffect(() => {
    if (!isNative || !config?.allowed || !id || !chosen || !entry) return
    let active = true
    const snapshot = journal.get()
    const t = setTimeout(() => void organizePersonal(snapshot, entry, journal.get, journal.change, () => active), 100)
    return () => {
      active = false
      clearTimeout(t)
    }
  }, [journal.session, config?.allowed, chosen, id, entryRevision, manual])
  return { sync, running, error, progress, refresh: () => setRev((n) => n + 1) }
}

import { useEffect, useRef, useState } from 'react'
import type { useJournal } from './journal'
import { signOut, syncBook } from './sync'
import { native, isNative } from './native'
import { prompt, suggestion } from './provider'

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
        if (saved && applied) setError('')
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
  useEffect(() => {
    if (!isNative || !config?.allowed || !id || !chosen || !entry) return
    let active = true
    const valid = () => {
      const current = journal.get()
      return (
        active &&
        current.session === journal.session &&
        current.providers?.allowed &&
        current.providers.active === chosen.id &&
        current.providers.queue?.[0] === id &&
        current.data.entries.some((e) => e.id === id && !e.private && e.text === entry.text)
      )
    }
    const run = async () => {
      if (!valid()) return
      let result
      try {
        const response = await native('inference', {
          base: chosen.base,
          key: chosen.key,
          model: chosen.model,
          text: prompt(entry),
        })
        result = suggestion(response.output || '', entry)
      } catch {
        result = { id, status: 'failed' as const, version: 0 }
      }
      if (!valid()) return
      await journal.change((s) => {
        const providers = s.providers
        if (!valid() || !providers) return s
        return {
          ...s,
          providers: {
            ...providers,
            queue: providers.queue?.slice(1),
            results: [result, ...(providers.results || []).filter((r) => r.id !== id)],
          },
        }
      })
    }
    const t = setTimeout(() => void run(), 100)
    return () => {
      active = false
      clearTimeout(t)
    }
  }, [journal.session, config?.allowed, chosen, id, entry?.text])
  return { sync, running, error, progress, refresh: () => setRev((n) => n + 1) }
}

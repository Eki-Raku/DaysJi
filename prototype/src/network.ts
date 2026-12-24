import { useEffect, useRef, useState } from 'react'
import type { Journal, useJournal } from './journal'
import type { Entry } from './types'
import { isSessionError, request, requestProfile, signOut, syncBook } from './sync'
import { native, isNative } from './native'
import { prompt, suggestion } from './provider'
import { canonical, keyOf, preferencesKey, type Digest, type Profile, type Session } from './replica'
import { activeReminderDevices } from './reminderTargets'

const manualFields = (state: Journal, id: string) => state.providers?.manualFields?.[id]
type SyncReceipt = { snapshot: Journal; verified: boolean }
type DeviceList = { session: Session; items?: Profile['devices']; failed?: boolean }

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
  const active = useRef<Promise<SyncReceipt | undefined>>(undefined)
  const scheduled = useRef<number>(undefined)
  const again = useRef(false)
  const rejected = useRef<Session>(undefined)
  const [expired, setExpired] = useState<Session>()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const [rev, setRev] = useState(0)
  const [devices, setDevices] = useState<DeviceList>()
  const [missingReceivers, setMissingReceivers] = useState<{ session: Session; ids: string[] }>()
  const lookup = useRef<{ session: Session; promise: Promise<Profile> }>(undefined)
  const expire = (session: Session) => {
    if (journal.get().session !== session || rejected.current === session) return
    rejected.current = session
    setExpired(session)
  }

  // Only share a request in flight. Each new sync must recheck the session with the server.
  const loadProfile = (session: Session): Promise<Profile> => {
    if (lookup.current?.session === session) return lookup.current.promise
    const current = () => lookup.current?.promise === promise &&
      journal.get().session === session && rejected.current !== session
    const promise: Promise<Profile> = requestProfile(session).then((profile) => {
      if (current()) {
        const live = activeReminderDevices(profile.devices, session.deviceId)
        if (live) setDevices({ session, items: profile.devices })
        else {
          setMissingReceivers(undefined)
          setDevices({ session, failed: true })
        }
      }
      return profile
    }, (err) => {
      if (current()) {
        setMissingReceivers(undefined)
        if (isSessionError(err)) expire(session)
        else setDevices((old) => ({ session, items: old?.session === session ? old.items : undefined, failed: true }))
      }
      throw err
    }).finally(() => {
      if (lookup.current?.promise === promise) lookup.current = undefined
    })
    lookup.current = { session, promise }
    return promise
  }
  const refreshDevices = () => {
    const session = journal.get().session
    if (!session || rejected.current === session || active.current) return
    void loadProfile(session).then((profile) => {
      const ids = journal.get().pref.deviceIds
      const live = activeReminderDevices(profile.devices, session.deviceId)
      if (journal.get().session === session && live && ids?.length && !ids.some((id) => live.has(id)) &&
          missingReceivers?.session !== session) setRev((n) => n + 1)
    }).catch(() => {})
  }
  const revokeDevice = async (session: Session, id: string) => {
    if (journal.get().session !== session || rejected.current === session) return
    try {
      await request('devices/revoke', { id }, session)
    } catch (err) {
      if (isSessionError(err)) expire(session)
      throw err
    }
    if (journal.get().session !== session) return
    // A response issued before revocation must never restore the revoked row.
    if (lookup.current?.session === session) lookup.current = undefined
    setMissingReceivers(undefined)
    setDevices((old) => old?.session === session
      ? { ...old, items: old.items?.filter((device) => device.id !== id) }
      : old)
    setRev((n) => n + 1)
  }
  const performSync = async () => {
    const before = journal.get()
    const session = before.session
    if (!session || session === rejected.current) return
    setRunning(true)
    setProgress('')
    const valid = () => before === journal.get()
    try {
      let reconciled = false
      let profile: Profile | undefined
      const updated = await syncBook(before, valid, (confirmed, total) => {
        // Early returns for privacy and vault reconciliation may save a partial snapshot.
        reconciled = true
        if (valid() && total > 1000) setProgress('同步中 · ' + confirmed + ' / ' + total)
      }, async (session) => (profile = await loadProfile(session)))
      const ids = updated.pref.deviceIds
      let missing: string[] | undefined
      const live = activeReminderDevices(profile?.devices, session.deviceId)
      if (valid() && reconciled && live && ids?.length && !ids.some((id) => live.has(id)) &&
          !updated.meta?.conflicts.some((row) => keyOf(row) === preferencesKey)) {
        // A receiver may have joined after the initial /me read. Confirm against a
        // device list read after observing the synchronized preferences.
        const latest = await loadProfile(session).catch((err: unknown) => {
          if (isSessionError(err)) throw err
        })
        const confirmed = activeReminderDevices(latest?.devices, session.deviceId)
        if (confirmed && !ids.some((id) => confirmed.has(id))) missing = ids
      }
      if (valid()) {
        let applied = false
        const saved = await journal.change((s) => {
          if (s !== before) return s
          applied = true
          return updated
        })
        const snapshot = journal.get()
        if (saved && applied && snapshot.session === session) {
          setMissingReceivers(missing ? { session, ids: missing } : undefined)
          setError(Object.keys(updated.meta?.blockedTransfers || {}).length
            ? '另一台设备新增或修改了关联计划，请核对后继续转私密'
            : '')
          const verified = reconciled && !snapshot.meta?.legacyMissing && snapshot.data === updated.data &&
            snapshot.pref === updated.pref && snapshot.meta?.versions === updated.meta?.versions
          return { snapshot, verified }
        }
      }
    } catch (err) {
      if (journal.get().session === session) setMissingReceivers(undefined)
      if (isSessionError(err)) {
        // A local edit may have replaced the snapshot while the rejected session stayed the same.
        expire(session)
      } else if (valid()) {
        setError(err instanceof Error ? err.message : '同步失败，请重试')
      }
    } finally {
      setRunning(false)
      setProgress('')
      if (again.current) {
        again.current = false
        setRev((n) => n + 1)
      }
    }
  }
  const startSync = () => {
    if (active.current) {
      again.current = true
      return active.current
    }
    clearTimeout(scheduled.current)
    active.current = performSync().finally(() => { active.current = undefined })
    return active.current
  }
  const sync = async () => !!(await startSync())
  const verifyNotification = async (session: Session, pending: () => boolean) => {
    // A previous sync may already have fetched its rows before the notification was opened.
    if (active.current) await active.current
    if (!pending() || journal.get().session !== session || rejected.current === session) return
    const receipt = await startSync()
    if (receipt?.verified && receipt.snapshot === journal.get() && receipt.snapshot.session === session)
      return receipt.snapshot
  }
  useEffect(() => {
    if (!expired || !journal.session) return
    if (journal.session !== expired) {
      rejected.current = undefined
      setExpired(undefined)
      return
    }
    let stopped = false
    let retry: ReturnType<typeof setTimeout> | undefined
    const shelve = async () => {
      if (stopped || journal.get().session !== expired) return
      await journal.change((s) => s.session === expired ? signOut(s) : s)
      if (!stopped && journal.get().session === expired) retry = setTimeout(shelve, 1000)
    }
    void shelve()
    return () => {
      stopped = true
      clearTimeout(retry)
    }
  }, [expired, journal.session])
  useEffect(() => {
    setError('')
    setDevices((old) => old?.session === journal.session ? old : undefined)
    if (lookup.current?.session !== journal.session) lookup.current = undefined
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
  const scheduleSync = () => {
    if (!journal.session || !isNative) return
    clearTimeout(scheduled.current)
    const id = window.setTimeout(() => void sync(), 600)
    scheduled.current = id
    return () => clearTimeout(id)
  }
  useEffect(scheduleSync, [journal.session, rev, !!journal.secret])
  // Clearing dirty/optOut after a successful upload must not trigger a second sync.
  useEffect(() => {
    if (journal.meta?.dirty || journal.meta?.optOut) return scheduleSync()
  }, [journal.session, journal.meta?.dirty, journal.meta?.modified, journal.meta?.optOut])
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
    if (!isNative || (expired && journal.session === expired) || !config?.allowed || !id || !chosen || !entry) return
    let active = true
    const snapshot = journal.get()
    const t = setTimeout(() => void organizePersonal(snapshot, entry, journal.get, journal.change,
      () => active && (!snapshot.session || snapshot.session !== rejected.current)), 100)
    return () => {
      active = false
      clearTimeout(t)
    }
  }, [journal.session, expired, config?.allowed, chosen, id, entryRevision, manual])
  const deviceList = devices?.session === journal.session ? devices : undefined
  const live = journal.session && !deviceList?.failed &&
    activeReminderDevices(deviceList?.items, journal.session.deviceId)
  const ids = journal.pref.deviceIds
  const receiverStatus = !journal.session || !ids ? 'available' : !ids.length ? 'off' :
    !live ? 'unknown' : ids.some((id) => live.has(id)) ? 'available' :
    missingReceivers?.session === journal.session && canonical(missingReceivers.ids) === canonical(ids)
      ? 'missing' : 'unknown'
  return {
    sync, verifyNotification, expired, running, error, progress, refresh: () => setRev((n) => n + 1),
    devices: deviceList, receiverStatus, refreshDevices, revokeDevice,
  }
}

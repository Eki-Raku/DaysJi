import { useEffect, useRef, useState } from 'react'
import type { Data, Entry } from './types'
import { seed } from './model'
import { isNative, native } from './native'
import { reminders } from './offlineRules'

const key = 'daysji:web-v3'
const prefInit = {
  dark: false,
  ai: isNative, // Offline categorisation only. No network or model access.
  due: true,
  memory: true,
  month: true,
  year: true,
  delivery: '09:00',
  omitted: [] as string[],
}
type Prefs = typeof prefInit
type Journal = { data: Data; pref: Prefs; drafts: Entry[] }
const blank = (): Journal => ({ data: { entries: [], chains: [], plans: [] }, pref: prefInit, drafts: [] })

function read(json: string | null, priv: boolean) {
  if (json === null) return blank()
  const state = JSON.parse(json) as Journal
  const { data } = state
  if (
    ![data.entries, data.plans, data.chains].every(
      (items) =>
        Array.isArray(items) &&
        items.every((item) => !!item.private === priv && typeof item.id === 'string'),
    )
  )
    throw new Error('记录分区损坏')
  return { data, pref: { ...prefInit, ...state.pref }, drafts: state.drafts || [] }
}

export async function loadJournal(): Promise<Journal> {
  if (isNative) return read((await native('load')).ordinary, false)
  try {
    const saved = localStorage.getItem(key)
    if (saved) return read(saved, false)
  } catch {
    /* Browser demo only. */
  }
  return { ...blank(), data: seed() }
}

// Never send a private draft, review choice or reference to the ordinary file.
function partition({ data, pref, drafts }: Journal, priv: boolean): Journal {
  const include = (value: { private?: boolean }) => !!value.private === priv
  const entries = data.entries.filter(include)
  const ids = new Set(entries.map((entry) => entry.id))
  const plans = data.plans
    .filter(include)
    .map((p) => ({
      ...p,
      source: p.source && ids.has(p.source) ? p.source : undefined,
      completed: p.completed?.filter((id) => ids.has(id)),
    }))
  const chains = data.chains.filter(include).map((c) => ({ ...c, ids: c.ids.filter((id) => ids.has(id)) }))
  const omitted = pref.omitted.filter((k) => ids.has(k.replace(/^\d{4}(-\d{2})?-/, '')))
  return { data: { entries, plans, chains }, pref: { ...pref, omitted }, drafts: drafts.filter(include) }
}

function join(a: Journal, b: Journal): Journal {
  return {
    data: {
      entries: [...a.data.entries, ...b.data.entries],
      chains: [...a.data.chains, ...b.data.chains],
      plans: [...a.data.plans, ...b.data.plans],
    },
    pref: { ...a.pref, omitted: [...a.pref.omitted, ...b.pref.omitted] },
    drafts: [...a.drafts, ...b.drafts],
  }
}

export function useJournal(start: Journal, notify: (text: string) => void) {
  const [state, setState] = useState(start)
  const [enabled, setEnabled] = useState(false)
  const current = useRef(start)
  const unlocked = useRef(false)
  const epoch = useRef(0)
  const pending = useRef(Promise.resolve())
  function show(value: Journal) {
    current.current = value
    setState(value)
  }

  function enqueue(action: (version: number) => Promise<void>): Promise<boolean> {
    const version = epoch.current
    const task = pending.current.then(async () => {
      if (version !== epoch.current) return false
      try {
        await action(version)
        return version === epoch.current
      } catch (error) {
        if (version === epoch.current) notify(error instanceof Error ? error.message : '保存失败，请重试')
        return false
      }
    })
    pending.current = task.then(() => {})
    return task
  }

  async function schedule(request = false) {
    if (!isNative) return
    try {
      const { data, pref } = partition(current.current, false)
      const result = await native('notifications', { request, items: reminders(data, pref, new Date()) })
      setEnabled(result.enabled)
      if (request && !result.enabled) notify('请在系统设置中允许大世记发送通知')
    } catch {
      notify('系统提醒未能更新，请检查通知设置')
    }
  }

  useEffect(() => {
    if (!isNative) return
    const refresh = () => void schedule()
    refresh()
    window.addEventListener('daysji-resume', refresh)
    return () => window.removeEventListener('daysji-resume', refresh)
  }, [])
  useEffect(() => {
    if (isNative) void native('theme', { dark: state.pref.dark }).catch(() => {})
  }, [state.pref.dark])

  const unlock = () =>
    enqueue(async (version) => {
      if (!isNative || unlocked.current) return
      const secret = read((await native('unlock')).vault, true)
      if (version !== epoch.current) {
        await native('lock')
        return
      }
      unlocked.current = true
      show(join(current.current, secret))
    })

  function lock() {
    if (!isNative) return
    epoch.current++
    unlocked.current = false
    show(partition(current.current, false))
    void native('lock').catch(() => {})
  }

  // A cross-scope import opens a short-lived vault session for this write
  // only. Publish the new React state only after the atomic write succeeded.
  function change(mutator: (s: Journal) => Journal, needsVault = false) {
    return enqueue(async (version) => {
      const ephemeral = isNative && needsVault && !unlocked.current
      try {
        const base = ephemeral
          ? join(current.current, read((await native('unlock')).vault, true))
          : current.current
        if (version !== epoch.current) return
        const next = mutator(base)
        const ordinary = partition(next, false)
        const text = JSON.stringify(ordinary)
        if (isNative) {
          const vault = unlocked.current || ephemeral ? JSON.stringify(partition(next, true)) : undefined
          await native('save', { ordinary: text, vault })
        } else {
          try {
            localStorage.setItem(key, text)
          } catch {
            notify('浏览器存储不可用，本次修改仅在当前页面保留')
          }
        }
        if (version !== epoch.current) {
          if (isNative) show(read((await native('load')).ordinary, false))
          return
        }
        show(ephemeral ? ordinary : next)
        if (next.data !== base.data || next.pref !== base.pref) void schedule()
      } finally {
        if (ephemeral) await native('lock')
      }
    })
  }

  const update = (transform: (data: Data) => Data) => change((s) => ({ ...s, data: transform(s.data) }))
  const field = <K extends keyof Prefs>(k: K, value: Prefs[K]) =>
    change((s) => ({ ...s, pref: { ...s.pref, [k]: value } }))
  const setDraft = (draft: Entry | undefined, scope: boolean) =>
    change(
      (s) => ({
        ...s,
        drafts: [
          ...s.drafts.filter((e) => !!e.private !== scope && e.id !== draft?.id),
          ...(draft ? [draft] : []),
        ],
      }),
      scope,
    )
  const reset = () => {
    if (!isNative) return change(() => ({ ...blank(), data: seed() }))
  }
  return { ...state, update, field, unlock, lock, change, setDraft, reset, enabled, schedule }
}

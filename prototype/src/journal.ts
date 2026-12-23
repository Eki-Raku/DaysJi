import { useEffect, useRef, useState } from 'react'
import type { Data, Entry } from './types'
import { fresh, type Session, type Replica } from './replica'
import type { Secret } from './vaultSync'
import type { ProviderState } from './provider'
import { seed } from './model'
import { isNative, native } from './native'
import { upcoming } from './reminderTargets'

const key = 'daysji:web-v3'
const prefInit = {
  dark: false,
  theme: '系统' as '系统' | '浅色' | '深色',
  timeZone: undefined as string | undefined,
  deviceIds: undefined as string[] | undefined,
  section: '月度',
  ai: isNative, // Offline categorisation only. No network or model access.
  due: true,
  memory: true,
  month: true,
  year: true,
  delivery: '09:00',
  omitted: [] as string[],
}
type Prefs = typeof prefInit
type Shelf = { data: Data; pref: Prefs; drafts: Entry[]; meta?: Replica; providers?: ProviderState }
type Release = { id: string; original: Entry }
type PrivateShelf = Pick<Shelf, 'data' | 'pref' | 'drafts'> & {
  secret?: Secret
  importDraft?: string
  releaseCopies?: Release[]
}
export type Journal = Shelf & {
  session?: Session
  shelves?: Record<string, Shelf>
  secret?: Secret
  releaseCopies?: Release[]
  importDraft?: string
  privateShelves?: Record<string, PrivateShelf>
}
const owner = (s: Journal) => s.session?.userId || 'local'
export const blank = (): Journal => ({
  data: { entries: [], chains: [], plans: [] },
  pref: prefInit,
  drafts: [],
})

function read(json: string | null, priv: boolean) {
  if (json === null) return blank()
  const state = JSON.parse(json) as Journal
  const { data } = state
  if (
    ![data.entries, data.plans, data.chains].every(
      (items) =>
        Array.isArray(items) && items.every((item) => !!item.private === priv && typeof item.id === 'string'),
    )
  )
    throw new Error('记录分区损坏')
  const theme = state.pref?.theme ?? (state.pref?.dark ? '深色' : '浅色')
  return {
    ...state,
    data,
    pref: { ...prefInit, ...state.pref, theme },
    drafts: (state.drafts || []).filter((e) => !!e.private === priv),
  }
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
export function partition(state: Journal, priv: boolean): Journal {
  const { data, pref, drafts, session, shelves, secret, privateShelves, importDraft, meta, providers } = state
  const include = (value: { private?: boolean }) => !!value.private === priv
  const entries = data.entries.filter(include)
  const ids = new Set(entries.map((entry) => entry.id))
  const plans = data.plans.filter(include).map((p) => ({
    ...p,
    source: p.source && ids.has(p.source) ? p.source : undefined,
    completed: p.completed?.filter((id) => ids.has(id)),
  }))
  const chains = data.chains.filter(include).map((c) => ({ ...c, ids: c.ids.filter((id) => ids.has(id)) }))
  const omitted = pref.omitted.filter((k) => ids.has(k.replace(/^\d{4}(-\d{2})?-/, '')))
  const extra = priv
    ? { secret, privateShelves, importDraft, releaseCopies: state.releaseCopies }
    : { session, shelves, meta, providers }
  return {
    ...extra,
    data: {
      entries: entries.map((e) => ({ ...e, source: e.source && ids.has(e.source) ? e.source : undefined })),
      plans,
      chains,
    },
    pref: { ...(priv ? prefInit : pref), omitted },
    drafts: drafts.filter(include),
  }
}

function unpack(raw: string | null, state: Journal): Journal {
  if (!raw) return blank()
  const parsed = JSON.parse(raw)
  const shelves: Record<string, PrivateShelf> = parsed.byOwner ?? { local: read(raw, true) }
  const id = owner(state)
  const active = shelves[id] || blank()
  delete shelves[id]
  return { ...active, privateShelves: shelves }
}
function pack(state: Journal) {
  const { privateShelves, ...privateData } = partition(state, true)
  return JSON.stringify({ byOwner: { ...privateShelves, [owner(state)]: privateData } })
}
export function join(a: Journal, b: Journal): Journal {
  return {
    ...a,
    secret: b.secret,
    releaseCopies: b.releaseCopies,
    importDraft: b.importDraft,
    privateShelves: b.privateShelves,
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

  const revision = useRef(0)
  async function schedule(request = false) {
    if (!isNative) return
    try {
      const version = ++revision.current
      const items = await upcoming(partition(current.current, false), new Date())
      if (version !== revision.current && !request) return
      const result = await native('notifications', { request, items })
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
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  )
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const refresh = () => {
      if (isNative)
        void native('appearance')
          .then((v) => setSystemDark(v.dark))
          .catch(() => setSystemDark(media.matches))
      else setSystemDark(media.matches)
    }
    refresh()
    media.addEventListener('change', refresh)
    window.addEventListener('daysji-resume', refresh)
    window.addEventListener('daysji-appearance', refresh)
    return () => {
      media.removeEventListener('change', refresh)
      window.removeEventListener('daysji-resume', refresh)
      window.removeEventListener('daysji-appearance', refresh)
    }
  }, [])
  const dark = state.pref.theme === '系统' ? systemDark : state.pref.theme === '深色'
  useEffect(() => {
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    if (isNative) void native('theme', { dark }).catch(() => {})
  }, [dark])

  const unlock = () =>
    enqueue(async (version) => {
      if (!isNative || unlocked.current) return
      const secret = unpack((await native('unlock')).vault, current.current)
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
          ? join(current.current, unpack((await native('unlock')).vault, current.current))
          : current.current
        if (version !== epoch.current) return
        let next = mutator(base)
        if (next === base) return
        const userEdit = next.meta === base.meta
        const switching = owner(base) !== owner(next)
        if (
          !switching &&
          next.session &&
          next.meta === base.meta &&
          (next.data !== base.data || next.pref !== base.pref)
        ) {
          const meta = base.meta || fresh()
          const queue = new Set(meta.queue)
          const old = new Map(base.data.entries.map((e) => [e.id, e]))
          const visible = new Set(next.data.entries.filter((e) => !e.private).map((e) => e.id))
          if (meta.cloud && !meta.optOut && !next.providers?.allowed)
            for (const e of next.data.entries) if (!e.private && !old.has(e.id)) queue.add(e.id)
          const same = (id: string) =>
            visible.has(id) && next.data.entries.find((e) => e.id === id)?.text === old.get(id)?.text
          next = {
            ...next,
            meta: {
              ...meta,
              modified: Date.now(),
              dirty: true,
              queue: [...queue].filter((id) => visible.has(id)),
              results: meta.results?.filter((r) => same(r.id)),
              conflicts: meta.conflicts.filter((r) => r.kind !== 'entry' || visible.has(r.id)),
            },
          }
        }
        if (!switching && next.providers && next.data !== base.data && next.providers === base.providers) {
          const old = new Map(base.data.entries.map((e) => [e.id, e]))
          const visible = new Map(next.data.entries.filter((e) => !e.private).map((e) => [e.id, e]))
          const queue = new Set(next.providers.queue)
          for (const e of visible.values()) {
            if (userEdit && !old.has(e.id) && next.providers.allowed) queue.add(e.id)
            else if (old.get(e.id)?.text !== e.text) queue.delete(e.id)
          }
          next = {
            ...next,
            providers: {
              ...next.providers,
              queue: [...queue].filter((id) => visible.has(id)),
              results: next.providers.results?.filter(
                (r) => visible.has(r.id) && visible.get(r.id)?.text === old.get(r.id)?.text,
              ),
            },
          }
        }
        const ordinary = partition(next, false)
        const text = JSON.stringify(ordinary)
        if (isNative) {
          const vault = switching
            ? needsVault
              ? JSON.stringify({ byOwner: base.privateShelves || {} })
              : undefined
            : unlocked.current || ephemeral
              ? pack(next)
              : undefined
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
        if (switching && unlocked.current) {
          unlocked.current = false
          void native('lock').catch(() => {})
        }
        show(ephemeral || switching ? ordinary : next)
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
  async function readImport() {
    let found: string | null = null
    if (
      !(await change((s) => {
        found = s.importDraft ?? null
        return s
      }, true))
    )
      throw Error('未能验证身份')
    return found
  }
  const saveImport = (text: string | null) => change((s) => ({ ...s, importDraft: text || undefined }), true)
  return {
    ...state,
    dark,
    update,
    field,
    unlock,
    lock,
    change,
    setDraft,
    reset,
    enabled,
    schedule,
    readImport,
    saveImport,
    get: () => current.current,
    isUnlocked: () => unlocked.current,
  }
}

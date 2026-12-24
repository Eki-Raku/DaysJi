import { useEffect, useRef, useState } from 'react'
import type { Data, Entry } from './types'
import { canonical, fresh, publicRows, recordDeletions, type Session, type Replica } from './replica'
import type { Secret } from './vaultSync'
import type { ProviderState } from './provider'
import { seed } from './model'
import { isNative, native } from './native'
import { notificationSchedule } from './reminderTargets'
import { factView } from './factView'
import { reconcileImport } from './ocrGeometry'
import { pruneEmptyTopics } from './offlineRules'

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
  transferTargets?: Record<string, string>
}
export type Journal = Shelf & {
  session?: Session
  shelves?: Record<string, Shelf>
  secret?: Secret
  releaseCopies?: Release[]
  transferTargets?: Record<string, string>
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
    ![data.entries, data.plans, data.chains, data.reviewCovers ?? []].every(
      (items) =>
        Array.isArray(items) && items.every((item) => !!item.private === priv && typeof item.id === 'string'),
    )
  )
    throw new Error('记录分区损坏')
  const theme = state.pref?.theme ?? (state.pref?.dark ? '深色' : '浅色')
  return {
    ...state,
    data: pruneEmptyTopics(data),
    pref: { ...prefInit, ...state.pref, theme, delivery: state.pref?.delivery || prefInit.delivery },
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
  const reviewCovers = data.reviewCovers?.filter(include)
  const omitted = pref.omitted.filter((k) => ids.has(k.replace(/^\d{4}(-\d{2})?-/, '')))
  const extra = priv
    ? { secret, privateShelves, importDraft, releaseCopies: state.releaseCopies, transferTargets: state.transferTargets }
    : { session, shelves, meta, providers }
  return {
    ...extra,
    data: {
      entries: entries.map((e) => ({ ...e, source: e.source && ids.has(e.source) ? e.source : undefined })),
      plans,
      chains,
      ...(reviewCovers?.length ? { reviewCovers } : {}),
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
  const reviewCovers = [...(a.data.reviewCovers ?? []), ...(b.data.reviewCovers ?? [])]
  return {
    ...a,
    secret: a.session && b.secret?.deviceId === a.session.deviceId ? b.secret : undefined,
    releaseCopies: b.releaseCopies,
    transferTargets: b.transferTargets,
    importDraft: b.importDraft,
    privateShelves: b.privateShelves,
    data: {
      entries: [...a.data.entries, ...b.data.entries],
      chains: [...a.data.chains, ...b.data.chains],
      plans: [...a.data.plans, ...b.data.plans],
      ...(reviewCovers.length ? { reviewCovers } : {}),
    },
    pref: { ...a.pref, omitted: [...a.pref.omitted, ...b.pref.omitted] },
    drafts: [...a.drafts, ...b.drafts],
  }
}

// Device-local only. The locked journal can warn at logout without retaining
// the type, count, IDs or content of outstanding changes.
export function markPendingReview(state: Journal): Journal {
  if (!state.session) return state
  const { data, pref } = partition(state, true)
  const needsReview = !!(state.releaseCopies?.length || state.secret?.conflict ||
    (state.secret && canonical(state.secret.previous) !== canonical({ data, omitted: pref.omitted })))
  if (!!state.meta?.needsReview === needsReview) return state
  return { ...state, meta: { ...(state.meta || fresh()), needsReview: needsReview || undefined } }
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
  const scheduling = useRef(Promise.resolve())
  const [scheduleFailed, setScheduleFailed] = useState(false)
  function schedule(request = false) {
    if (!isNative) return Promise.resolve()
    const version = ++revision.current
    // Host calls replace all alarms. Finish older calls before applying a newer snapshot.
    scheduling.current = scheduling.current.then(async () => {
      if (version !== revision.current && !request) return
      try {
        const snapshot = await notificationSchedule(factView(partition(current.current, false)), new Date())
        if (version !== revision.current && !request) return
        const result = await native('notifications', { request, ...snapshot })
        if (request && !result.enabled) notify('请在系统设置中允许大世记发送通知')
        if (version !== revision.current) return
        setEnabled(result.enabled)
        setScheduleFailed(false)
      } catch {
        if (version !== revision.current) return
        setScheduleFailed(true)
        notify('系统提醒未能更新，可在通知偏好中重试')
      }
    })
    return scheduling.current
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
    if (isNative) void native('theme', { dark, system: state.pref.theme === '系统' }).catch(() => {})
  }, [dark, state.pref.theme])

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
    return native('lock').then(() => true, () => false)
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
        if (next.data !== base.data) {
          const clean = pruneEmptyTopics(next.data)
          if (clean !== next.data) next = { ...next, data: clean }
          // A private photo write and its protected progress must commit in the same snapshot.
          if (!switching && next.importDraft && (ephemeral || unlocked.current))
            next = { ...next, importDraft: reconcileImport(next.importDraft, next.data.entries) }
        }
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
          const deletions = recordDeletions(meta, publicRows(base.data, base.pref), publicRows(next.data, next.pref))
          const moved = base.data.entries.filter((e) => !e.private && !visible.has(e.id))
          const newPrivate = next.data.entries.filter((e) => e.private && !old.has(e.id))
          // The editor assigns a new ID during its single-record cross-partition save.
          const targets = { ...base.transferTargets, ...next.transferTargets }
          if (needsVault && moved.length === 1 && newPrivate.length === 1)
            targets[moved[0].id] = newPrivate[0].id
          const transfers = { ...meta.transfers }
          for (const id of Object.keys(targets))
            if (deletions?.['entry/' + id]) transfers[id] = true
          const same = (id: string) =>
            visible.has(id) && next.data.entries.find((e) => e.id === id)?.text === old.get(id)?.text
          next = {
            ...next,
            transferTargets: Object.keys(targets).length ? targets : undefined,
            meta: {
              ...meta,
              deletions,
              transfers,
              modified: Date.now(),
              dirty: true,
              queue: [...queue].filter((id) => visible.has(id)),
              results: meta.results?.filter((r) => same(r.id)),
              conflicts: meta.conflicts.filter((r) => r.kind !== 'entry' || visible.has(r.id)),
            },
          }
        }
        if (!switching && (ephemeral || unlocked.current || !isNative)) next = markPendingReview(next)
        if (!switching && next.providers && next.data !== base.data && next.providers === base.providers) {
          const old = new Map(base.data.entries.map((e) => [e.id, e]))
          const visible = new Map(next.data.entries.filter((e) => !e.private).map((e) => [e.id, e]))
          const queue = new Set(next.providers.queue)
          const manualFields = { ...next.providers.manualFields }
          for (const id of Object.keys(manualFields)) if (!visible.has(id)) delete manualFields[id]
          for (const e of visible.values()) {
            const prior = old.get(e.id)
            if (prior && prior !== e && prior.text === e.text) {
              for (const key of ['object', 'action', 'tags'] as const)
                if (canonical(prior[key]) !== canonical(e[key]))
                  manualFields[e.id] = { ...manualFields[e.id], [key]: true }
            }
            if (userEdit && !old.has(e.id) && next.providers.allowed) queue.add(e.id)
            else if (old.get(e.id)?.text !== e.text) queue.delete(e.id)
          }
          next = {
            ...next,
            providers: {
              ...next.providers,
              manualFields,
              queue: [...queue].filter((id) => visible.has(id)),
              results: next.providers.results?.filter(
                (r) => visible.has(r.id) && canonical(visible.get(r.id)) === canonical(old.get(r.id)),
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
        if (next.data !== base.data || next.pref !== base.pref || next.meta?.conflicts !== base.meta?.conflicts ||
            next.meta?.results !== base.meta?.results || next.providers?.results !== base.providers?.results)
          void schedule()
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
        const importDraft = reconcileImport(s.importDraft, s.data.entries)
        found = importDraft ?? null
        return importDraft === s.importDraft ? s : { ...s, importDraft }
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
    scheduleFailed,
    schedule,
    readImport,
    saveImport,
    get: () => current.current,
    isUnlocked: () => unlocked.current,
  }
}

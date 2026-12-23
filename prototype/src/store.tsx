import {
  createContext,
  useCallback,
  useContext,
  useState,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { isDetail, canMove, returnFromSheet } from './motion'
import type { Entry, Data, Plan } from './types'
import { today, seed, uid } from './model'

export const tabs = ['今天', '时间轴', '脉络', '到期'] as const
export type Tab = (typeof tabs)[number]
export type Layer = {
  page:
    | 'write'
    | 'entry'
    | 'date'
    | 'chain'
    | 'plan'
    | 'rule'
    | 'snooze'
    | 'complete'
    | 'profile'
    | 'search'
    | 'vault'
    | 'ocr'
    | 'preferences'
    | 'confirm'
    | 'ai'
    | 'manage'
    | 'digest'
  origin?: HTMLElement
  id?: string
  source?: string
  date?: string
  chain?: string
  text?: string
  title?: string
  ok?: string
  run?: () => void
  draft?: Entry
}
export type OpenLayer = (layer: Layer) => void
export const compare = (a: Entry, b: Entry) => (b.date + b.time).localeCompare(a.date + a.time)
export const nice = (date: string) =>
  date.length === 10
    ? date.slice(0, 4) + '年' + +date.slice(5, 7) + '月' + +date.slice(8, 10) + '日'
    : date || '日期未定'
export const dayName = (date: string) => (date === today ? '今天' : nice(date))
export const timeNow = () => new Date().toTimeString().slice(0, 5)
export function createEntry(date = today, priv = false): Entry {
  return { id: uid(), text: '', tags: [], object: '', action: '', date, time: timeNow(), private: priv }
}
const key = 'daysji:web-v3'
const prefInit = {
  dark: false,
  ai: false,
  due: true,
  memory: true,
  month: true,
  year: true,
  delivery: '09:00',
  omitted: [] as string[],
}
type Prefs = typeof prefInit
function initial() {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    if (value?.data) return value as { data: Data; pref: Prefs }
  } catch {}
  return { data: seed(), pref: prefInit }
}
export type Update = Dispatch<SetStateAction<Data>>
function useStore() {
  const [start] = useState(initial)
  const [data, update] = useState(start.data)
  const [pref, setPref] = useState(start.pref)
  const [vault, setVault] = useState(false)
  const [tab, setTab] = useState<Tab>('今天')
  const [date, setDate] = useState(today)
  const [layers, setLayers] = useState<Layer[]>([])
  const [leaving, setLeaving] = useState<Layer>()
  const [toast, setToast] = useState<{ text: string; entry?: string }>()
  const [draft, setDraft] = useState<Entry>()
  const [timelineDate, setTimelineDate] = useState('')
  const push: OpenLayer = (layer) => {
    setLeaving(undefined)
    setToast(undefined)
    setLayers((s) => [...s, layer])
  }
  const pop = () => {
    const top = layers.at(-1)
    if (top && isDetail(top) && !vault && canMove()) {
      setLeaving(top)
    } else {
      setLeaving(undefined)
      returnFromSheet(top, vault)
    }
    setLayers((s) => s.slice(0, -1))
  }
  // The interactive return has already played. Only remove its own page.
  const finishSwipe = useCallback((layer: Layer) => {
    setLayers((current) => (current.at(-1) === layer ? current.slice(0, -1) : current))
  }, [])
  const clear = () => {
    setLeaving(undefined)
    setLayers([])
  }
  const notify = (text: string, entry?: string) => setToast({ text, entry })
  const ask = (title: string, text: string, ok: string, run: () => void) =>
    push({ page: 'confirm', title, text, ok, run })
  const zone = (v: boolean) => {
    clear()
    setVault(v)
    setDate(today)
    setTimelineDate('')
    setTab('今天')
    setToast(undefined)
  }
  const jump = (to: Tab) => {
    clear()
    setToast(undefined)
    setTab(to)
  }
  const field = <K extends keyof Prefs>(k: K, value: Prefs[K]) => setPref((p) => ({ ...p, [k]: value }))
  const entries = data.entries.filter((e) => !!e.private === vault).sort(compare)
  const plans = data.plans.filter((p) => !!p.private === vault).sort((a, b) => a.due.localeCompare(b.due))
  const chains = data.chains.filter((c) => !!c.private === vault)
  const save = (entry: Entry, chainId?: string) => {
    update((d) => {
      const old = d.entries.find((e) => e.id === entry.id)
      const moved = old && !!old.private !== !!entry.private
      const related = d.chains.find(
        (c) => !!c.private === !!entry.private && !c.hidden && c.ids.includes(entry.source || ''),
      )
      const target = chainId ?? (!old && related?.id)
      const next = { ...entry, source: moved ? undefined : entry.source }
      return {
        entries: [
          next,
          ...d.entries
            .filter((e) => e.id !== entry.id)
            .map((e) => (moved && e.source === entry.id ? { ...e, source: undefined } : e)),
        ],
        chains: d.chains.map((c) => {
          if (moved) return { ...c, ids: c.ids.filter((i) => i !== entry.id) }
          if (c.id === target && !!c.private === !!entry.private && !c.ids.includes(entry.id))
            return { ...c, ids: [...c.ids, entry.id] }
          return c
        }),
        plans: moved
          ? d.plans.map((p) =>
              p.source === entry.id
                ? { ...p, private: entry.private, completed: [] }
                : p.completed?.includes(entry.id)
                  ? { ...p, completed: p.completed.filter((id) => id !== entry.id) }
                  : p,
            )
          : d.plans,
      }
    })
  }
  const savePlan = (plan: Plan) =>
    update((d) => ({ ...d, plans: [plan, ...d.plans.filter((p) => p.id !== plan.id)] }))
  const reset = () => {
    setDraft(undefined)
    zone(false)
    update(seed())
    setPref(prefInit)
    notify('已恢复示例记录')
  }
  useEffect(() => {
    const ids = new Set(data.entries.filter((e) => !e.private).map((e) => e.id))
    const safe = {
      entries: data.entries.filter((e) => !e.private),
      plans: data.plans.filter((p) => !p.private),
      chains: data.chains
        .filter((c) => !c.private)
        .map((c) => ({ ...c, ids: c.ids.filter((id) => ids.has(id)) })),
    }
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          data: safe,
          pref: {
            ...pref,
            omitted: pref.omitted.filter((k) => [...ids].some((id) => k.endsWith('-' + id))),
          },
        }),
      )
    } catch {
      notify('浏览器存储不可用，本次修改仅在当前页面保留')
    }
  }, [data, pref])
  useEffect(() => {
    if (toast) {
      const id = setTimeout(() => setToast(undefined), 2600)
      return () => clearTimeout(id)
    }
  }, [toast])
  useEffect(() => {
    document.title = '大世记 · ' + tab
  }, [tab])
  const cover = useRef<HTMLElement>(null)
  useEffect(() => {
    const visibility = () => {
      if (document.hidden && (vault || layers.some((l) => l.page === 'ocr'))) {
        if (cover.current) cover.current.hidden = false
        zone(false)
      } else if (!document.hidden && cover.current) cover.current.hidden = true
    }
    document.addEventListener('visibilitychange', visibility)
    return () => document.removeEventListener('visibilitychange', visibility)
  }, [vault, layers])
  return {
    tab,
    jump,
    date,
    setDate,
    layers,
    leaving,
    setLeaving,
    push,
    pop,
    finishSwipe,
    clear,
    notify,
    toast,
    setToast,
    ask,
    entries,
    plans,
    chains,
    update,
    save,
    savePlan,
    pref,
    field,
    vault,
    zone,
    reset,
    cover,
    draft,
    setDraft,
    timelineDate,
    setTimelineDate,
  }
}
export const Store = createContext<ReturnType<typeof useStore>>(null!)
export const useApp = () => useContext(Store)
export { useStore }

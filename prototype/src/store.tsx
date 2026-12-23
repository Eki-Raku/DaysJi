import { createContext, useCallback, useContext, useState, useEffect, useRef } from 'react'
import { isDetail, canMove, returnFromSheet } from './motion'
import type { Entry, Data, Plan } from './types'
import { today, uid } from './model'
import { useJournal, type loadJournal } from './journal'
import { isNative } from './native'
import { organize } from './offlineRules'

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
function useStore(start: Awaited<ReturnType<typeof loadJournal>>) {
  const [vault, setVault] = useState(false)
  const [tab, setTab] = useState<Tab>('今天')
  const [date, setDate] = useState(today)
  const [layers, setLayers] = useState<Layer[]>([])
  const [leaving, setLeaving] = useState<Layer>()
  const [toast, setToast] = useState<{ text: string; entry?: string }>()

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
  const journal = useJournal(start, notify)
  const { data, pref, update, field, enabled, schedule } = journal
  const draft = journal.drafts.find((e) => !!e.private === vault)
  const setDraft = (entry?: Entry) => journal.setDraft(entry, entry ? !!entry.private : vault)
  const ask = (title: string, text: string, ok: string, run: () => void) =>
    push({ page: 'confirm', title, text, ok, run })
  const zone = async (v: boolean) => {
    if (v && !(await journal.unlock())) return
    if (!v) journal.lock()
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
  const entries = data.entries.filter((e) => !!e.private === vault).sort(compare)
  const plans = data.plans.filter((p) => !!p.private === vault).sort((a, b) => a.due.localeCompare(b.due))
  const chains = data.chains.filter((c) => !!c.private === vault)
  const save = (entry: Entry, chainId?: string) => {
    return journal.change((s) => {
      const d = s.data
      const old = d.entries.find((e) => e.id === entry.id)
      const moved = old && !!old.private !== !!entry.private
      const related = d.chains.find(
        (c) => !!c.private === !!entry.private && !c.hidden && c.ids.includes(entry.source || ''),
      )
      const target = chainId ?? (!old && related?.id)
      const next = { ...entry, source: moved ? undefined : entry.source }
      const changed: Data = {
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
      return {
        ...s,
        drafts: s.drafts.filter((e) => e.id !== entry.id),
        data: isNative && !old && (entry.private || s.pref.ai) ? organize(changed, next) : changed,
      }
    }, !!entry.private || vault)
  }
  const savePlan = (plan: Plan) =>
    update((d) => ({ ...d, plans: [plan, ...d.plans.filter((p) => p.id !== plan.id)] }))
  const reset = () => {
    void journal.reset()
    zone(false)
    notify('已恢复示例记录')
  }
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
    const hide = () => {
      if (cover.current) cover.current.hidden = false
      if (vault || layers.some((l) => l.page === 'ocr') || document.querySelector('[data-private-draft]')) {
        void zone(false)
      }
    }
    const resume = () => {
      if (cover.current) cover.current.hidden = true
    }
    const visibility = () => (document.hidden ? hide() : resume())
    // Native photo pickers and authentication may make a WebView temporarily
    // hidden. Only the host knows when the app really went to the background.
    if (!isNative) document.addEventListener('visibilitychange', visibility)
    window.addEventListener('daysji-lock', hide)
    window.addEventListener('daysji-resume', resume)
    return () => {
      window.removeEventListener('daysji-lock', hide)
      window.removeEventListener('daysji-resume', resume)
      document.removeEventListener('visibilitychange', visibility)
    }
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
    enabled,
    schedule,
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

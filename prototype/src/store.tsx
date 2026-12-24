import { createContext, useCallback, useContext, useState, useEffect, useRef } from 'react'
import { isDetail, canMove, returnFromSheet, bridgesSheets } from './motion'
import type { Entry, Data, Plan } from './types'
import { detachPlanEntry, isFutureEntryDate, isUnoccurredText } from './composerLogic'
import { destination } from './reminderTargets'
import { isFactEntry } from './planRules'
import { factView } from './factView'
import { today, uid, nextDue, refreshToday, zonedTime } from './model'
import { useJournal, type loadJournal } from './journal'
import { isNative, native } from './native'
import { useNetwork } from './network'
import { usePhotoTask } from './photoTask'
import { derivedChains, evidenceFor, revise } from './insights'
import { organize } from './offlineRules'

export const tabs = ['今天', '时间线', '大事记', '提醒'] as const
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
    | 'about'
    | 'account'
    | 'recovery'
    | 'appearance'
    | 'notifications'
    | 'providers'
    | 'syncSettings'
    | 'objects'
    | 'export'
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
export const compare = (a: Entry, b: Entry) =>
  Number(a.date === '待定') - Number(b.date === '待定') ||
  b.date.localeCompare(a.date) || b.time.localeCompare(a.time)
export const nice = (date: string) =>
  date.length === 10
    ? date.slice(0, 4) + '年' + +date.slice(5, 7) + '月' + +date.slice(8, 10) + '日'
    : date || '日期未定'
export const dayName = (date: string) => (date === today ? '今天' : nice(date))
export const timeNow = (zone?: string) => zonedTime(new Date(), zone).slice(11, 16)
export function createEntry(date = today, priv = false, zone?: string): Entry {
  return {
    id: uid(),
    writtenAt: new Date().toISOString(),
    aiReferenceDate: zonedTime(new Date(), zone).slice(0, 10),
    text: '',
    tags: [],
    object: '',
    action: '',
    date,
    time: timeNow(zone),
    private: priv,
  }
}
function useStore(start: Awaited<ReturnType<typeof loadJournal>>) {
  const [vault, setVault] = useState(false)
  const [tab, setTab] = useState<Tab>('今天')
  const [date, setDate] = useState(today)
  const [, setToday] = useState(today)
  const [layers, setLayers] = useState<Layer[]>([])
  const [notification, setNotification] = useState<{ id: string; owner?: string }>()
  const announced = useRef<typeof notification>(undefined)
  const editing = layers.some(({ page }) => ['write', 'ocr', 'rule', 'complete'].includes(page))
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
    const keepSheet = bridgesSheets(layers.at(-2), top) && !journal.isUnlocked()
    if (top && (isDetail(top) || keepSheet) && !vault && canMove()) {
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
  const photoTask = usePhotoTask(journal, vault)
  const network = useNetwork(journal)
  const previousOwner = useRef(journal.session?.userId)
  useEffect(() => {
    if (previousOwner.current !== journal.session?.userId) {
      previousOwner.current = journal.session?.userId
      clear()
      setVault(false)
      setLeaving(undefined)
      setTimelineDate('')
      setTab('今天')
      setDate(today)
    }
  }, [journal.session?.userId])
  const { data, pref, field, enabled, schedule } = journal
  const evidence = evidenceFor(journal)
  const update = (transform: (d: Data) => Data) =>
    journal.change((s) => ({ ...s, data: revise(s, transform) }))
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
  useEffect(() => {
    function refresh() {
      const previous = refreshToday(pref.timeZone)
      if (previous !== today) {
        setToday(today)
        setDate((current) => (current === previous ? today : current))
        void journal.schedule()
      }
    }
    refresh()
    const ticker = setInterval(refresh, 15000)
    window.addEventListener('daysji-resume', refresh)
    return () => {
      clearInterval(ticker)
      window.removeEventListener('daysji-resume', refresh)
    }
  }, [pref.timeZone])
  useEffect(() => {
    if (!isNative) return
    // Native delivery is read-once. Hold just the opaque target until the
    // editor closes, then resolve against the latest version and permissions.
    const consume = () => {
      const owner = journal.get().session?.userId
      void native('notificationTarget').then(({ id }) => {
        if (id) setNotification({ id, owner })
      }).catch(() => notify('内容已更新'))
    }
    consume()
    window.addEventListener('daysji-notification', consume)
    window.addEventListener('daysji-resume', consume)
    return () => {
      window.removeEventListener('daysji-notification', consume)
      window.removeEventListener('daysji-resume', consume)
    }
  }, [])
  const snapshot = journal.get()
  useEffect(() => {
    if (!notification) return
    const { id, owner } = notification
    const state = snapshot
    if (owner !== state.session?.userId) {
      setNotification(undefined)
      return
    }
    if (editing) {
      if (announced.current !== notification) notify('完成编辑后查看提醒')
      announced.current = notification
      return
    }
    let cancelled = false
    void destination(factView(state), id).catch(() => undefined).then((target) => {
      if (cancelled || state !== journal.get()) return
      setNotification(undefined)
      void journal.lock()
      setVault(false)
      setLeaving(undefined)
      setTimelineDate('')
      if (!target) {
        setLayers([])
        setTab(id.startsWith('p') ? '提醒' : '时间线')
        notify('内容已更新')
        return
      }
      setToast(undefined)
      setTab(target.page === 'plan' ? '提醒' : target.page === 'digest' ? '大事记' : '时间线')
      setLayers([target])
    })
    return () => { cancelled = true }
  }, [notification, editing, snapshot])
  const entries = factView(journal).data.entries.filter((e) => !!e.private === vault).sort(compare)
  const plans = data.plans.filter((p) => !!p.private === vault).sort((a, b) => a.due.localeCompare(b.due))
  const chains = [...data.chains, ...derivedChains(journal, evidence)].filter((c) => !!c.private === vault)
  const save = (entry: Entry, chainId?: string, transfer: 'move' | 'detach' | 'cancel' = 'move') => {
    return journal.change((s) => {
      const d = s.data
      const old = d.entries.find((e) => e.id === entry.id)
      const moved = old && !!old.private !== !!entry.private
      const related = d.chains.find(
        (c) => !!c.private === !!entry.private && !c.hidden && c.ids.includes(entry.source || ''),
      )
      const target = chainId ?? (!old && related?.id)
      const next = {
        ...entry,
        id: moved ? uid() : entry.id,
        ...(!old && !entry.writtenAt ? {
          writtenAt: new Date().toISOString(),
          aiReferenceDate: zonedTime(new Date(), s.pref.timeZone).slice(0, 10),
        } : {}),
        source: moved ? undefined : entry.source,
        periods: moved ? undefined : entry.periods,
        pending: isFutureEntryDate(entry.date, today) || isUnoccurredText(entry.text),
      }
      const changed: Data = {
        ...d,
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
        plans: d.plans.flatMap((p) => {
          const attached = p.source === entry.id
          const completed = p.completed?.includes(entry.id)
          if (moved && (attached || completed)) {
            if (transfer === 'cancel') return []
            if (transfer === 'move' && next.private)
              return [
                {
                  ...p,
                  id: uid(),
                  private: true,
                  source: attached ? next.id : undefined,
                  completed: completed ? [next.id] : [],
                },
              ]
            return [detachPlanEntry(p, entry.id)]
          }
          if (completed && old && old.date !== next.date && p.mode === '滚动') {
            const checked = factView(s).data.entries
            if (next.pending || next.date.length !== 10 ||
              (old.text === next.text && checked.find((e) => e.id === old.id)?.factBlocked))
              throw Error('完成记录需要确定的实际日期')
            const latest = checked
              .filter((e) => p.completed?.includes(e.id) && (e.id === next.id || (e.date.length === 10 && isFactEntry(e))))
              .map((e) => (e.id === next.id ? next.date : e.date))
              .sort()
              .at(-1)!
            return [{ ...p, due: nextDue(p, latest), snooze: undefined }]
          }
          return [p]
        }),
      }
      return {
        ...s,
        releaseCopies:
          moved && old.private && s.session
            ? [...(s.releaseCopies || []), { id: next.id, original: old }]
            : s.releaseCopies,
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
  useEffect(() => {
    // Cross-scope edits must not implicitly grant a later visit to the private area.
    if (isNative && !vault && !layers.length && journal.isUnlocked()) journal.lock()
  }, [vault, layers])
  const cover = useRef<HTMLElement>(null)
  useEffect(() => {
    const hide = () => {
      if (cover.current) cover.current.hidden = false
      if (
        vault ||
        journal.isUnlocked() ||
        layers.some((l) => ['recovery', 'ocr', 'providers', 'account', 'export'].includes(l.page)) ||
        document.querySelector('[data-private-draft]')
      ) {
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
    evidence,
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
    photoTask,
    journal,
    network,
    authenticate: journal.unlock,
    setDraft,
    timelineDate,
    setTimelineDate,
  }
}
export const Store = createContext<ReturnType<typeof useStore>>(null!)
export const useApp = () => useContext(Store)
export { useStore }

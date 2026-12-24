import { flushSync } from 'react-dom'
import { createContext, useCallback, useContext, useState, useEffect, useLayoutEffect, useRef } from 'react'
import { isDetail, canMove, returnFromSheet, bridgesSheets } from './motion'
import type { Entry, Data, Plan } from './types'
import { detachPlanEntry, isFutureEntryDate, isUnoccurredText } from './composerLogic'
import { destination } from './reminderTargets'
import { isFactEntry } from './planRules'
import { factView } from './factView'
import { today, uid, nextDue, refreshToday, zonedTime } from './model'
import { blank, partition, useJournal, type Journal, type loadJournal } from './journal'
import { isNative, native } from './native'
import { useNetwork } from './network'
import { usePhotoTask } from './photoTask'
import { derivedChains, evidenceFor, revise } from './insights'
import { organize } from './offlineRules'
import type { Session } from './replica'

export const tabs = ['今天', '时间线', '大事记', '提醒'] as const
export type Tab = (typeof tabs)[number]
export type Layer = {
  page:
    | 'write'
    | 'entry'
    | 'entryDelete'
    | 'entryVisibility'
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

// The expired shelf stays available to the storage queue until its write succeeds.
function whileSigningOut(journal: ReturnType<typeof useJournal>): ReturnType<typeof useJournal> {
  const unavailable = async () => false
  return {
    ...blank(), dark: journal.dark, enabled: false, scheduleFailed: false,
    get: blank, isUnlocked: () => false, unlock: unavailable, lock: () => undefined,
    change: unavailable, update: unavailable, field: unavailable, setDraft: unavailable,
    readImport: async () => null, saveImport: unavailable, reset: () => undefined, schedule: async () => {},
  }
}

function useStore(start: Awaited<ReturnType<typeof loadJournal>>) {
  const [vault, setVault] = useState(false)
  const [tab, setTab] = useState<Tab>('今天')
  const [date, setDate] = useState(today)
  const [, setToday] = useState(today)
  const [layers, setLayers] = useState<Layer[]>([])
  const [notification, setNotification] = useState<{ id: string; session?: Session }>()
  const cover = useRef<HTMLElement>(null)
  const [readingTarget, setReadingTarget] = useState(isNative)
  const announced = useRef<typeof notification>(undefined)
  const editing = layers.some(({ page }) => ['write', 'ocr', 'rule', 'complete'].includes(page))
  const [leaving, setLeaving] = useState<Layer>()
  const [toast, setToast] = useState<{ text: string; entry?: string; persistent?: boolean; exitReceipt?: true }>()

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
  const stored = useJournal(start, notify)
  const network = useNetwork(stored)
  const endingSession = !!network.expired && stored.session === network.expired
  const journal = endingSession ? whileSigningOut(stored) : stored
  const photoTask = usePhotoTask(journal, vault)
  const previousSession = useRef(journal.session)
  useLayoutEffect(() => {
    if (previousSession.current !== journal.session) {
      // The completion message can be batched with the transition back to local data.
      if (previousSession.current) setToast((last) => !journal.session && last?.exitReceipt ? last : undefined)
      previousSession.current = journal.session
      clear()
      setVault(false)
      setTimelineDate('')
      setTab('今天')
      setDate(today)
    }
  }, [journal.session])
  useLayoutEffect(() => {
    if (network.expired && !stored.session) setToast({
      text: '登录已失效。未同步的变更已保留在本机，请重新登录原账号后核对。',
      persistent: true,
    })
  }, [network.expired, stored.session])
  const { data, pref, field, enabled, schedule } = journal
  const evidence = evidenceFor(journal)
  const update = (transform: (d: Data) => Data) =>
    journal.change((s) => ({ ...s, data: revise(s, transform) }))
  const draft = journal.drafts.find((e) => !!e.private === vault)
  const setDraft = (entry?: Entry, scope = vault) => journal.setDraft(entry, entry ? !!entry.private : scope)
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
  useLayoutEffect(() => {
    if (!isNative) return
    // The native foreground and notification events can overlap. Cover cached
    // rows before the host reveals the WebView, until both reads have settled.
    let reads = 0
    const read = async () => {
      const session = stored.get().session
      reads++
      try {
        const { id } = await native('notificationTarget')
        if (id) setNotification({ id, session })
      } catch {
        notify('内容已更新')
      } finally {
        if (--reads === 0) setReadingTarget(false)
      }
    }
    const consume = () => {
      flushSync(() => setReadingTarget(true))
      void read()
    }
    // Keep the resume listener stable. The synchronous render can replace
    // listeners bound to the previous vault or sheet during this very event.
    const resume = () => {
      consume()
      if (cover.current) cover.current.hidden = true
    }
    void read()
    window.addEventListener('daysji-notification', consume)
    window.addEventListener('daysji-resume', resume)
    return () => {
      window.removeEventListener('daysji-notification', consume)
      window.removeEventListener('daysji-resume', resume)
    }
  }, [])
  const guestSnapshot = notification && !notification.session && !endingSession ? stored.get() : undefined
  useLayoutEffect(() => {
    if (!notification) return
    const { id, session } = notification
    if (endingSession || session !== stored.get().session) {
      setNotification(undefined)
      return
    }
    if (editing) {
      if (announced.current !== notification) notify('完成编辑后查看提醒')
      announced.current = notification
      return
    }
    let cancelled = false
    const pending = () => !cancelled && stored.get().session === session
    const finish = (target?: Awaited<ReturnType<typeof destination>>) => {
      if (!pending()) return
      cancelled = true
      setNotification(undefined)
      if (journal.isUnlocked()) void journal.lock()
      setVault(false)
      setLeaving(undefined)
      setTimelineDate('')
      if (!target) {
        setLayers([])
        setTab(id.startsWith('p') ? '提醒' : '时间线')
        setToast((current) => current?.persistent ? current : { text: '内容已更新' })
        return
      }
      setToast(undefined)
      setTab(target.page === 'plan' ? '提醒' : target.page === 'digest' ? '大事记' : '时间线')
      setLayers([target])
    }
    const deadline = session ? setTimeout(() => finish(), 15000) : undefined
    void (async () => {
      const state: Journal | undefined = session ? await network.verifyNotification(session, pending) : guestSnapshot
      if (!pending()) return
      const target = state && await destination(factView(partition(state, false)), id)
      finish(state === stored.get() ? target : undefined)
    })().catch(() => finish()).finally(() => clearTimeout(deadline))
    return () => {
      cancelled = true
      clearTimeout(deadline)
    }
  }, [notification, editing, journal.session, endingSession, guestSnapshot])
  // Authorisation for browsing is independent of the destination of an edit.
  const visible = (item: { private?: boolean }) => vault || !item.private
  const entries = factView(journal).data.entries.filter(visible).sort(compare)
  const plans = data.plans.filter(visible).sort((a, b) => a.due.localeCompare(b.due))
  const chains = [...data.chains, ...derivedChains(journal, evidence)].filter(visible)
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
    if (toast && !toast.persistent) {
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
    const visibility = () => {
      if (document.hidden) hide()
      else if (cover.current) cover.current.hidden = true
    }
    // Native photo pickers and authentication may make a WebView temporarily
    // hidden. Only the host knows when the app really went to the background.
    if (!isNative) document.addEventListener('visibilitychange', visibility)
    window.addEventListener('daysji-lock', hide)
    return () => {
      window.removeEventListener('daysji-lock', hide)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [vault, layers])
  return {
    checkingReminder: !!journal.session && !editing && (readingTarget || !!notification),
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
    toast: endingSession ? { text: '登录已失效，正在保留本机变更。' } : toast,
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
    privateScope: vault,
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
// Detail pages and editors can reference only one partition. Never infer ownership
// from the theme: an ordinary entry stays ordinary while the vault is open.
export function forLayer(app: ReturnType<typeof useStore>, layer: Layer) {
  if (!app.vault) return app
  const { page, id, source, chain, draft } = layer
  const entry = (key?: string) => key ? app.entries.find((e) => e.id === key) : undefined
  let owner: { private?: boolean } | undefined
  switch (page) {
    case 'entry': case 'entryDelete': case 'entryVisibility': case 'write':
      owner = entry(id) ?? entry(source) ?? draft ?? app.chains.find((c) => c.id === chain)
      break
    case 'plan': case 'complete': case 'snooze': case 'rule':
      owner = app.plans.find((p) => p.id === id) ?? entry(source)
      break
    case 'objects':
      // Management operates on one partition, even when the search feed mixes both.
      break
    case 'chain': case 'manage':
      owner = app.chains.find((c) => c.id === id) ?? entry(source)
      break
    default:
      return app
  }
  const privateScope = owner ? !!owner.private : true
  const belongs = (item: { private?: boolean }) => !!item.private === privateScope
  return {
    ...app,
    privateScope,
    entries: app.entries.filter(belongs),
    plans: app.plans.filter(belongs),
    chains: app.chains.filter(belongs),
    setDraft: (entry?: Entry) => app.setDraft(entry, privateScope),
  }
}
export const Store = createContext<ReturnType<typeof useStore>>(null!)
export const useApp = () => useContext(Store)
export { useStore }

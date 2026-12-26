import { loadJournal } from './journal'
import { isNative, native } from './native'
import { discardLegacy, storageStatus, stopWrites } from './localStore'
import { createRoot } from 'react-dom/client'
import {
  House,
  ChartNoAxesColumn,
  Plus,
  Layers,
  Bell,
  Search,
  PenLine,
  ScanLine,
  Settings as SettingsIcon,
  LockKeyholeOpen,
} from 'lucide-react'
import { useState, useRef, useEffect, type CSSProperties, type ReactNode } from 'react'
import { isDetail, useNavigationMotion } from './motion'
import { Store, forLayer, tabs, useStore, useApp, type Layer } from './store'
import { Today, TodayTitle, Calendar as Month } from './Today'
import { review } from './reminderTargets'
import { factView } from './factView'
import { Sheet, SheetDepth, Row, Feed } from './ui'
import { today } from './model'
import { Timeline, Threads, ThreadLayers } from './Browse'
import { Plans, PlanLayers } from './Plans'
import { EntryLayers } from './Entries'
import { PhotoDock } from './PhotoDock'
import { Objects } from './Objects'
import { Updates } from './Updates'
import { Settings } from './Settings'
import './style.css'
import './extras.css'
import './motion.css'
import './brand.css'
import './capture.css'
import './private-theme.css'

const icons = [House, ChartNoAxesColumn, Layers, Bell]
function Overlay({ layer: l }: { layer: Layer }) {
  const { pop, push, journal } = useApp()
  switch (l.page) {
    case 'date':
      return <Month />
    case 'notifications': {
      const { memories, periods } = review(factView(journal.get()), l.date!)
      return (
        <Sheet title="今日回顾">
          <div className="stack">
            {periods.map((p) => (
              <Row key={p} onClick={() => push({ page: 'digest', date: p })}>
                {p} 大事记
              </Row>
            ))}
            {memories.length > 0 && (
              <>
                <h3>往年今日</h3>
                <Feed items={memories} />
              </>
            )}
          </div>
        </Sheet>
      )
    }
    case 'objects':
      return <Objects />
    case 'search':
      return (
        <Sheet title="搜索记录">
          <Timeline search />
        </Sheet>
      )
    case 'entryDelete':
    case 'entryVisibility':
    case 'entry':
    case 'write':
    case 'ocr':
      return <EntryLayers layer={l} />
    case 'plan':
    case 'complete':
    case 'snooze':
    case 'rule':
      return <PlanLayers layer={l} />
    case 'chain':
    case 'manage':
    case 'digest':
      return <ThreadLayers layer={l} />
    case 'confirm':
      return (
        <Sheet title={l.title!}>
          <div className="stack">
            <p>{l.text}</p>
            <div className="actions">
              <button className="soft" onClick={pop}>
                取消
              </button>
              <button
                className="primary"
                onClick={() => {
                  pop()
                  l.run?.()
                }}
              >
                {l.ok}
              </button>
            </div>
          </div>
        </Sheet>
      )
    default:
      return <Settings layer={l} />
  }
}
// Keep visited tabs mounted for back navigation, filters and scroll position.
// Never build the entire timeline or all digests just to open Today.
function TabContent({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active)
  useEffect(() => {
    if (active) setVisited(true)
  }, [active])
  return active || visited ? children : null
}

function App({ start }: { start: Awaited<ReturnType<typeof loadJournal>> }) {
  const store = useStore(start)
  const { tab, jump, layers, push, toast, setToast, date, vault, zone, cover, draft } = store
  const [visits, setVisits] = useState(() => tabs.map(() => 0))
  const dark = store.journal.dark
  useEffect(() => {
    const color = getComputedStyle(document.querySelector('.app')!).getPropertyValue('--paper').trim()
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', color)
  }, [dark, vault])
  const { leaving, setLeaving } = store
  const root = useNavigationMotion(tab, layers, vault, leaving, setLeaving)
  const add = useRef<HTMLButtonElement>(null)
  const manual = useRef<HTMLButtonElement>(null)
  const photo = useRef<HTMLButtonElement>(null)
  const [choosing, choose] = useState(false)
  const menuOpen = choosing && !vault && !layers.length
  function dismiss() {
    choose(false)
    add.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!menuOpen) {
      choose(false)
      return
    }
    manual.current?.focus({ preventScroll: true })
    const back = (event: Event) => {
      event.preventDefault()
      dismiss()
    }
    const hide = () => choose(false)
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') back(event)
      if (event.key !== 'Tab') return
      event.preventDefault()
      const options = [manual.current, photo.current, add.current]
      const current = options.findIndex((node) => node === document.activeElement)
      options[(current + (event.shiftKey ? 2 : 1)) % 3]?.focus()
    }
    window.addEventListener('daysji-back', back)
    window.addEventListener('daysji-lock', hide)
    window.addEventListener('keydown', key)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('daysji-back', back)
      window.removeEventListener('daysji-lock', hide)
      window.removeEventListener('keydown', key)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [menuOpen])
  function record(page: 'write' | 'ocr') {
    dismiss()
    const origin = add.current ?? undefined
    if (page === 'ocr') {
      if (!vault) push({ page, origin })
      return
    }
    push({
      origin,
      page: 'write',
      date: tab === '今天' ? date : tab === '时间线' && store.timelineDate ? store.timelineDate : today,
      draft: !!draft?.private === vault ? draft : undefined,
    })
  }
  const nav = tabs.map((name, i) => {
    const Icon = icons[i]
    return (
      <button
        key={name}
        inert={menuOpen}
        aria-current={tab === name ? 'page' : undefined}
        onClick={() => {
          if (tab === name) {
            if (tab === '今天') store.setDate(today)
            if (tab === '时间线') store.setTimelineDate('')
            setVisits((old) => old.map((count, index) => (index === i ? count + 1 : count)))
          }
          jump(name)
        }}
      >
        <Icon />
        {name}
      </button>
    )
  })
  return (
    <Store.Provider value={store}>
      <div ref={root} data-checking-reminder={store.checkingReminder || undefined}
        inert={store.checkingReminder} data-vault={vault || undefined} className={'app' + (store.journal.dark ? ' dark' : '')}>
        <Updates idle={!vault && !menuOpen && !layers.length && !leaving}
          about={layers.at(-1)?.page === 'about' && !layers.at(-1)?.id}>
        <header className="top" inert={!!layers.length || menuOpen}>
          {tab === '今天' ? <TodayTitle /> : <h1>{tab}</h1>}
          <div className="flex icons">
            <button className="icon" aria-label="搜索" onClick={() => push({ page: 'search' })}>
              <Search />
            </button>
            <button
              className={vault ? 'icon vault-lock' : 'icon'}
              aria-label={vault ? '锁定私密区' : '设置'}
              onClick={() => (vault ? zone(false) : push({ page: 'profile' }))}
            >
              {vault ? <><LockKeyholeOpen aria-hidden size={18} /><span>私密态</span></> : <SettingsIcon />}
            </button>
          </div>
        </header>
        {tabs.map((name, i) => (
          <main
            data-tab={name}
            key={name + String(vault) + visits[i] + (store.journal.session?.userId || 'local')}
            hidden={tab !== name}
            inert={tab !== name || !!layers.length || menuOpen}
          >
            <TabContent active={tab === name}>
              {[<Today />, <Timeline />, <Threads />, <Plans />][i]}
            </TabContent>
          </main>
        ))}
        {menuOpen && <div className="capture-shade" aria-hidden onClick={dismiss} />}
        {/* Background controls are inert. Android WebView otherwise keeps a modal tabbar
            as the accessibility root after the photo sheet has taken focus. */}
        <div
          style={{ '--column': [0, 1, 3, 4][tabs.indexOf(tab)] } as CSSProperties}
          className="tabbar"
          aria-label={menuOpen ? '选择录入方式' : '主导航'}
          onClick={(ev) => {
            if (menuOpen && ev.currentTarget === ev.target) dismiss()
          }}
          role={menuOpen ? 'dialog' : 'navigation'}
          inert={!!layers.length}
        >
          {nav.slice(0, 2)}
          <button
            ref={add}
            className="add"
            aria-label={menuOpen ? '收起录入方式' : '记一条'}
            aria-expanded={vault ? undefined : menuOpen}
            aria-controls={vault ? undefined : 'capture-options'}
            onClick={() => (vault ? record('write') : menuOpen ? dismiss() : choose(true))}
          >
            <Plus />
          </button>
          {nav.slice(2)}
          {!vault && (
            <div id="capture-options" className="capture-options" inert={!menuOpen}>
              <button ref={manual} onClick={() => record('write')} aria-label="手动录入">
                <PenLine aria-hidden />
                手动录入{draft && !draft.private && <small>继续草稿</small>}
              </button>
              <button ref={photo} onClick={() => record('ocr')} aria-label="照片识别">
                <ScanLine aria-hidden />
                照片识别
                {store.photoTask.task && <small>{
                  store.photoTask.task.status === 'ready' ? '待校对' :
                  store.photoTask.task.status === 'running' ? '识别中' : '识别失败'
                }</small>}
              </button>
            </div>
          )}
        </div>
        <PhotoDock menuOpen={menuOpen} />
        {(leaving ? [...layers, leaving] : layers).map((l, i) => {
          // Keep the real parent in place behind an expanding page, including nested details.
          const active = l === layers.at(-1)
          const under =
            !vault &&
            i === layers.length - 2 &&
            (isDetail(l) || isDetail(layers[i + 1])) &&
            l.page !== 'ocr' &&
            l.page !== 'vault'
          return (
            <div
              key={i + '-' + l.page}
              hidden={!active && !under && l !== leaving}
              data-page={l.page}
              data-layer={active ? 'active' : l === leaving ? 'leaving' : 'parent'}
              inert={!active}
              aria-hidden={!active || undefined}
            >
              <SheetDepth.Provider value={i}>
                <Store.Provider value={forLayer(store, l)}>
                  <Overlay layer={l} />
                </Store.Provider>
              </SheetDepth.Provider>
            </div>
          )
        })}
        {toast && (
          <div role="status" className="toast">
            {toast.entry && (
              <svg
                aria-hidden
                className="success-mark"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path pathLength="1" d="m4 12 5 5 11-11" />
              </svg>
            )}
            <span>{toast.text}</span>
            {toast.entry && (
              <button
                onClick={() => {
                  setToast(undefined)
                  push({ page: 'entry', id: toast.entry })
                }}
              >
                查看记录
              </button>
            )}
          </div>
        )}
        </Updates>
        <aside className="veil" hidden ref={cover} />
      </div>
      {store.checkingReminder && (
        <div className={'app reminder-check' + (dark ? ' dark' : '')} role="status">
          <span>正在核对提醒…</span>
        </div>
      )}
    </Store.Provider>
  )
}
const root = createRoot(document.getElementById('root')!)
if (isNative) document.documentElement.classList.add('native')
function LegacyNotice({ keep }: { keep: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(false)
  async function clear() {
    setBusy(true)
    try {
      await discardLegacy()
      await boot()
    } catch {
      setFailure(true)
      setBusy(false)
    }
  }
  return (
    <section className="app recovery" aria-labelledby="legacy-title">
      <LockKeyholeOpen size={36} aria-hidden />
      <h2 id="legacy-title">{confirm ? '永久清理旧私密资料？' : '发现旧版私密资料'}</h2>
      <p>{confirm
        ? '旧版加密资料和对应密钥将从本机移除，清理后无法恢复。普通记录与新版私密区不受影响。'
        : '旧版加密资料仍在本机。当前版本无法读取或导入这些资料，也不会同步到云端。卸载应用或清除数据会让它们丢失。'}</p>
      {!confirm && <p>如需查看旧记录，请先保留。下次启动仍可选择清理。</p>}
      {failure && <p role="alert">清理结果未确认，请重新读取。</p>}
      {failure ? <button className="primary full" onClick={boot}>重新读取</button> : <>
        <button className="primary full" disabled={busy} onClick={keep}>保留并继续</button>
        <button className="link danger" disabled={busy} onClick={confirm ? clear : () => setConfirm(true)}>
          {confirm ? '确认永久清理' : '查看清理选项'}
        </button>
      </>}
    </section>
  )
}

function recovery(rolledBack: boolean) {
  stopWrites()
  void native('lock').catch(() => {})
  root.render(
    <section className="app recovery" role="alert">
      <h2>{rolledBack ? '已写回兼容格式' : '保存结果待核对'}</h2>
      <p>{rolledBack ? '普通和私密记录已一起转换。继续在本版本编辑将重新启用增量存储。'
        : '设备没有及时回复。后续写入已暂停，请重新读取并核对最后一次修改。'}</p>
      <button className="primary full" onClick={boot}>重新读取</button>
    </section>,
  )
}
window.addEventListener('daysji-uncertain', () => recovery(false))
window.addEventListener('daysji-rolled-back', () => recovery(true))
async function boot() {
  try {
    const start = await loadJournal()
    const show = () => root.render(<App start={start} />)
    if (storageStatus().obsolete) root.render(<LegacyNotice keep={show} />)
    else show()
  } catch {
    root.render(
      <section className="app stack page">
        <h2>暂时无法打开记录</h2>
        <p>请先解锁设备再重试。原有数据会保留。</p>
        <button className="primary" onClick={boot}>
          重新读取
        </button>
      </section>,
    )
  }
}
void boot()
import './sprint.css'

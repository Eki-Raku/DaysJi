import { loadJournal } from './journal'
import { isNative } from './native'
import { createRoot } from 'react-dom/client'
import { House, ChartNoAxesColumn, Plus, Layers, Bell, Search, UserRound, LockKeyhole } from 'lucide-react'
import { useState, type CSSProperties, type MouseEvent } from 'react'
import { isDetail, useNavigationMotion } from './motion'
import { Store, tabs, useStore, useApp, type Layer } from './store'
import { Today, TodayTitle, Calendar as Month } from './Today'
import { Sheet } from './ui'
import { today } from './model'
import { Timeline, Threads, ThreadLayers } from './Browse'
import { Plans, PlanLayers } from './Plans'
import { EntryLayers } from './Entries'
import { Settings } from './Settings'
import './style.css'
import './extras.css'
import './motion.css'

const icons = [House, ChartNoAxesColumn, Layers, Bell]
function Overlay({ layer: l }: { layer: Layer }) {
  const { pop } = useApp()
  switch (l.page) {
    case 'date':
      return <Month />
    case 'search':
      return (
        <Sheet title="搜索记录">
          <Timeline search />
        </Sheet>
      )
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
function App({ start }: { start: Awaited<ReturnType<typeof loadJournal>> }) {
  const store = useStore(start)
  const { tab, jump, layers, push, toast, setToast, pref, date, vault, zone, cover, draft } = store
  const [visit, setVisit] = useState(0)
  const { leaving, setLeaving } = store
  const root = useNavigationMotion(tab, layers, vault, leaving, setLeaving)
  const record = (event: MouseEvent<HTMLButtonElement>) =>
    push({
      origin: event.currentTarget,
      page: 'write',
      date: tab === '今天' ? date : today,
      draft: !!draft?.private === vault ? draft : undefined,
    })
  const nav = tabs.map((name, i) => {
    const Icon = icons[i]
    return (
      <button
        key={name}
        aria-current={tab === name ? 'page' : undefined}
        onClick={() => {
          if (tab === name) {
            if (tab === '今天') store.setDate(today)
            store.setTimelineDate('')
            setVisit(visit + 1)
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
      <div ref={root} className={'app' + (pref.dark ? ' dark' : '')}>
        <header className="top" inert={!!layers.length}>
          {tab === '今天' ? <TodayTitle /> : <h1>{tab}</h1>}
          <div className="flex icons">
            <button className="icon" aria-label="搜索" onClick={() => push({ page: 'search' })}>
              <Search />
            </button>
            <button
              className="icon"
              aria-label={vault ? '锁定私密区' : '我的'}
              onClick={() => (vault ? zone(false) : push({ page: 'profile' }))}
            >
              {vault ? <LockKeyhole /> : <UserRound />}
            </button>
          </div>
        </header>
        {vault && (
          <button className="vault-line" inert={!!layers.length} onClick={() => zone(false)}>
            {isNative ? '私密区 · 仅本机可见　锁定' : '私密区 · 仅演示，刷新清空　锁定'}
          </button>
        )}
        {tabs.map((name, i) => (
          <main
            data-tab={name}
            key={name + String(vault) + visit}
            hidden={tab !== name}
            inert={tab !== name || !!layers.length}
          >
            {[<Today />, <Timeline />, <Threads />, <Plans />][i]}
          </main>
        ))}
        <nav
          style={{ '--column': [0, 1, 3, 4][tabs.indexOf(tab)] } as CSSProperties}
          className="tabbar"
          aria-label="主导航"
          inert={!!layers.length}
        >
          {nav.slice(0, 2)}
          <button className="add" aria-label="记一条" onClick={record}>
            <Plus />
          </button>
          {nav.slice(2)}
        </nav>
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
              data-layer={active ? 'active' : l === leaving ? 'leaving' : 'parent'}
              inert={!active}
              aria-hidden={!active || undefined}
            >
              <Overlay layer={l} />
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
        <aside className="veil" hidden ref={cover} />
      </div>
    </Store.Provider>
  )
}
const root = createRoot(document.getElementById('root')!)
if (isNative) document.documentElement.classList.add('native')
async function boot() {
  try {
    const start = await loadJournal()
    root.render(<App start={start} />)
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

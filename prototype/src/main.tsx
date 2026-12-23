import { createRoot } from 'react-dom/client'
import { House, ChartNoAxesColumn, Plus, Layers, Bell, Search, UserRound, LockKeyhole } from 'lucide-react'
import { useState } from 'react'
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
function App() {
  const store = useStore()
  const { tab, jump, layers, push, toast, setToast, pref, date, vault, zone, cover, draft } = store
  const [visit, setVisit] = useState(0)
  const record = () =>
    push({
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
      <div className={'app' + (pref.dark ? ' dark' : '')}>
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
            私密区 · 仅演示，刷新清空　锁定
          </button>
        )}
        {tabs.map((name, i) => (
          <main key={name + String(vault) + visit} hidden={tab !== name} inert={!!layers.length}>
            {[<Today />, <Timeline />, <Threads />, <Plans />][i]}
          </main>
        ))}
        <nav className="tabbar" aria-label="主导航" inert={!!layers.length}>
          {nav.slice(0, 2)}
          <button className="add" aria-label="记一条" onClick={record}>
            <Plus />
          </button>
          {nav.slice(2)}
        </nav>
        {layers.map((l, i) => (
          <div hidden={i !== layers.length - 1} key={i + '-' + l.page}>
            <Overlay layer={l} />
          </div>
        ))}
        {toast && (
          <div role="status" className="toast">
            {toast.text}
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
createRoot(document.getElementById('root')!).render(<App />)

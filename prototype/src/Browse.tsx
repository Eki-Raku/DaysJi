import { isNative } from './native'
import { useChangeMotion } from './motion'
import Spot, { kind } from './Spot'
import { useState, type CSSProperties } from 'react'
import './week-motion.css'
import {
  Search,
  SlidersHorizontal,
  X,
  ChevronRight,
  Plus,
  ChevronLeft,
  Layers,
  PencilLine,
  EyeOff,
  Eye,
  Star,
  Check,
  MinusCircle,
  BookOpen,
} from 'lucide-react'
import { useApp, nice, type Layer } from './store'
import { Feed, Sheet, Empty, Row, Segment } from './ui'
import { monthName } from './Today'
import { today, uid, add } from './model'
import type { Entry, Chain } from './types'

const unique = (list: string[]) => Array.from(new Set(list.filter(Boolean)))
const toggle = (values: string[], v: string) =>
  values.includes(v) ? values.filter((i) => i !== v) : [...values, v]
export function Timeline({ search = false }: { search?: boolean }) {
  const { entries, timelineDate, setTimelineDate } = useApp()
  const [q, query] = useState('')
  const [offset, setOffset] = useState(0)
  const day = search ? '' : timelineDate
  const results = useChangeMotion<HTMLDivElement>(day, '.month-list, .empty', 10)
  const [expanded, show] = useState(false)
  const [start, from] = useState('')
  const [end, to] = useState('')
  const [selected, choose] = useState<string[]>([])
  const [important, star] = useState(false)
  const [year, selectYear] = useState('')
  const fields = ['标签', '对象', '动作']
  const get = (e: Entry, i: number) => (i === 0 ? e.tags : i === 1 ? [e.object] : [e.action])
  const filtered = entries.filter(
    (e) =>
      (!day || e.date === day) &&
      (!important || e.important) &&
      (!start || e.date >= start) &&
      (!end || e.date <= end) &&
      e.date.startsWith(year) &&
      [e.text, e.object, e.action, ...e.tags, e.date]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()) &&
      fields.every((_, i) => {
        const group = selected.filter((s) => s.startsWith(i + '-'))
        return !group.length || get(e, i).some((t) => group.includes(i + '-' + t))
      }),
  )
  const active = !!(selected.length || important || start || end || year || q)
  const reset = () => {
    if (!search) setTimelineDate('')
    choose([])
    from('')
    to('')
    star(false)
    selectYear('')
    query('')
  }
  return (
    <div className="stack page" ref={results}>
      <div className="flex">
        <div className="search">
          <Search size={20} />
          <input
            data-focus={search ? '' : undefined}
            type="search"
            placeholder="搜索记录、标签或对象"
            value={q}
            onChange={(e) => {
              query(e.target.value)
              if (!search) setTimelineDate('')
            }}
          />
        </div>
        <button
          className="link"
          aria-expanded={expanded}
          onClick={() => {
            if (!search) setTimelineDate('')
            show(!expanded)
          }}
        >
          <SlidersHorizontal size={18} />
          {expanded ? '收起' : '筛选'}
        </button>
      </div>
      {expanded ? (
        <div className="stack">
          <div className="fields">
            <label>
              开始日期
              <input type="date" value={start} onChange={(e) => from(e.target.value)} />
            </label>
            <label>
              结束日期
              <input type="date" min={start} value={end} onChange={(e) => to(e.target.value)} />
            </label>
          </div>
          <button className="pill" aria-pressed={important} onClick={() => star(!important)}>
            <Star size={14} />
            只看重要
          </button>
          {fields.map((f, i) => (
            <div key={f}>
              <h3>{f}</h3>
              <div className="chips choices">
                {unique(entries.flatMap((e) => get(e, i))).map((t) => (
                  <button
                    className="pill"
                    key={t}
                    aria-pressed={selected.includes(i + '-' + t)}
                    onClick={() => choose(toggle(selected, i + '-' + t))}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="actions">
            <button className="soft" onClick={reset}>
              重置筛选
            </button>
            <button className="primary" onClick={() => show(false)}>
              查看 {filtered.length} 条
            </button>
          </div>
        </div>
      ) : (
        <>
          {!search && !active && <WeekChart offset={offset} setOffset={setOffset} />}
          {!day && (
            <div className="chips years-rail">
              {['', ...unique(entries.map((e) => e.date.slice(0, 4)))].map((y) => (
                <button key={y} className="pill" aria-pressed={year === y} onClick={() => selectYear(y)}>
                  {y || '全部'}
                </button>
              ))}
            </div>
          )}
          {active && (
            <div className="chips">
              {selected.map((t) => (
                <button key={t} className="pill" onClick={() => choose(toggle(selected, t))}>
                  {t.slice(2)}
                  <X size={13} />
                </button>
              ))}
              {important && (
                <button className="pill" onClick={() => star(false)}>
                  重要
                  <X size={13} />
                </button>
              )}
              {start && (
                <button className="pill" onClick={() => from('')}>
                  从 {start}
                  <X size={13} />
                </button>
              )}
              {end && (
                <button className="pill" onClick={() => to('')}>
                  至 {end}
                  <X size={13} />
                </button>
              )}
              <button className="link" onClick={reset}>
                清除筛选
              </button>
            </div>
          )}
          {!filtered.length && (
            <Empty>
              没有匹配的记录
              {active && (
                <button className="link" onClick={reset}>
                  重置筛选
                </button>
              )}
            </Empty>
          )}
          {unique(filtered.map((e) => e.date.slice(0, 7))).map((m) => (
            <section key={m} className="month-list">
              <h2>{m.length === 7 ? monthName(m) : '年份待定'}</h2>
              <Feed items={filtered.filter((e) => e.date.startsWith(m))} />
            </section>
          ))}
        </>
      )}
    </div>
  )
}
const span = (items: Entry[]) => {
  const dates = items
    .map((e) => e.date)
    .filter((d) => d.length === 10)
    .sort()
  return unique([dates[0], dates.at(-1)!]).join(' — ')
}
function coverFor(c: Chain, entries: Entry[]) {
  return !c.hidden && c.ids.includes('sea') && entries.some((e) => e.id === 'sea' && !e.hidden)
}
function chainMotif(c: Chain, cover: boolean) {
  return cover
    ? 'boat'
    : c.id === 'home'
      ? 'house'
      : c.id === 'running'
        ? 'shoe'
        : c.id === 'filter'
          ? 'alarm'
          : 'journal'
}
export function Threads() {
  const { chains, entries, push, update } = useApp()
  const [tab, change] = useState('事件链')
  const [hidden, toggleHidden] = useState(false)
  const panel = useChangeMotion<HTMLDivElement>(tab === '事件链' ? '0' : '1', ':scope > :not(.segment)')
  const visible = chains.filter((c) => !!c.hidden === hidden)
  return (
    <div className="stack page" ref={panel}>
      <Segment items={['事件链', '大事记']} value={tab} onChange={change} />
      {tab === '事件链' ? (
        <>
          <div className="between">
            <button className="link" onClick={() => toggleHidden(!hidden)}>
              {hidden ? <Eye size={17} /> : <EyeOff size={17} />}
              {hidden ? '返回事件链' : '已隐藏'}
            </button>
            <button className="link" onClick={() => push({ page: 'manage' })}>
              <Plus size={17} />
              新建事件链
            </button>
          </div>
          {visible.map((c) => {
            const items = entries.filter((e) => c.ids.includes(e.id))

            const cover = coverFor(c, items)
            return (
              <button
                key={c.id}
                className={'chain-card surface ' + (cover ? 'cover' : '')}
                onClick={(event) => {
                  if (hidden)
                    update((d) => ({
                      ...d,
                      chains: d.chains.map((a) => (a.id === c.id ? { ...a, hidden: false } : a)),
                    }))
                  else push({ page: 'chain', id: c.id, origin: event.currentTarget })
                }}
              >
                <Spot name={chainMotif(c, cover)} />
                <span className="chain-content">
                  <strong>{c.name}</strong>
                  <small>{items.length} 条记录</small>
                  <small>{span(items)}</small>
                </span>
                {hidden ? <span>恢复</span> : <ChevronRight size={19} />}
              </button>
            )
          })}
          {!visible.length && (
            <Empty>{hidden ? '还没有隐藏的事件链' : '选择几条记录，串起一段经历。'}</Empty>
          )}
        </>
      ) : (
        <Digests />
      )}
    </div>
  )
}
function Digests() {
  const { entries, push } = useApp()
  const [by, set] = useState('年度')
  const valid = entries.filter((e) => !e.pending && !e.hidden && e.date.length >= 7 && e.date <= today)
  const periods = unique(valid.map((e) => e.date.slice(0, by === '年度' ? 4 : 7)))
  return (
    <>
      <div className="chips">
        {['年度', '月度'].map((k) => (
          <button className="pill" key={k} aria-pressed={by === k} onClick={() => set(k)}>
            {k}
          </button>
        ))}
      </div>
      {!periods.length && <Empty>暂无可回顾的记录</Empty>}
      {periods.map((p) => (
        <button
          key={p}
          className="surface digest-card"
          onClick={(event) => push({ page: 'digest', date: p, origin: event.currentTarget })}
        >
          <BookOpen size={24} />
          <div>
            <h2>{p.length === 4 ? p + ' 年' : monthName(p)}大事记</h2>
            <small>{valid.filter((e) => e.date.startsWith(p)).length} 条记录</small>
          </div>
          <ChevronRight size={20} />
        </button>
      ))}
    </>
  )
}
function Digest({ period: p }: { period: string }) {
  const { entries, pref, field, push } = useApp()
  const [editing, edit] = useState(false)
  const list = entries.filter(
    (e) => e.date.length >= 7 && !e.hidden && !e.pending && e.date <= today && e.date.startsWith(p),
  )
  const chosen = (e: Entry) =>
    (e.important || list.indexOf(e) === 0) !== pref.omitted.includes(p + '-' + e.id)
  const items = editing ? list : list.filter(chosen)
  return (
    <Sheet
      detail
      title="大事记"
      right={
        <button className="link" onClick={() => edit(!editing)}>
          {editing ? '完成' : '调整'}
        </button>
      }
    >
      <div className="stack">
        <div className="chain-lead digest-lead">
          <div aria-hidden className="hero-color" />
          <BookOpen size={29} />
          <div>
            <h2>{p.length === 4 ? p + ' 年' : monthName(p)}大事记</h2>
            <small>
              {list.filter(chosen).length} 条入选 · 共 {list.length} 条记录
            </small>
          </div>
        </div>
        <div className="detail-body stack">
          <p className="hint">
            {editing
              ? '选择本期要保留的记录。变更仅影响这一期。'
              : pref.ai
                ? isNative
                  ? '本机整理 · 原文摘录'
                  : 'AI 整理 · 原文摘录（演示）'
                : '重要记录与近期片段 · 原文摘录'}
          </p>
          {items.map((e) => (
            <article className="excerpt" key={e.id}>
              <div className="between">
                <strong>{nice(e.date)}</strong>
                {editing ? (
                  <button
                    className="link"
                    onClick={() => field('omitted', toggle(pref.omitted, p + '-' + e.id))}
                  >
                    {chosen(e) ? (
                      <>
                        <MinusCircle size={16} />
                        从本期移除
                      </>
                    ) : (
                      <>
                        <Plus size={16} />
                        补选
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    className="link"
                    onClick={(event) =>
                      push({ page: 'entry', id: e.id, origin: event.currentTarget.closest('article')! })
                    }
                  >
                    原文
                    <ChevronRight size={16} />
                  </button>
                )}
              </div>
              <p>{e.text}</p>
            </article>
          ))}
          {!items.length && <Empty>这段时间暂无入选内容</Empty>}
        </div>
      </div>
    </Sheet>
  )
}
function ChainEditor({ l, c }: { l: Layer; c?: Chain }) {
  const { chains, entries, vault, update, clear, notify, pop } = useApp()
  const [name, rename] = useState(c?.name || '')
  const [ids, pick] = useState(c?.ids || (l.source ? [l.source] : []))
  const [target, merge] = useState('')
  const [split, splitName] = useState('')
  const [mode, setMode] = useState('编辑')
  const selectable = entries.filter((e) => mode !== '拆分' || c?.ids.includes(e.id))
  async function store() {
    const next = { name: name.trim(), id: c?.id || uid(), ids, private: vault }
    const ok = await update((d) => {
      if (c && mode === '合并')
        return {
          ...d,
          chains: d.chains
            .filter((a) => a.id !== c.id)
            .map((a) => (a.id === target ? { ...a, ids: unique([...a.ids, ...c.ids]) } : a)),
        }
      if (c && mode === '拆分')
        return {
          ...d,
          chains: [
            { ...next, name: split.trim(), id: uid() },
            ...d.chains.map((a) =>
              a.id === c.id ? { ...a, ids: a.ids.filter((id) => !ids.includes(id)) } : a,
            ),
          ],
        }
      return { ...d, chains: c ? d.chains.map((a) => (a.id === c.id ? next : a)) : [next, ...d.chains] }
    })
    if (!ok) return
    if (c && mode !== '合并') pop()
    else clear()
    notify(mode === '编辑' ? '已保存事件链' : '已' + mode + '事件链')
  }
  return (
    <Sheet title={c ? '管理事件链' : l.source ? '加入事件链' : '新建事件链'}>
      <div className="stack">
        {l.source &&
          chains
            .filter((a) => !a.ids.includes(l.source!) && !a.hidden)
            .map((a) => (
              <Row
                key={a.id}
                icon={<Layers />}
                onClick={() => {
                  update((d) => ({
                    ...d,
                    chains: d.chains.map((b) => (b.id === a.id ? { ...b, ids: [...b.ids, l.source!] } : b)),
                  }))
                  pop()
                  notify('已加入' + a.name)
                }}
              >
                {a.name}
              </Row>
            ))}
        {c && (
          <Segment
            items={['编辑', '拆分', '合并']}
            value={mode}
            onChange={(s) => {
              setMode(s)
              pick(s === '拆分' ? [] : c.ids)
            }}
          />
        )}
        {mode === '合并' ? (
          <>
            <p>
              将「{c?.name}」的 {c?.ids.length} 条记录合入
            </p>
            <select aria-label="选择另一条链" value={target} onChange={(e) => merge(e.target.value)}>
              <option value="">选择事件链</option>
              {chains
                .filter((a) => a.id !== c?.id)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
            <button className="primary" disabled={!target} onClick={store}>
              确认合并
            </button>
          </>
        ) : (
          <>
            {mode === '编辑' ? (
              <label>
                {l.source ? '也可新建事件链' : '名称'}
                <input
                  placeholder="给这段经历起个名字"
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
            ) : (
              <label>
                新链名称
                <input value={split} onChange={(e) => splitName(e.target.value)} />
              </label>
            )}
            <button
              className="primary"
              disabled={
                !ids.length ||
                (mode === '编辑' ? !name.trim() : !split.trim() || ids.length === c?.ids.length)
              }
              onClick={store}
            >
              {mode === '拆分' ? '拆出' : '保存'} {ids.length} 条记录
            </button>
            <small>
              {mode === '拆分'
                ? '选择要放到新链的节点，原链至少保留一条。'
                : '取消勾选只会移出这条链，原文会保留。'}
            </small>
            <div>
              {selectable.map((e) => (
                <button
                  className="row pick"
                  aria-pressed={ids.includes(e.id)}
                  key={e.id}
                  onClick={() => pick(toggle(ids, e.id))}
                >
                  <i>{ids.includes(e.id) && <Check size={15} />}</i>
                  <span>
                    <small>{e.date}</small>
                    {e.text}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}
export function ThreadLayers({ layer: l }: { layer: Layer }) {
  const { entries, chains, push, update, clear, notify, pref } = useApp()
  const [why, explain] = useState(false)
  const c = chains.find((a) => a.id === l.id)
  if (l.page === 'manage') return <ChainEditor c={c} l={l} />
  if (l.page === 'digest') return <Digest period={l.date!} />
  if (!c) return <Sheet title="事件链">内容已更新</Sheet>
  const items = entries.filter((e) => c.ids.includes(e.id)).reverse()
  const objects = unique(items.map((e) => e.object)).join('、')
  return (
    <Sheet
      detail
      title="事件链"
      right={
        <button className="link" onClick={() => push({ page: 'manage', id: c.id })}>
          管理
        </button>
      }
    >
      <div className="stack">
        <div className={'chain-lead' + (coverFor(c, items) ? ' cover' : '')}>
          <div aria-hidden className="hero-color" />
          <Spot name={chainMotif(c, coverFor(c, items))} />
          <div>
            <h2>{c.name}</h2>
            <small>
              {items.length} 条记录　{span(items)}
            </small>
          </div>
        </div>
        <div className="detail-body stack">
          <div className="between">
            <button className="link" onClick={() => explain(!why)}>
              {why ? '收起依据' : '为什么在一起？'}
            </button>
            <button
              className="soft"
              onClick={() => push({ page: 'write', source: items.at(-1)?.id, chain: c.id })}
            >
              <PencilLine size={17} />
              续记
            </button>
          </div>
          {why && (
            <div className="note">
              {isNative
                ? c.id.startsWith('offline:')
                  ? '本机整理'
                  : '关联依据'
                : pref.ai
                  ? 'AI 整理 · 演示'
                  : '关联依据'}
              <p>
                {objects ? '相关对象有' + objects + '。' : '由手动选择的记录组成。'}
                按发生时间排列，点节点可核对原文。
              </p>
            </div>
          )}
          <div className="chain-path">
            <Feed items={items} />
          </div>
          <Row
            icon={<EyeOff />}
            onClick={() => {
              update((d) => ({
                ...d,
                chains: d.chains.map((a) => (a.id === c.id ? { ...a, hidden: true } : a)),
              }))
              clear()
              notify('已隐藏，可从脉络恢复')
            }}
          >
            隐藏事件链
          </Row>
        </div>
      </div>
    </Sheet>
  )
}

function WeekChart({ offset, setOffset }: { offset: number; setOffset: (days: number) => void }) {
  const { tab, entries, timelineDate: day, setTimelineDate: setDay } = useApp()
  const dates = Array.from({ length: 7 }, (_, i) => add(today, i + offset - 6))
  const counts = dates.map((d) => entries.filter((e) => e.date === d))
  const selectedIndex = dates.indexOf(day)
  const n = day ? counts[selectedIndex]?.length || 0 : counts.flat().length
  const name = counts[selectedIndex]?.[0]
  const spotName: WeekMotif = name ? kind(name) : 'cup'
  const label = day || (!offset ? '最近七天' : '这七天')
  const max = Math.max(1, ...counts.map((c) => c.length))

  // One snapshot per selection couples the direction, number and motif. A new
  // selection replaces the previous transition even during rapid tapping.
  const [intro, setIntro] = useState(true)
  const [frame, remember] = useState({
    offset,
    day,
    n,
    spotName,
    column: selectedIndex,
    amountFrom: n,
    spotFrom: spotName,
    direction: '',
    slide: false,
  })
  if (offset !== frame.offset || day !== frame.day || n !== frame.n || spotName !== frame.spotName) {
    const paging = offset !== frame.offset
    remember({
      offset,
      day,
      n,
      spotName,
      column: selectedIndex < 0 ? frame.column : selectedIndex,
      slide: !paging && !!frame.day && !!day,
      direction: paging ? (offset < frame.offset ? 'prev' : 'next') : '',
      amountFrom: frame.n,
      spotFrom: frame.spotName,
    })
    if (intro) setIntro(false)
  }
  if (tab !== '时间轴' && (frame.amountFrom !== n || frame.spotFrom !== spotName || frame.direction))
    remember({ ...frame, amountFrom: n, spotFrom: spotName, direction: '' })
  const amountChanged = frame.amountFrom !== n
  const spotChanged = frame.spotFrom !== spotName
  const move = (d: number) => {
    setDay('')
    setOffset(offset + d)
  }

  return (
    <section className="rhythm wm-rhythm">
      <div className="between">
        <div>
          <span key={label} className="wm-caption">
            {label}
          </span>
          <h2 aria-live="polite" aria-atomic="true">
            <span
              className="wm-count"
              key={n}
              data-dir={amountChanged ? (n > frame.amountFrom ? 'up' : 'down') : undefined}
            >
              {amountChanged && (
                <span className="wm-count-prev" aria-hidden>
                  {frame.amountFrom}
                </span>
              )}
              <span className="wm-count-curr">{n}</span>
            </span>
            条记录
          </h2>
        </div>
        <div key={spotName} className="wm-spot-stage">
          {spotChanged && (
            <span className="wm-spot-prev">
              <Spot name={frame.spotFrom} />
            </span>
          )}
          <span className="wm-spot-curr" data-swap={spotChanged || undefined}>
            <Spot name={spotName} />
          </span>
        </div>
      </div>
      <div className="wm-bars-viewport">
        <div
          key={offset}
          className="bars wm-bars"
          data-intro={intro || undefined}
          data-week-dir={frame.direction || undefined}
        >
          <span
            aria-hidden
            className="wm-selection"
            data-active={selectedIndex >= 0}
            data-move={frame.slide ? 'slide' : undefined}
            style={{ '--wm-sel': frame.column } as CSSProperties}
          >
            <span className="wm-selection-bg" />
          </span>
          {dates.map((d, i) => (
            <button
              aria-label={d + ' 共 ' + counts[i].length + ' 条'}
              key={d}
              aria-pressed={d === day}
              onClick={() => setDay(day === d ? '' : d)}
            >
              <span
                className="bar"
                style={
                  {
                    '--height': (counts[i].length / max) * 100 + '%',
                    '--wm-i': i,
                  } as CSSProperties
                }
              >
                <i
                  onAnimationEnd={
                    intro && i === dates.length - 1
                      ? (e) => {
                          if (e.animationName === 'wm-bar-grow') setIntro(false)
                        }
                      : undefined
                  }
                />
              </span>
              <small>{'日一二三四五六'[new Date(d + 'T12:00').getDay()]}</small>
              <b>{+d.slice(-2)}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="between controls">
        <button aria-label="前七天" data-nav="prev" onClick={() => move(-7)}>
          <ChevronLeft size={17} />
        </button>
        <div className="wm-controls-center">
          {day ? (
            <button className="link wm-controls-action" onClick={() => setDay('')}>
              查看全部日期
            </button>
          ) : (
            <span key={offset} className="wm-range-label" data-dir={frame.direction || 'fade'}>
              {nice(dates[0]).slice(5)} — {nice(dates[6]).slice(5)}
            </span>
          )}
        </div>
        <button aria-label="后七天" data-nav="next" disabled={offset >= 0} onClick={() => move(7)}>
          <ChevronRight size={17} />
        </button>
      </div>
    </section>
  )
}

type WeekMotif = ReturnType<typeof kind>

import { SectionArt } from './SectionArt'
import { useState, useRef, type CSSProperties, type MouseEvent } from 'react'
import { useChangeMotion } from './motion'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  AlarmClock,
  Check,
  Clock3,
  ArrowUpRight,
  PencilLine,
  Layers,
} from 'lucide-react'
import { useApp, nice } from './store'
import { add, today, diff } from './model'
import { Empty, PrivateMark, Sheet, StripEdges, useDayStrip } from './ui'
import Spot, { isMotif } from './Spot'
import { Brand } from './Brand'
import { RecordRow } from './RecordRow'
import { getTodaySections, snoozeLabel } from './planRules'
import type { Plan } from './types'
import './plan.css'
import './browse.css'

export const monthName = (d: string) => d.slice(0, 4) + '年' + Number(d.slice(5, 7)) + '月'
const days = '一二三四五六日'.split('')
const monday = (d: string) => add(d, -((new Date(d + 'T12:00:00').getDay() + 6) % 7))
function Dates({ month }: { month?: string }) {
  const { date, setDate, pop, entries, plans } = useApp()
  const swipe = useRef({ x: 0, y: 0, atStart: false, atEnd: false })
  const first = monday(month || date)
  const strip = useChangeMotion<HTMLDivElement>(first, ':scope', 25)
  useDayStrip(strip, first + date)
  const n = month ? Math.ceil(diff(add(month, 1, '个月'), first) / 7) * 7 : 7
  return (
    <>
    <div
      key={first}
      ref={strip}
      style={{ '--column': diff(date, first) } as CSSProperties}
      className={'dates ' + (month ? 'month' : 'week')}
      onTouchStart={(e) => {
        const { scrollLeft, scrollWidth, clientWidth } = e.currentTarget
        swipe.current = {
          x: e.touches[0].clientX,
          y: e.touches[0].clientY,
          atStart: scrollLeft <= 1,
          atEnd: scrollLeft + clientWidth >= scrollWidth - 1,
        }
      }}
      onTouchEnd={(e) => {
        const dx = e.changedTouches[0].clientX - swipe.current.x,
          dy = e.changedTouches[0].clientY - swipe.current.y
        // An outward swipe changes week only if it started at the corresponding edge.
        const atEdge = dx > 0 ? swipe.current.atStart : swipe.current.atEnd
        if (!month && atEdge && Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy))
          setDate(add(date, dx > 0 ? -7 : 7))
      }}
    >
      {Array.from({ length: n }, (_, i) => {
        const d = add(first, i)
        const has = entries.some((e) => e.date === d)
        const due = plans.some((p) => p.due === d && !p.done)
        return (
          <button
            key={d}
            className={month && d.slice(0, 7) !== month.slice(0, 7) ? 'outside' : ''}
            aria-label={[nice(d), d === today && '今天', has && '有记录', due && '有到期计划']
              .filter(Boolean)
              .join('，')}
            aria-pressed={d === date}
            onClick={() => {
              setDate(d)
              if (month) pop()
            }}
          >
            {i < 7 && <small>{days[i]}</small>}
            <span>{Number(d.slice(-2))}</span>
            <i className={due ? 'gold' : has ? 'dot' : ''} />
          </button>
        )
      })}
    </div>
    <StripEdges strip={strip} start="周一" end="周日" />
    </>
  )
}
export function Calendar() {
  const { date, setDate, pop } = useApp()
  const [m, month] = useState(date.slice(0, 8) + '01')
  return (
    <Sheet title="选择日期">
      <div className="between">
        <button className="icon" aria-label="上个月" onClick={() => month(add(m, -1, '个月'))}>
          <ChevronLeft />
        </button>
        <label className="cal-title">
          {monthName(m)}
          <input
            aria-label="选择月份"
            type="month"
            value={m.slice(0, 7)}
            onChange={(e) => e.target.value && month(e.target.value + '-01')}
          />
        </label>
        <button className="icon" aria-label="下个月" onClick={() => month(add(m, 1, '个月'))}>
          <ChevronRight />
        </button>
      </div>
      <Dates month={m} />
      <button
        className="primary full"
        onClick={() => {
          setDate(today)
          pop()
        }}
      >
        回到今天
      </button>
    </Sheet>
  )
}
export function TodayTitle() {
  return <Brand home />
}
export const planLabel = (p: Plan) => (p.mode === '一次' ? '单次提醒' : '每 ' + p.n + ' ' + p.unit)
export function PlanCard({ p, compact = false }: { p: Plan; compact?: boolean }) {
  const { push, pref } = useApp()
  const delta = diff(p.due, today)
  const info = (event: MouseEvent<HTMLButtonElement>) =>
    push({ page: 'plan', id: p.id, origin: event.currentTarget.closest('article')! })
  return (
    <article className="surface deadline" data-due={delta < 0 ? 'late' : delta === 0 ? 'today' : 'later'} data-private-item={p.private || undefined}>
      <button className="summary full" onClick={info}>
        <span className="clock">
          <AlarmClock size={29} strokeWidth={1.65} />
        </span>
        <span className="plan-card-copy">
          <strong>{p.title}{p.private && <PrivateMark />}</strong>
          <small className={delta < 0 ? 'danger' : ''}>
            {delta === 0 ? '今天到期' : delta < 0 ? '已逾期 ' + -delta + ' 天' : p.due + ' 到期'} ·{' '}
            {planLabel(p)}
          </small>
        </span>
        <ChevronRight size={18} aria-hidden className="plan-card-chevron" />
      </button>
      {p.snooze && <p className="hint">已延后至 {snoozeLabel(p.snooze, pref.timeZone)}</p>}
      {!compact && (
        <div className="actions">
          <button className="primary" onClick={() => push({ page: 'complete', id: p.id })}>
            <Check />
            确认完成
          </button>
          <button className="soft" onClick={() => push({ page: 'snooze', id: p.id })}>
            <Clock3 size={20} />
            稍后提醒
          </button>
        </div>
      )}
    </article>
  )
}
export function Today() {
  const { date, entries, plans, chains, push, jump, setTimelineDate, setDate, toast } = useApp()
  const home = useChangeMotion<HTMLDivElement>(date, '.date-info > button:first-child, .duo, .today-feed', 15)
  const { records, memories, due, late, recent, isEmpty } = getTodaySections({
    date,
    today,
    entries,
    plans,
  })
  const p = due[0],
    e = memories[0]
  const memoryChain = e && !p ? chains.find((c) => !c.hidden && !c.frozen && c.ids.includes(e.id)) : undefined
  const weekDay = days[(new Date(date + 'T12:00:00').getDay() + 6) % 7]
  const dateTitle = +date.slice(5, 7) + '月' + Number(date.slice(-2)) + '日'
  const showAll = () => {
    setTimelineDate('')
    jump('时间线')
  }
  return (
    <div className="home" ref={home}>
      <section className="day-paper">
        <div className="date-info">
          <button onClick={() => push({ page: 'date' })} aria-label="选择日期">
            <span>
              {date === today ? '今天 · ' : ''}
              {date.slice(0, 4)}年　星期{weekDay}
            </span>
            <strong>
              {dateTitle}
              <ChevronDown size={22} />
            </strong>
          </button>
          {date !== today && (
            <button className="return" onClick={() => setDate(today)}>
              回到今天
            </button>
          )}
        </div>
        {date === today && <SectionArt name="calendar" seed={date} />}
        <Dates />
      </section>
      {!!late.length && (
        <button className="row danger" onClick={() => jump('提醒')}>
          <span>{late.length} 件事已逾期</span>
          <ChevronRight size={16} aria-hidden />
        </button>
      )}
      {(p || e) && (
        <div className="duo">
          {p && (
            <article className="focus-card sky" data-private-item={p.private || undefined}>
              <button
                className="feature"
                onClick={(event) =>
                  push({ page: 'plan', id: p.id, origin: event.currentTarget.parentElement! })
                }
              >
                <span>
                  {date === today ? '今日到期' : '当日到期'}
                  {due.length > 1 ? ' · ' + due.length : ''}
                  <ArrowUpRight />
                </span>
                <strong>{p.private && <PrivateMark />}{p.title}</strong>
                <small>{p.snooze ? '已延后提醒' : planLabel(p)}</small>
                <SectionArt name="bell" />
              </button>
              <div className="focus-actions">
                <button
                  className="mini"
                  aria-label="确认完成"
                  onClick={() => push({ page: 'complete', id: p.id })}
                >
                  <Check size={15} />
                  完成
                </button>
                <button
                  className="mini mini-icon"
                  aria-label="稍后提醒"
                  onClick={() => push({ page: 'snooze', id: p.id })}
                >
                  <Clock3 size={14} />
                  <span className="mini-label">稍后提醒</span>
                </button>
              </div>
            </article>
          )}
          {e && (
            <article className="focus-card peach" data-private-item={e.private || undefined}>
              <button
                className="feature"
                onClick={(event) =>
                  push({ page: 'entry', id: e.id, origin: event.currentTarget.parentElement! })
                }
              >
                <span>
                  往年今日{memories.length > 1 ? ' · ' + memories.length : ''}
                  <ArrowUpRight />
                </span>
                <strong>{e.private && <PrivateMark />}{e.title || e.text}</strong>
                <small>{+date.slice(0, 4) - +e.date.slice(0, 4)} 年前的今天</small>
                {isMotif(e.icon) ? <Spot name={e.icon} /> : <SectionArt name="memory" seed={e.date} />}
              </button>
              <div className="focus-actions">
                <button className="mini" onClick={() => push({ page: 'write', source: e.id })}>
                  <PencilLine size={14} />
                  续记
                </button>
                {memoryChain && (
                  <button
                    className="mini mini-icon"
                    aria-label={'查看事件链：' + memoryChain.name}
                    onClick={(event) =>
                      push({ page: 'chain', id: memoryChain.id, origin: event.currentTarget })
                    }
                  >
                    <Layers size={14} />
                    <span className="mini-label">事件链</span>
                  </button>
                )}
              </div>
            </article>
          )}
        </div>
      )}
      {due.length > 1 && <h3>{date === today ? '今天到期' : '当日到期'}</h3>}
      {due.slice(1).map((a) => (
        <button
          className="row"
          key={a.id}
          data-private-item={a.private || undefined}
          onClick={(event) => push({ page: 'plan', id: a.id, origin: event.currentTarget })}
        >
          <span>{a.private && <PrivateMark />}{a.title}</span>
          <ChevronRight size={16} />
        </button>
      ))}
      {memories.length > 1 && <h3>往年今日</h3>}
      {memories.slice(1).map((a) => (
        <button
          className="row"
          key={a.id}
          data-private-item={a.private || undefined}
          onClick={(event) => push({ page: 'entry', id: a.id, origin: event.currentTarget })}
        >
          <span>
            {a.private && <PrivateMark />}{a.date} · {a.title || a.text}
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
      {(!!records.length || isEmpty) && (
        <section className="today-feed">
          {!!entries.length && (
            <div className="between">
              <h2>{isEmpty ? '最近记录' : date === today ? '今日记录' : '当日记录'}</h2>
              <button className="link all" onClick={showAll}>
                查看全部
              </button>
            </div>
          )}
          {(isEmpty ? recent : records).map((item) => (
            <RecordRow
              entry={item}
              stamp={isEmpty || !item.time ? item.date : item.time}
              data-saved={item.id === toast?.entry || undefined}
              data-entry={item.id}
              key={item.id}
              onClick={(event) => push({ page: 'entry', id: item.id, origin: event.currentTarget })}
            />
          ))}
          {!entries.length && (
            <Empty>
              <button className="link" onClick={() => push({ page: 'write', date })}>
                <PencilLine size={18} />
                写下第一条记录
              </button>
            </Empty>
          )}
        </section>
      )}
    </div>
  )
}

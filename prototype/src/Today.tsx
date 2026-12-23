import { useState, useRef, type CSSProperties, type MouseEvent } from 'react'
import { useChangeMotion } from './motion'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  AlarmClock,
  Check,
  Clock3,
  Ellipsis,
  ArrowUpRight,
  PencilLine,
  BookOpen,
} from 'lucide-react'
import { useApp, nice } from './store'
import { add, today, diff } from './model'
import { Empty, Sheet } from './ui'
import Spot, { kind } from './Spot'
import type { Plan } from './types'

export const monthName = (d: string) => d.slice(0, 4) + '年' + Number(d.slice(5, 7)) + '月'
const days = '一二三四五六日'.split('')
const monday = (d: string) => add(d, -((new Date(d + 'T12:00:00').getDay() + 6) % 7))
function Dates({ month }: { month?: string }) {
  const { date, setDate, pop, entries, plans } = useApp()
  const swipe = useRef([0, 0])
  const first = monday(month || date)
  const strip = useChangeMotion<HTMLDivElement>(first, ':scope', 25)
  const n = month ? Math.ceil(diff(add(month, 1, '个月'), first) / 7) * 7 : 7
  return (
    <div
      ref={strip}
      style={{ '--column': diff(date, first) } as CSSProperties}
      className={'dates ' + (month ? 'month' : 'week')}
      onTouchStart={(e) => {
        swipe.current = [e.touches[0].clientX, e.touches[0].clientY]
      }}
      onTouchEnd={(e) => {
        const dx = e.changedTouches[0].clientX - swipe.current[0],
          dy = e.changedTouches[0].clientY - swipe.current[1]
        if (!month && Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(dy))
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
            aria-label={nice(d)}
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
  return (
    <div className="wordmark">
      <span>
        <BookOpen size={22} />
      </span>
      <h1>大世记</h1>
    </div>
  )
}
export const planLabel = (p: Plan) => (p.mode === '一次' ? '单次提醒' : '每 ' + p.n + ' ' + p.unit)
export function PlanCard({ p, compact = false }: { p: Plan; compact?: boolean }) {
  const { push } = useApp()
  const delta = diff(p.due, today)
  const info = (event: MouseEvent<HTMLButtonElement>) =>
    push({ page: 'plan', id: p.id, origin: event.currentTarget.closest('article')! })
  return (
    <article className="surface deadline">
      <div className="flex">
        <button className="summary" onClick={info}>
          <span className="clock">
            <AlarmClock size={29} strokeWidth={1.65} />
          </span>
          <span>
            <strong>{p.title}</strong>
            <small className={delta < 0 ? 'danger' : ''}>
              {delta === 0 ? '今天到期' : delta < 0 ? '已逾期 ' + -delta + ' 天' : p.due + ' 到期'} ·{' '}
              {planLabel(p)}
            </small>
          </span>
        </button>
        <button className="icon more" aria-label="计划详情" onClick={info}>
          <Ellipsis />
        </button>
      </div>
      {p.snooze && <p className="hint">已延后提醒 · {p.snooze}</p>}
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
  const { date, entries, plans, push, jump, setTimelineDate, setDate, toast } = useApp()
  const home = useChangeMotion<HTMLDivElement>(
    date,
    '.date-info > button:first-child, .duo, .today-feed',
    15,
  )
  const records = entries.filter((e) => e.date === date)
  const memories = entries.filter(
    (e) => !e.hidden && !e.pending && e.date < date && e.date.slice(4) === date.slice(4),
  )
  const due = plans.filter((p) => !p.done && p.due === date)
  const late = date === today ? plans.filter((p) => !p.done && p.due < today) : []
  const empty = !records.length && !memories.length && !due.length && !late.length
  const p = due[0],
    e = memories[0]
  const weekDay = days[(new Date(date + 'T12:00:00').getDay() + 6) % 7]
  const dateTitle = +date.slice(5, 7) + '月' + Number(date.slice(-2)) + '日'
  const showAll = () => {
    setTimelineDate('')
    jump('时间轴')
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
        <Spot name="journal" />
        <Dates />
      </section>
      {!!late.length && (
        <button className="row danger" onClick={() => jump('到期')}>
          {late.length} 件事已逾期
          <ChevronRight size={16} />
        </button>
      )}
      {(p || e) && (
        <div className="duo">
          {p && (
            <article className="focus-card sky">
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
                <strong>{p.title}</strong>
                <small>{p.snooze ? '已延后提醒' : planLabel(p)}</small>
                <Spot name="alarm" />
              </button>
              <button
                className="mini"
                aria-label="确认完成"
                onClick={() => push({ page: 'complete', id: p.id })}
              >
                <Check size={15} />
                完成
              </button>
            </article>
          )}
          {e && (
            <article className="focus-card peach">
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
                <strong>{e.title || e.text}</strong>
                <small>{+date.slice(0, 4) - +e.date.slice(0, 4)} 年前的今天</small>
                <Spot name="camera" />
              </button>
              <button className="mini" onClick={() => push({ page: 'write', source: e.id })}>
                <PencilLine size={14} />
                续记
              </button>
            </article>
          )}
        </div>
      )}
      {due.slice(1).map((a) => (
        <button
          className="row"
          key={a.id}
          onClick={(event) => push({ page: 'plan', id: a.id, origin: event.currentTarget })}
        >
          <span>{a.title}</span>
          <ChevronRight size={16} />
        </button>
      ))}
      {memories.slice(1).map((a) => (
        <button
          className="row"
          key={a.id}
          onClick={(event) => push({ page: 'entry', id: a.id, origin: event.currentTarget })}
        >
          <span>
            {a.date} · {a.text}
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
      {(!!records.length || empty) && (
        <section className="today-feed">
          <div className="between">
            <h2>{empty ? '最近记录' : date === today ? '今日记录' : '当日记录'}</h2>
            {!!entries.length && (
              <button className="link all" onClick={showAll}>
                查看全部
              </button>
            )}
          </div>
          {(empty ? entries.slice(0, 1) : records).map((item) => (
            <button
              className="rec"
              data-saved={item.id === toast?.entry || undefined}
              data-entry={item.id}
              key={item.id}
              onClick={(event) => push({ page: 'entry', id: item.id, origin: event.currentTarget })}
            >
              <Spot name={kind(item)} />
              <span className="rec-text">
                <strong>{item.title || item.text.replace(/。$/, '')}</strong>
                <small>{item.tags.join(' · ') || item.object || '日常'}</small>
              </span>
              <span className="stamp">{empty ? item.date : item.time}</span>
            </button>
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

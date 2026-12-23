import { isNative } from './native'
import { useChangeMotion } from './motion'
import Spot from './Spot'
import { useState } from 'react'
import { CalendarClock, Check, Clock3, Plus, SkipForward, Trash2, BookOpen } from 'lucide-react'
import { Sheet, Row, Empty, Segment, Feed } from './ui'
import { useApp, nice, createEntry, type Layer } from './store'
import { today, diff, add, nextDue, uid } from './model'
import { planLabel, PlanCard } from './Today'
import { suggestion } from './Entries'
import type { Plan, Unit } from './types'

export function Plans() {
  const { plans, push } = useApp()
  const [group, setGroup] = useState('全部')
  const categories = ['逾期', '今天', '以后', '已完成']
  const list = useChangeMotion<HTMLDivElement>(
    String(categories.indexOf(group) + 1),
    ':scope > section, :scope > .empty',
    11,
  )
  const groups = categories
    .map((name, i) => ({
      name,
      items: plans.filter((p) => i === (p.done ? 3 : p.due < today ? 0 : p.due === today ? 1 : 2)),
    }))
    .filter((g) => g.items.length && (group === g.name || group === '全部'))
  return (
    <div ref={list} className="stack page">
      <div className="between">
        <h2>到期清单</h2>
        <button className="link" onClick={() => push({ page: 'rule' })}>
          <Plus size={17} />
          新建计划
        </button>
      </div>
      <div className="chips">
        {['全部', ...categories].map((g) => (
          <button key={g} className="pill" aria-pressed={group === g} onClick={() => setGroup(g)}>
            {g}
          </button>
        ))}
      </div>
      {groups.length ? (
        groups.map((g) => (
          <section className="stack" key={g.name}>
            <h3>
              {g.name} <small>{g.items.length}</small>
            </h3>
            {g.items.map((p) =>
              p.done ? (
                <Row
                  key={p.id}
                  onClick={(event) => push({ page: 'plan', id: p.id, origin: event.currentTarget })}
                  icon={<Check />}
                >
                  {p.title}
                </Row>
              ) : (
                <PlanCard p={p} key={p.id} compact={p.due > today} />
              ),
            )}
          </section>
        ))
      ) : (
        <Empty>暂无{group === '全部' ? '' : group}计划</Empty>
      )}
    </div>
  )
}
function Rule({ plan: p, l }: { plan?: Plan; l: Layer }) {
  const { entries, pref, savePlan, vault, clear, notify, schedule, enabled } = useApp()
  const src = entries.find((e) => e.id === l.source)
  const idea = src && pref.ai ? suggestion(src) : undefined
  const [title, name] = useState(p?.title || src?.text.split(/[，。；\n]/)[0] || '')
  const [mode, modeSet] = useState<Plan['mode']>(p?.mode || (idea ? '滚动' : '一次'))
  const [unit, unitSet] = useState<Unit>(p?.unit || idea?.unit || '天')
  const [n, number] = useState(p?.n || idea?.n || 90)
  const [anchor, setAnchor] = useState(p?.anchor || (src?.date.length === 10 ? src.date : today))
  const [override, change] = useState(p?.due || idea?.due || '')
  const [advance, ahead] = useState(p?.advance ?? 0)
  const [clock, time] = useState(p?.clock || pref.delivery)
  const [object, setObject] = useState(p?.object || src?.object || '')
  const [action, setAction] = useState(p?.action || src?.action || '')
  const recur = mode !== '一次'
  const ok = !!anchor && (!recur || (Number.isInteger(n) && n >= 1 && n <= 999))
  const due = override || (ok && recur ? add(anchor, n, unit) : '')
  async function submit() {
    if (!ok || !due || !title.trim()) return
    const saved = await savePlan({
      ...p,
      id: p?.id || uid(),
      title: title.trim(),
      object,
      action,
      mode,
      n: n || 1,
      unit,
      anchor: recur ? anchor : due,
      due,
      advance,
      clock,
      source: p?.source || src?.id,
      private: vault,
      snooze: undefined,
    })
    if (!saved) return
    clear()
    if (isNative && !vault && pref.due && !enabled) void schedule(true)
    notify(p ? '已更新计划' : '已加入到期清单')
  }
  return (
    <Sheet title={p ? '修改计划' : '新建计划'}>
      <div className="stack">
        <label>
          计划名称
          <input value={title} onChange={(e) => name(e.target.value)} placeholder="例如 更换滤芯" />
        </label>
        <Segment
          items={['一次', '固定', '滚动']}
          value={mode}
          onChange={(m) => {
            modeSet(m as Plan['mode'])
            change('')
          }}
        />
        {recur && (
          <>
            <p className="hint">
              {mode === '固定'
                ? '按原定日期重复，短月自动取月末。'
                : '从每次实际完成日开始，重新计算下次日期。'}
            </p>
            <label>
              {mode === '固定' ? '原始起算日' : '上次完成日'}
              <input
                type="date"
                value={anchor}
                onChange={(e) => {
                  setAnchor(e.target.value)
                  change('')
                }}
              />
            </label>
            <div className="fields">
              <label>
                每隔
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={n || ''}
                  onChange={(e) => {
                    number(+e.target.value)
                    change('')
                  }}
                />
              </label>
              <label>
                单位
                <select
                  value={unit}
                  onChange={(e) => {
                    unitSet(e.target.value as Unit)
                    change('')
                  }}
                >
                  {['天', '周', '个月', '年'].map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
            </div>
          </>
        )}
        <label>
          {recur ? '下次到期日（可单独改期）' : '到期日'}
          <input aria-label="到期日" type="date" value={due} onChange={(e) => change(e.target.value)} />
        </label>
        <div className="fields">
          <label>
            提前天数
            <input
              type="number"
              min={0}
              max={365}
              value={advance}
              onChange={(e) => ahead(+e.target.value)}
            />
          </label>
          <label>
            提醒时间
            <input type="time" value={clock} onChange={(e) => time(e.target.value)} />
          </label>
        </div>
        <div className="fields">
          <label>
            对象
            <input placeholder="选填" value={object} onChange={(e) => setObject(e.target.value)} />
          </label>
          <label>
            动作
            <input placeholder="选填" value={action} onChange={(e) => setAction(e.target.value)} />
          </label>
        </div>
        {due && advance >= 0 && advance <= 365 && (
          <p className="hint">
            {isNative && vault ? (
              '私密计划只在解锁后查看，不发送系统通知。'
            ) : isNative && !pref.due ? (
              '到期通知已关闭，仍可在清单查看。'
            ) : (
              <>
                本地时间 {add(due, -advance)} {clock} 提醒{!isNative && ' · 仅演示'}
              </>
            )}
          </p>
        )}
        <button
          className="primary full"
          disabled={
            !ok ||
            !due ||
            !title.trim() ||
            !clock ||
            !Number.isInteger(advance) ||
            advance < 0 ||
            advance > 365
          }
          onClick={submit}
        >
          {p ? '保存更改' : '启用计划'}
        </button>
      </div>
    </Sheet>
  )
}
function Complete({ plan: p }: { plan: Plan }) {
  const { entries, clear, notify, update } = useApp()
  const [actual, set] = useState(today)
  const [record, select] = useState('')
  const candidates = entries.filter((e) => e.date === actual && !p.completed?.includes(e.id))
  const next = actual ? nextDue(p, actual) : ''
  const finish = async () => {
    const e = candidates.find((e) => e.id === record) || {
      ...createEntry(actual, p.private),
      text: '完成了「' + p.title + '」。',
      tags: ['完成'],
      object: p.object,
      action: p.action,
    }
    if (!actual || actual > today) return
    if (p.mode === '滚动' && entries.some((item) => p.completed?.includes(item.id) && item.date > actual)) {
      notify('完成日早于上一次完成，请补记为历史记录')
      return
    }
    const plan = {
      ...p,
      due: next,
      done: p.mode === '一次',
      snooze: undefined,
      completed: [...(p.completed || []), e.id],
    }
    const saved = await update((d) => {
      if (!d.plans.some((a) => a.id === p.id && !a.done && a.due === p.due)) return d
      return {
        ...d,
        entries: record ? d.entries : [e, ...d.entries],
        plans: d.plans.map((a) => (a.id === p.id ? plan : a)),
        chains: d.chains.map((c) =>
          p.source && c.ids.includes(p.source) && !c.ids.includes(e.id)
            ? { ...c, ids: [...c.ids, e.id] }
            : c,
        ),
      }
    })
    if (!saved) return
    clear()
    notify(plan.done ? '已完成计划' : '已完成，下次 ' + next, e.id)
  }
  return (
    <Sheet title="确认完成">
      <div className="stack">
        <h2>{p.title}</h2>
        <label>
          实际完成日期
          <input
            type="date"
            max={today}
            value={actual}
            onChange={(e) => {
              set(e.target.value)
              select('')
            }}
          />
        </label>
        <label>
          完成记录
          <select value={record} onChange={(e) => select(e.target.value)}>
            <option value="">新建一条完成记录</option>
            {candidates.map((e) => (
              <option value={e.id} key={e.id}>
                {e.text.slice(0, 24)}
              </option>
            ))}
          </select>
        </label>
        <div className="note">
          {p.mode === '一次' ? '完成后本计划结束' : planLabel(p) + ' · 下次到期 ' + (next || '请选择日期')}
        </div>
        <button className="primary full" disabled={!actual || actual > today} onClick={finish}>
          <Check size={19} />
          确认完成
        </button>
      </div>
    </Sheet>
  )
}
function PlanDetail({ p, fromList }: { p: Plan; fromList: boolean }) {
  const { entries, push, update, clear, notify, savePlan, ask } = useApp()
  const done = entries.filter((e) => p.completed?.includes(e.id))
  const source = entries.find((e) => e.id === p.source)
  return (
    <Sheet detail title="计划详情">
      <div className="stack">
        <div className={fromList ? 'receipt panorama list-plan' : 'receipt panorama'}>
          <div aria-hidden className="hero-color alarm" />
          <small className="hero-label">
            {p.done ? '已完成' : p.due === today ? '今日到期' : '到期计划'}
          </small>
          <Spot name="alarm" />
          <h2>{p.title}</h2>
          <span className="hero-tags">{planLabel(p)}</span>
        </div>
        <div className="detail-body stack">
          <p>
            {p.done ? '已完成' : nice(p.due) + ' 到期'} · {p.mode === '一次' ? '单次提醒' : p.mode + '周期'}
          </p>
          <div className="note">
            {p.mode === '滚动'
              ? '从实际完成日开始计算下一次到期日'
              : p.mode === '固定'
                ? '按原定日期计算下一次到期日'
                : '完成后本计划结束'}
            {done.length >= 2 ? ' · 上次间隔 ' + diff(done[0].date, done[1].date) + ' 天' : ''}
            {p.snooze && <p>已延至 {p.snooze} 提醒</p>}
          </div>
          {!p.done && (
            <>
              <div className="actions">
                <button className="primary" onClick={() => push({ page: 'complete', id: p.id })}>
                  确认完成
                </button>
                <button className="soft" onClick={() => push({ page: 'snooze', id: p.id })}>
                  稍后提醒
                </button>
              </div>
              <div>
                <Row icon={<CalendarClock />} onClick={() => push({ page: 'rule', id: p.id })}>
                  改期与周期设置
                </Row>
                {p.mode === '固定' && (
                  <Row
                    icon={<SkipForward />}
                    onClick={() =>
                      ask(
                        '跳过本期？',
                        '不新增完成记录，下次到期 ' + nextDue(p, today),
                        '跳过本期',
                        async () => {
                          if (!(await savePlan({ ...p, due: nextDue(p, today), snooze: undefined }))) return
                          clear()
                          notify('已跳过本期')
                        },
                      )
                    }
                  >
                    跳过本期
                  </Row>
                )}
                <Row
                  danger
                  icon={<Trash2 />}
                  onClick={() =>
                    ask('取消计划？', '原文和已完成的记录将保留。', '取消计划', () => {
                      update((d) => ({ ...d, plans: d.plans.filter((a) => a.id !== p.id) }))
                      clear()
                      notify('已取消计划')
                    })
                  }
                >
                  取消计划
                </Row>
              </div>
            </>
          )}
          {source && (
            <Row
              icon={<BookOpen />}
              detail={source.date}
              onClick={(event) => push({ page: 'entry', id: p.source, origin: event.currentTarget })}
            >
              依据原文
            </Row>
          )}
          {done.length > 0 && (
            <>
              <h3>完成历史</h3>
              <Feed items={done} />
            </>
          )}
        </div>
      </div>
    </Sheet>
  )
}
export function PlanLayers({ layer: l }: { layer: Layer }) {
  const { plans, clear, savePlan, notify } = useApp()
  const p = plans.find((p) => p.id === l.id)
  if (l.page === 'rule') return <Rule plan={p} l={l} />
  if (!p) return <Sheet title="计划">该计划已更新</Sheet>
  if (l.page === 'complete') return <Complete plan={p} />
  if (l.page === 'snooze')
    return (
      <Sheet title="稍后提醒">
        <p className="hint">只修改本次提醒时间，到期日保持不变。{!isNative && '原型不会发送通知。'}</p>
        {['1 小时后', '明天 09:00', '一周后 09:00'].map((v, i) => (
          <Row
            key={v}
            icon={<Clock3 />}
            onClick={async () => {
              const t = new Date(Date.now() + 3600000)
              const when = i
                ? add(today, i === 1 ? 1 : 7) + ' 09:00'
                : [t.getFullYear(), t.getMonth() + 1, t.getDate()]
                    .map((n) => String(n).padStart(2, '0'))
                    .join('-') +
                  ' ' +
                  t.toTimeString().slice(0, 5)
              if (!(await savePlan({ ...p, snooze: when }))) return
              clear()
              notify('已延后至 ' + when)
            }}
          >
            {v}
          </Row>
        ))}
      </Sheet>
    )
  return <PlanDetail p={p} fromList={!!l.origin?.matches('.deadline')} />
}

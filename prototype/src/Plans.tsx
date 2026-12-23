import { isNative } from './native'
import { useChangeMotion } from './motion'
import Spot from './Spot'
import { useRef, useState } from 'react'
import { CalendarClock, Check, Clock3, Plus, RotateCcw, SkipForward, Trash2, BookOpen } from 'lucide-react'
import { Sheet, Row, Empty, Segment, Feed } from './ui'
import { useApp, nice, type Layer } from './store'
import { today, add, nextDue, uid } from './model'
import { planLabel, PlanCard } from './Today'
import { suggestion } from './Entries'
import {
  buildCompletionEntry,
  buildSavedPlan,
  completionRecordId,
  getCompletionCandidates,
  getPlanInterval,
  isBeforeLatestCompletion,
  isReminderPast,
  previewCompletionInterval,
  previewNextDue,
  validatePlanForm,
  type RescheduleScope,
} from './planRules'
import type { Plan, Unit } from './types'
import './plan.css'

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
        <h2>提醒清单</h2>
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
  const src = entries.find((e) => e.id === (p?.source || l.source))
  const idea = !p && src && pref.ai ? suggestion(src) : undefined
  const [title, name] = useState(p?.title || src?.text.split(/[，。；\n]/)[0] || '')
  const [mode, modeSet] = useState<Plan['mode']>(p?.mode || (idea ? '滚动' : '一次'))
  const [scope, setScope] = useState<RescheduleScope>(p?.mode === '固定' ? 'current' : 'rule')
  const [unit, unitSet] = useState<Unit>(p?.unit || idea?.unit || '天')
  const [nText, setNText] = useState(String(p?.n || idea?.n || 90))
  const [anchor, setAnchor] = useState(p?.anchor || (src?.date.length === 10 ? src.date : today))
  const [override, change] = useState(p?.due || idea?.due || '')
  const [advanceText, setAdvanceText] = useState(String(p?.advance ?? 0))
  const [clock, time] = useState(p?.clock || pref.delivery)
  const [object, setObject] = useState(p?.object || src?.object || '')
  const [action, setAction] = useState(p?.action || src?.action || '')
  const [touched, setTouched] = useState(false)

  const keepFixedRule = !!p && p.mode === '固定' && mode === '固定' && scope === 'current'
  const recur = mode !== '一次'
  const effectiveAnchor = keepFixedRule ? p!.anchor : anchor
  const effectiveUnit = keepFixedRule ? p!.unit : unit
  const effectiveNText = keepFixedRule ? String(p!.n) : nText
  const parsedN = /^\d+$/.test(effectiveNText.trim()) ? Number(effectiveNText.trim()) : NaN
  const autoDue =
    !keepFixedRule && recur && effectiveAnchor && Number.isInteger(parsedN) && parsedN >= 1 && parsedN <= 999
      ? add(effectiveAnchor, parsedN, effectiveUnit)
      : ''
  const due = override || autoDue
  const check = validatePlanForm({
    title,
    mode,
    anchor: effectiveAnchor,
    nText: effectiveNText,
    unit: effectiveUnit,
    due,
    advanceText,
    clock,
    keepAnchor: keepFixedRule,
  })
  const timeZone = pref.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone
  const previewPlan: Plan = {
    ...(p || { id: '', title: '', object: '', action: '' }),
    mode,
    n: check.n,
    unit: effectiveUnit,
    anchor: recur ? effectiveAnchor : due,
    due,
  }
  const followingDue = recur && check.ok ? previewNextDue(previewPlan) : ''
  const reminderDay = due && !check.errors.due && !check.errors.advance ? add(due, -check.advance) : ''
  const reminderPast = !!reminderDay && !check.errors.clock && isReminderPast(due, check.advance, clock)

  async function submit() {
    setTouched(true)
    if (!check.ok) return
    const saved = await savePlan(
      buildSavedPlan({
        existing: p,
        scope,
        title,
        object,
        action,
        mode,
        n: check.n,
        unit: effectiveUnit,
        anchor: effectiveAnchor,
        due,
        advance: check.advance,
        clock,
        source: src?.id,
        isPrivate: vault,
        newId: uid(),
      }),
    )
    if (!saved) return
    clear()
    if (isNative && !vault && pref.due && !enabled) void schedule(true)
    notify(p ? (keepFixedRule ? '已改期本期' : '已更新计划') : '已加入提醒清单')
  }
  return (
    <Sheet title={p ? '修改计划' : '新建计划'}>
      <div className="stack">
        {src && (
          <div className="note plan-source">
            <small>依据原文 · {src.date}</small>
            <span>{src.title || src.text.slice(0, 42)}</span>
          </div>
        )}
        <label>
          计划名称
          <input value={title} onChange={(e) => name(e.target.value)} placeholder="例如 更换滤芯" />
          {touched && check.errors.title && (
            <small className="plan-field-error" role="alert">
              {check.errors.title}
            </small>
          )}
        </label>
        <Segment
          items={['一次', '固定', '滚动']}
          value={mode}
          onChange={(m) => {
            const nextMode = m as Plan['mode']
            modeSet(nextMode)
            if (p?.mode === '固定' && nextMode === '固定') {
              change(p.due)
              setScope('current')
            } else {
              change('')
              setScope('rule')
            }
          }}
        />
        {p?.mode === '固定' && mode === '固定' && (
          <Segment
            items={['仅改本期', '调整后续规则']}
            value={scope === 'current' ? '仅改本期' : '调整后续规则'}
            onChange={(value) => {
              const nextScope: RescheduleScope = value === '仅改本期' ? 'current' : 'rule'
              setScope(nextScope)
              if (nextScope === 'current') {
                setAnchor(p.anchor)
                setNText(String(p.n))
                unitSet(p.unit)
                change(p.due)
              }
            }}
          />
        )}
        {recur && (
          <>
            {keepFixedRule ? (
              <div className="note plan-rule-box">
                <strong>原定起算日：{p!.anchor}</strong>
                <span>
                  每 {p!.n} {p!.unit} · 仅调整本期日期，不影响后续期次
                </span>
              </div>
            ) : (
              <>
                <p className="hint">
                  {mode === '固定'
                    ? '按原定日期重复。遇到没有这一天的月份，到期日改为当月最后一天。'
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
                  {(touched || anchor) && check.errors.anchor && (
                    <small className="plan-field-error" role="alert">
                      {check.errors.anchor}
                    </small>
                  )}
                </label>
                <div className="fields">
                  <label>
                    每隔
                    <input
                      type="number"
                      min={1}
                      max={999}
                      value={nText}
                      onChange={(e) => {
                        setNText(e.target.value)
                        change('')
                      }}
                    />
                    {(touched || nText !== '') && check.errors.n && (
                      <small className="plan-field-error" role="alert">
                        {check.errors.n}
                      </small>
                    )}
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
          </>
        )}
        <label>
          {keepFixedRule ? '本期到期日（不影响后续）' : recur ? '下次到期日（可单独改期）' : '到期日'}
          <input aria-label="到期日" type="date" value={due} onChange={(e) => change(e.target.value)} />
          {(touched || due) && check.errors.due && (
            <small className="plan-field-error" role="alert">
              {check.errors.due}
            </small>
          )}
        </label>
        {recur && !check.errors.due && followingDue && (
          <div className="note plan-rule-box">
            <strong>{keepFixedRule ? '改期预览' : '周期预览'}</strong>
            <span>
              本期到期 {due} · 完成后下期 {followingDue}
              {keepFixedRule ? `（后续仍按 ${p!.anchor} 起算）` : ''}
            </span>
          </div>
        )}
        <div className="fields">
          <label>
            提前天数
            <input
              type="number"
              min={0}
              max={365}
              value={advanceText}
              onChange={(e) => setAdvanceText(e.target.value)}
            />
            {(touched || advanceText !== '') && check.errors.advance && (
              <small className="plan-field-error" role="alert">
                {check.errors.advance}
              </small>
            )}
          </label>
          <label>
            提醒时间
            <input type="time" aria-label="提醒时间" value={clock} onChange={(e) => time(e.target.value)} />
            {(touched || clock) && check.errors.clock && (
              <small className="plan-field-error" role="alert">
                {check.errors.clock}
              </small>
            )}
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
        {reminderDay && !check.errors.clock && (
          <p className="hint">
            {isNative && vault ? (
              '私密计划只在解锁后查看，不发送系统通知。'
            ) : isNative && !pref.due ? (
              '到期通知已关闭，仍可在清单查看。'
            ) : reminderPast ? (
              <>
                该提醒时刻已过（{reminderDay} {clock}
                {pref.timeZone ? `，${timeZone}` : ''}），保存后不会补发通知。
              </>
            ) : (
              <>
                {pref.timeZone ? `${timeZone} · ` : ''}
                {reminderDay} {clock} 提醒{!isNative && ' · 演示'}
              </>
            )}
          </p>
        )}
        <button className="primary full" disabled={!check.ok} onClick={submit}>
          {p ? (keepFixedRule ? '保存本期改期' : '保存更改') : '启用计划'}
        </button>
      </div>
    </Sheet>
  )
}
function Complete({ plan: p }: { plan: Plan }) {
  const { entries, clear, notify, update } = useApp()
  const [actual, set] = useState(today)
  const [record, select] = useState('')
  const [saving, setSaving] = useState(false)
  const lockRef = useRef(false)
  const candidates = getCompletionCandidates(p, entries, actual)
  const beforeLatest = isBeforeLatestCompletion(p, entries, actual)
  const next = actual ? nextDue(p, actual) : ''
  const intervalPreview = !beforeLatest ? previewCompletionInterval(p, entries, actual) : ''
  const finish = async () => {
    if (lockRef.current || !actual || actual > today) return
    if (beforeLatest) {
      notify('完成日早于上一次完成，请补记为历史记录')
      return
    }
    lockRef.current = true
    setSaving(true)
    try {
      const selected = candidates.find((item) => item.id === record)
      const e = selected || buildCompletionEntry(p, actual, await completionRecordId(p.id, p.due))
      const plan = {
        ...p,
        due: next,
        done: p.mode === '一次',
        snooze: undefined,
        completed: Array.from(new Set([...(p.completed || []), e.id])),
      }
      const saved = await update((d) => {
        if (!d.plans.some((a) => a.id === p.id && !a.done && a.due === p.due)) return d
        const hasEntry = d.entries.some((item) => item.id === e.id)
        return {
          ...d,
          entries: selected || hasEntry ? d.entries : [e, ...d.entries],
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
    } finally {
      lockRef.current = false
      setSaving(false)
    }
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
          {beforeLatest && (
            <small className="plan-field-error" role="alert">
              完成日早于上一次完成，请补记为历史记录
            </small>
          )}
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
          {p.mode === '一次' ? (
            '完成后本计划结束'
          ) : (
            <>
              {intervalPreview || planLabel(p)} · 下次到期 {next || '请选择日期'}
            </>
          )}
        </div>
        <button
          className="primary full"
          disabled={saving || !actual || actual > today || beforeLatest}
          onClick={finish}
        >
          <Check size={19} />
          确认完成
        </button>
      </div>
    </Sheet>
  )
}
function PlanDetail({ p, fromList }: { p: Plan; fromList: boolean }) {
  const { entries, push, update, clear, notify, savePlan, ask } = useApp()
  const done = entries
    .filter((e) => p.completed?.includes(e.id))
    .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
  const source = entries.find((e) => e.id === p.source)
  const interval = getPlanInterval(p, entries)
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
                ? '按原定起算日 ' + p.anchor + ' 计算下一次到期日'
                : '完成后本计划结束'}
            {interval.label ? ' · ' + interval.label : ''}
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
                        '不新增完成记录，下次到期 ' + nextDue(p, p.due),
                        '跳过本期',
                        async () => {
                          if (!(await savePlan({ ...p, due: nextDue(p, p.due), snooze: undefined }))) return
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
        <p className="hint">
          只调整本次提醒时间，到期日不变。
          {p.snooze ? ` 当前已延至 ${p.snooze}。` : ''}
          {!isNative && '网页演示不会发送通知。'}
        </p>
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
        {p.snooze && (
          <Row
            icon={<RotateCcw />}
            onClick={async () => {
              if (!(await savePlan({ ...p, snooze: undefined }))) return
              clear()
              notify('已恢复原定提醒')
            }}
          >
            恢复原定提醒
          </Row>
        )}
      </Sheet>
    )
  return <PlanDetail p={p} fromList={!!l.origin?.matches('.deadline')} />
}

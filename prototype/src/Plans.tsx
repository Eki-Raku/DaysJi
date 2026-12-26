import { isNative } from './native'
import { useChangeMotion } from './motion'
import { SectionArt } from './SectionArt'
import { useRef, useState } from 'react'
import { CalendarClock, Check, Clock3, Plus, RotateCcw, SkipForward, Trash2, BookOpen } from 'lucide-react'
import { Sheet, Row, Empty, Segment, Feed, TimeField, PrivateMark } from './ui'
import { useApp, nice, type Layer } from './store'
import { today, add, nextDue, planOccurrence, uid } from './model'
import { planTime } from './offlineRules'
import { receivesNotifications } from './reminderTargets'
import { factView } from './factView'
import { planLabel, PlanCard } from './Today'
import { suggestion } from './Entries'
import {
  applyPlanCompletion,
  applyPlanSkip,
  applyPlanSnooze,
  buildSavedPlan,
  completionRecordId,
  getCompletionCandidates,
  getPlanInterval,
  isBeforeLatestCompletion,
  isIsoDay,
  previewCompletionInterval,
  previewNextDue,
  snoozeLabel,
  snoozeTime,
  validatePlanForm,
  type RescheduleScope,
} from './planRules'
import type { Plan, Unit } from './types'
import './plan.css'
import './browse.css'

function PlanDate({ value, max, onChange }: {
  value: string
  max?: string
  onChange: (value: string) => void
}) {
  return (
    <span className="time-field">
      <span aria-hidden="true">{value || '选择日期'}</span>
      <input type="date" max={max} value={value} onChange={(event) => onChange(event.target.value)} />
    </span>
  )
}

export function Plans() {
  const { plans, push } = useApp()
  const [group, setGroup] = useState('全部')
  const categories = ['逾期', '今天', '以后', '已完成']
  const list = useChangeMotion<HTMLDivElement>(
    String(categories.indexOf(group) + 1),
    ':scope > section, :scope > .empty',
    11,
  )
  const pendingCount = plans.filter((p) => !p.done && p.due <= today).length
  const laterCount = plans.filter((p) => !p.done && p.due > today).length
  const groups = categories
    .map((name, i) => ({
      name,
      items: plans.filter((p) => i === (p.done ? 3 : p.due < today ? 0 : p.due === today ? 1 : 2)),
    }))
    .filter((g) => g.items.length && (group === g.name || group === '全部'))
  const newPlan = (
    <button className={plans.length ? 'link' : 'primary'} onClick={() => push({ page: 'rule' })}>
      <Plus size={17} aria-hidden />
      新建计划
    </button>
  )
  if (!plans.length)
    return (
      <div ref={list} className="stack page">
        <Empty>暂无计划{newPlan}</Empty>
      </div>
    )
  return (
    <div ref={list} className="stack page">
      <div className="between">
        <small>{[pendingCount ? pendingCount + ' 项已到期' : '', laterCount ? laterCount + ' 项未到期' : ''].filter(Boolean).join(' · ')}</small>
        {newPlan}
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
            {group === '全部' && (
              <h3>
                {g.name} <small>{g.items.length}</small>
              </h3>
            )}
            {g.name === '已完成' ? (
              <div className="browse-list">
                {g.items.map((p) => (
                  <Row
                    key={p.id}
                    onClick={(event) => push({ page: 'plan', id: p.id, origin: event.currentTarget })}
                    privateItem={p.private}
                    icon={<Check />}
                  >
                    {p.title}
                  </Row>
                ))}
              </div>
            ) : (
              g.items.map((p) => <PlanCard p={p} key={p.id} compact={p.due > today} />)
            )}
          </section>
        ))
      ) : (
        <Empty>{group === '全部' ? '暂无计划' : `暂无${group}计划`}</Empty>
      )}
    </div>
  )
}
function Rule({ plan: p, l }: { plan?: Plan; l: Layer }) {
  const { entries, pref, savePlan, privateScope: vault, pop, notify, schedule, enabled, journal, network } = useApp()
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
  const [saving, setSaving] = useState(false)
  const submitLock = useRef(false)

  const keepFixedRule = !!p && p.mode === '固定' && mode === '固定' && scope === 'current'
  const recur = mode !== '一次'
  const effectiveAnchor = keepFixedRule ? p!.anchor : anchor
  const effectiveUnit = keepFixedRule ? p!.unit : unit
  const effectiveNText = keepFixedRule ? String(p!.n) : nText
  const parsedN = /^\d+$/.test(effectiveNText.trim()) ? Number(effectiveNText.trim()) : NaN
  const autoDue =
    !keepFixedRule && recur && isIsoDay(effectiveAnchor) && Number.isInteger(parsedN) && parsedN >= 1 && parsedN <= 999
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
  const previewPlan = buildSavedPlan({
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
    newId: '',
  })
  const followingDue = recur && check.ok ? previewNextDue(previewPlan) : ''
  const reminderDay = due && !check.errors.due && !check.errors.advance ? add(due, -check.advance) : ''
  const reminderAt = reminderDay && !check.errors.clock ? planTime(previewPlan, clock, pref.timeZone) : NaN
  const reminderPast = reminderAt < Date.now()

  async function submit() {
    setTouched(true)
    if (!check.ok || submitLock.current) return
    submitLock.current = true
    setSaving(true)
    let saved = false
    try {
      saved = await savePlan(p ? previewPlan : { ...previewPlan, id: uid() })
    } finally {
      if (!saved) {
        submitLock.current = false
        setSaving(false)
      }
    }
    if (!saved) return
    pop()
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
            items={['仅改本期', '修改规则']}
            value={scope === 'current' ? '仅改本期' : '修改规则'}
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
        {recur && !keepFixedRule && (
          <>
            <p className="hint">{mode === '固定' ? '按原日期重复' : '按每次完成日顺延'}</p>
            <label>
              {mode === '固定' ? '开始日期' : '上次完成日'}
              <PlanDate
                value={anchor}
                onChange={(day) => {
                  setAnchor(day)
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
        <label>
          {keepFixedRule ? '本期到期日' : recur ? '下次到期日' : '到期日'}
          <PlanDate value={due} onChange={change} />
          {(touched || due) && check.errors.due && (
            <small className="plan-field-error" role="alert">
              {check.errors.due}
            </small>
          )}
        </label>
        {recur && !check.errors.due && followingDue && (
          <p className="hint">
            {keepFixedRule
              ? `仅改本期，下期仍为 ${followingDue}（每 ${p!.n} ${p!.unit}）`
              : `下一次：${followingDue}`}
          </p>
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
            <TimeField label="提醒时间" value={clock} onChange={time} />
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
              '私密计划不发送系统通知，解锁后可查看。'
            ) : isNative && !pref.due ? (
              '系统通知已关闭，仅在清单中显示。'
            ) : isNative && network.receiverStatus === 'off' ? (
              '已关闭通知接收，仅在清单中显示。'
            ) : isNative && network.receiverStatus === 'missing' ? (
              '账号没有有效的通知接收设备。可在「通知偏好」开启本机接收。'
            ) : isNative && network.receiverStatus === 'unknown' && !receivesNotifications(journal) ? (
              '暂时无法确认通知接收设备。'
            ) : !Number.isFinite(reminderAt) ? (
              '该日期在所选时区没有这一提醒时刻，请调整提醒时间。'
            ) : reminderPast ? (
              <>
                提醒时间已过（{reminderDay} {clock}
                {pref.timeZone ? `，${timeZone}` : ''}），不会补发通知。
              </>
            ) : (
              <>
                {reminderDay} {clock} 提醒{pref.timeZone ? `（${timeZone}）` : ''}
                {!isNative && ' · 演示'}
              </>
            )}
          </p>
        )}
        <button className="primary full" disabled={saving || !check.ok} onClick={submit}>
          {p ? (keepFixedRule ? '保存本期' : '保存更改') : '启用计划'}
        </button>
      </div>
    </Sheet>
  )
}
function Complete({ plan: p }: { plan: Plan }) {
  const { entries, pop, notify, update, journal } = useApp()
  const [actual, set] = useState(today)
  const [record, select] = useState('')
  const [saving, setSaving] = useState(false)
  const lockRef = useRef(false)
  const candidates = getCompletionCandidates(p, entries, actual)
  const beforeLatest = isBeforeLatestCompletion(p, entries, actual)
  const validDate = isIsoDay(actual) && actual <= today
  const validRecord = !record || candidates.some((item) => item.id === record)
  const next = validDate ? nextDue(p, actual) : ''
  const intervalPreview = !beforeLatest ? previewCompletionInterval(p, entries, actual) : ''
  const finish = async () => {
    if (lockRef.current || !validDate || !validRecord) return
    if (beforeLatest) {
      notify('完成日早于上一次完成，请补记为历史记录')
      return
    }
    lockRef.current = true
    setSaving(true)
    let finished = false
    try {
      const newId = record ? '' : await completionRecordId(p.id, planOccurrence(p))
      let result: ReturnType<typeof applyPlanCompletion> | undefined
      const saved = await update((d) => {
        result = applyPlanCompletion(d, p, actual, record, newId, factView(journal.get()).data.entries)
        return result.data
      })
      if (!saved || !result) return
      finished = true
      pop()
      notify(result.plan.done ? '已完成计划' : '已完成，下次 ' + result.plan.due, result.entry.id)
    } finally {
      if (!finished) {
        lockRef.current = false
        setSaving(false)
      }
    }
  }
  return (
    <Sheet title="确认完成">
      <div className="stack">
        <h2>{p.title}</h2>
        <label>
          完成日期
          <PlanDate
            max={today}
            value={actual}
            onChange={(day) => {
              set(day)
              select('')
            }}
          />
          {beforeLatest && (
            <small className="plan-field-error" role="alert">
              完成日早于上一次完成，请补记为历史记录
            </small>
          )}
        </label>
        {candidates.length > 0 && (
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
        )}
        <div className="note">
          {p.mode === '一次' ? (
            '完成后本计划结束'
          ) : (
            <>
              {intervalPreview || planLabel(p)}
              <span className="next-due">下次到期 <strong>{next || '请选择日期'}</strong></span>
            </>
          )}
        </div>
        <button
          className="primary full"
          disabled={saving || !validDate || !validRecord || beforeLatest}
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
  const { entries, push, update, clear, notify, ask, pref } = useApp()
  const done = entries
    .filter((e) => p.completed?.includes(e.id))
    .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
  const source = entries.find((e) => e.id === p.source)
  const interval = getPlanInterval(p, entries)
  const meta = [p.object, p.action].filter(Boolean).join(' · ')
  const notes = [meta, interval.label, p.snooze ? '已延后至 ' + snoozeLabel(p.snooze, pref.timeZone) : ''].filter(Boolean)
  const confirmSkip = () => {
    let submitted = false
    ask(
      '跳过本期？',
      '不新增完成记录，下次到期 ' + nextDue(p, p.due),
      '跳过本期',
      async () => {
        if (submitted) return
        submitted = true
        if (!(await update((data) => applyPlanSkip(data, p)))) return
        notify('已跳过本期')
      },
    )
  }
  return (
    <Sheet detail title="计划详情">
      <div className="stack">
        <div className={fromList ? 'receipt panorama list-plan' : 'receipt panorama'}>
          <div aria-hidden className="hero-color alarm" />
          <small className="hero-label">
            {p.private && <PrivateMark />}
            {p.done ? '已完成' : p.due < today ? '已逾期' : p.due === today ? '今日到期' : '到期计划'}
          </small>
          <SectionArt name="bell" />
          <h2>{p.title}</h2>
          <span className="hero-tags">{planLabel(p)}</span>
        </div>
        <div className="detail-body stack">
          {!p.done && (
            <p>
              {nice(p.due)} 到期
              {p.mode !== '一次' && ` · ${p.mode === '固定' ? '按原日期重复' : '按完成日顺延'}`}
            </p>
          )}
          {!!notes.length && (
            <div className="note stack">
              {notes.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          )}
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
              <div className="browse-list">
                <Row icon={<CalendarClock />} onClick={() => push({ page: 'rule', id: p.id })}>
                  修改计划
                </Row>
                {p.mode === '固定' && (
                  <Row icon={<SkipForward />} onClick={confirmSkip}>
                    跳过本期
                  </Row>
                )}
                <Row
                  danger
                  icon={<Trash2 />}
                  onClick={() =>
                    ask('取消计划？', '原文和已完成记录会保留。', '取消计划', async () => {
                      if (!(await update((d) => ({ ...d, plans: d.plans.filter((a) => a.id !== p.id) }))))
                        return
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
            <div className="browse-list">
              <Row
                icon={<BookOpen />}
                detail={source.date}
                onClick={(event) => push({ page: 'entry', id: p.source, origin: event.currentTarget })}
              >
                依据原文
              </Row>
            </div>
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
function Snooze({ plan: p }: { plan: Plan }) {
  const { pop, update, notify, pref, journal } = useApp()
  const lockRef = useRef(false)
  const options = [['1 小时后', 'hour'], ['明天 09:00', 1], ['一周后 09:00', 7]] as const
  const now = new Date()
  const timeZone = pref.timeZone
  const current = p.snooze && snoozeLabel(p.snooze, timeZone)
  const saveSnooze = async (choice?: string) => {
    if (lockRef.current) return
    let snooze = choice
    if (choice && !journal.session && !choice.endsWith('Z')) {
      const at = planTime({ ...p, snooze: choice }, pref.delivery, timeZone)
      if (!Number.isFinite(at)) return notify('提醒时间无效')
      snooze = new Date(at).toISOString()
    }
    lockRef.current = true
    let saved = false
    try {
      saved = await update((data) => applyPlanSnooze(data, p, snooze))
      if (!saved) return
      pop()
      notify(snooze ? '已延后至 ' + snoozeLabel(snooze, timeZone) : '已恢复原定提醒')
    } finally {
      if (!saved) lockRef.current = false
    }
  }
  return (
    <Sheet title="稍后提醒">
      <div className="stack">
        <p className="hint">
          仅延后本次提醒，到期日不变{current ? '（当前：' + current + '）' : ''}
          {timeZone ? ' · ' + timeZone : ''}
          {!isNative ? ' · 网页演示不发通知' : ''}
        </p>
        <div className="browse-list">
          {options.map(([label, delay]) => (
            <Row
              key={label}
              icon={<Clock3 />}
              detail={snoozeLabel(snoozeTime(delay, now, timeZone), timeZone)}
              onClick={() => saveSnooze(snoozeTime(delay, new Date(), timeZone))}
            >
              {label}
            </Row>
          ))}
          {p.snooze && (
            <Row icon={<RotateCcw />} onClick={() => saveSnooze()}>
              恢复原定提醒
            </Row>
          )}
        </div>
      </div>
    </Sheet>
  )
}
export function PlanLayers({ layer: l }: { layer: Layer }) {
  const { plans } = useApp()
  const p = plans.find((p) => p.id === l.id)
  if (l.page === 'rule') return <Rule plan={p} l={l} />
  if (!p) return <Sheet title="计划">该计划已更新</Sheet>
  if (l.page === 'complete') return <Complete plan={p} />
  if (l.page === 'snooze') return <Snooze plan={p} />
  return <PlanDetail p={p} fromList={!!l.origin?.matches('.deadline')} />
}

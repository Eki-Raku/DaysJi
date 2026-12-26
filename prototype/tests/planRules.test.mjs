import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const rulesUrl = new URL('../src/planRules.ts', import.meta.url)
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === rulesUrl.href && specifier === './model') {
      return nextResolve('./model.ts', context)
    }
    return nextResolve(specifier, context)
  },
})
const {
  applyPlanCompletion,
  applyPlanSkip,
  applyPlanSnooze,
  buildCompletionEntry,
  buildSavedPlan,
  completionRecordId,
  factClauses,
  inferAction,
  getCompletionCandidates,
  getPlanInterval,
  getTodaySections,
  isBeforeLatestCompletion,
  isFactEntry,
  previewCompletionInterval,
  previewNextDue,
  sha256HexFallback,
  validatePlanForm,
} = await import(rulesUrl.href)
hooks.deregister()
const { add, nextDue, planOccurrence, seed } = await import('../src/model.ts')

function makeEntry(id, date, extra = {}) {
  return {
    id,
    date,
    time: '09:00',
    text: '河畔路厨房净水器换芯',
    tags: ['维护'],
    object: '河畔路厨房净水器',
    action: '换芯',
    ...extra,
  }
}

function makePlan(extra = {}) {
  return {
    id: 'plan-filter',
    title: '更换净水器滤芯',
    due: '2026-04-01',
    mode: '滚动',
    n: 90,
    unit: '天',
    anchor: '2026-01-01',
    object: '河畔路厨房净水器',
    action: '换芯',
    clock: '09:00',
    ...extra,
  }
}

test('固定周期改期：仅改本期不改锚点，调整规则更新锚点与周期', () => {
  const existing = makePlan({
    id: 'fixed-rent',
    title: '交房租',
    mode: '固定',
    n: 1,
    unit: '个月',
    anchor: '2026-01-31',
    due: '2026-02-28',
    snooze: '2026-02-28 10:00',
  })

  const rescheduled = buildSavedPlan({
    existing,
    scope: 'current',
    title: '交房租',
    object: existing.object,
    action: existing.action,
    mode: '固定',
    n: 2,
    unit: '周',
    anchor: '2026-03-02',
    due: '2026-03-02',
    advance: 0,
    clock: '09:00',
    isPrivate: false,
    newId: 'unused',
  })

  assert.equal(rescheduled.anchor, '2026-01-31')
  assert.equal(rescheduled.n, 1)
  assert.equal(rescheduled.unit, '个月')
  assert.equal(rescheduled.due, '2026-03-02')
  assert.equal(rescheduled.snooze, undefined)
  assert.equal(previewNextDue(rescheduled), '2026-03-31')
  assert.equal(nextDue(rescheduled, '2026-03-02'), '2026-03-31')

  const updatedRule = buildSavedPlan({
    existing,
    scope: 'rule',
    title: '交房租',
    object: existing.object,
    action: existing.action,
    mode: '固定',
    n: 2,
    unit: '个月',
    anchor: '2026-03-15',
    due: '2026-05-15',
    advance: 3,
    clock: '08:30',
    isPrivate: false,
    newId: 'unused',
  })

  assert.equal(updatedRule.anchor, '2026-03-15')
  assert.equal(updatedRule.n, 2)
  assert.equal(updatedRule.unit, '个月')
  assert.equal(updatedRule.due, '2026-05-15')
  assert.equal(previewNextDue(updatedRule), '2026-07-15')
})

test('同对象同动作间隔：纳入来源换芯事实与完成记录，90 天例给出 94 天间隔', () => {
  const source = makeEntry('src-jan', '2026-01-01', { text: '给厨房净水器换了滤芯' })
  const leak = makeEntry('leak-mar', '2026-03-10', { action: '修漏水', text: '净水器接头修漏水' })
  const received = makeEntry('recv-mar', '2026-03-10', { action: '收货', text: '收到滤芯' })
  const completed = makeEntry('cmp-apr', '2026-04-05', { text: '完成了「更换净水器滤芯」。' })
  const earlyBackfill = makeEntry('old-oct', '2025-10-01', { text: '补记早期换芯' })

  const plan = makePlan({ source: 'src-jan', completed: ['cmp-apr', 'leak-mar', 'recv-mar'] })
  assert.equal(
    previewCompletionInterval(
      makePlan({ source: 'src-jan', completed: [] }),
      [source, leak, received],
      '2026-04-05',
    ),
    '设定 90 天 · 本次间隔 94 天',
  )

  const interval = getPlanInterval(plan, [source, leak, received, completed, earlyBackfill])
  assert.equal(interval.days, 94)
  assert.equal(interval.label, '设定 90 天 · 上次间隔 94 天')

  // 补记更早的历史不覆盖最近一次 94 天间隔
  const withBackfill = getPlanInterval({ ...plan, completed: ['cmp-apr', 'old-oct'] }, [
    source,
    leak,
    completed,
    earlyBackfill,
  ])
  assert.equal(withBackfill.days, 94)
  assert.equal(withBackfill.label, '设定 90 天 · 上次间隔 94 天')

  // 少于两次不显示间隔
  const single = getPlanInterval(makePlan({ source: 'leak-mar', completed: ['cmp-apr'] }), [leak, completed])
  assert.equal(single.days, null)
  assert.equal(single.label, '')

  // seed() 的换芯示例也返回 设定 90 天 · 上次间隔 94 天
  const demo = seed()
  const filterPlan = demo.plans.find((p) => p.id === 'plan-filter')
  assert.equal(getPlanInterval(filterPlan, demo.entries).label, '设定 90 天 · 上次间隔 94 天')
})

test('完成候选过滤待确认、否定、意向、冲突及私密分区隔离', () => {
  const plan = makePlan({ completed: ['already'] })
  const ok = makeEntry('ok', '2026-04-05', { text: '厨房净水器又换了一次滤芯，水槽下没弄湿。' })
  const multiObj = makeEntry('multi', '2026-04-05', { object: '水槽、河畔路厨房净水器', action: '换芯' })
  const entries = [
    ok,
    multiObj,
    makeEntry('already', '2026-04-05'),
    makeEntry('wrong-day', '2026-04-04'),
    makeEntry('pending', '2026-04-05', { pending: true }),
    makeEntry('neg1', '2026-04-05', { text: '今天没有换滤芯' }),
    makeEntry('neg2', '2026-04-05', { text: '滤芯还没换，先放着' }),
    makeEntry('neg3', '2026-04-05', { text: '未完成换芯' }),
    makeEntry('neg4', '2026-04-05', { text: '已取消换芯' }),
    makeEntry('intent1', '2026-04-05', { text: '打算明天换芯' }),
    makeEntry('intent2', '2026-04-05', { text: '可能周五换芯' }),
    makeEntry('intent3', '2026-04-05', { text: '准备换芯' }),
    makeEntry('conflict-obj', '2026-04-05', { object: '爸妈家净水器' }),
    makeEntry('conflict-act', '2026-04-05', { action: '修漏水' }),
    makeEntry('priv', '2026-04-05', { private: true }),
  ]

  assert.deepEqual(
    getCompletionCandidates(plan, entries, '2026-04-05').map((e) => e.id),
    ['ok', 'multi'],
  )
  assert.equal(isFactEntry({ text: '明天再换', pending: false }), false)
  assert.equal(
    isBeforeLatestCompletion(makePlan({ completed: ['c1'] }), [makeEntry('c1', '2026-04-05')], '2026-04-04'),
    true,
  )
  assert.equal(
    isBeforeLatestCompletion(makePlan({ completed: ['c1'] }), [makeEntry('c1', '2026-04-05')], '2026-04-05'),
    false,
  )
})

test('候选与提交共用事实校验，失效原文不写完成，实际换芯才滚动 90 天', () => {
  const actual = '2026-04-05'
  const source = makeEntry('jan', '2026-01-01')
  const plan = makePlan({ source: source.id })
  const entry = makeEntry('apr', actual, { object: '', action: '', text: '河畔路厨房净水器换了滤芯，90 天后再换' })
  const counterexamples = [
    '收到滤芯',
    '90 天后换芯',
    '净水器换芯失败了',
    '河畔路厨房净水器换芯，结果没成功',
    '河畔路厨房净水器的接头漏水了',
    '河畔路厨房净水器修漏水',
    '河畔路厨房净水器修漏水，并给爸妈家的净水器换芯',
    '给爸妈家的净水器换芯',
  ].map((text, i) => makeEntry(String(i), actual, { text, object: '', action: '' }))
  const stale = { ...entry, text: '收到滤芯', action: '换芯', object: plan.object }
  const data = { plans: [plan], entries: [source, entry, ...counterexamples], chains: [] }
  assert.deepEqual(getCompletionCandidates(plan, [...data.entries, stale], actual), [entry])
  assert.throws(
    () => applyPlanCompletion({ ...data, entries: [source, stale] }, plan, actual, entry.id, ''),
    /内容已更新/,
  )
  assert.throws(
    () => applyPlanCompletion({ ...data, entries: [source] }, plan, actual, entry.id, ''),
    /内容已更新/,
  )
  assert.equal(data.plans[0].due, '2026-04-01')
  const done = applyPlanCompletion(data, plan, actual, entry.id, '')
  assert.equal(done.plan.due, '2026-07-04')
  assert.deepEqual(done.plan.completed, [entry.id])
  assert.equal(done.data.entries, data.entries)
  assert.equal(getPlanInterval(done.plan, done.data.entries).days, 94)
  assert.throws(() => applyPlanCompletion(done.data, plan, actual, entry.id, ''), /内容已更新/)
  assert.equal(getPlanInterval({ ...plan, completed: [stale.id] }, [source, stale]).days, null)
})

test('旧计划没有动作字段时按计划名校验，显式新建的完成记录仍可记入间隔', () => {
  const plan = makePlan({ title: '90 天后换芯', action: '', source: 'jan' })
  const source = makeEntry('jan', '2026-01-01')
  const received = makeEntry('received', '2026-04-05', { text: '收到滤芯', action: '' })
  const data = { plans: [plan], entries: [source, received], chains: [] }
  assert.deepEqual(getCompletionCandidates(plan, data.entries, received.date), [])
  const result = applyPlanCompletion(data, plan, received.date, '', 'generated')
  assert.deepEqual(result.plan.completed, ['generated'])
  assert.equal(getPlanInterval(result.plan, result.data.entries).days, 94)
})

test('跨机确定性完成记录 ID：不含明文、有无 crypto.subtle 一致、同日一致异日可冲突', async () => {
  const plan = makePlan({ id: 'plan-secret-id', due: '2026-04-01', title: '更换净水器滤芯' })
  const idWithSubtle = await completionRecordId(plan.id, plan.due)
  const idSame = await completionRecordId(plan.id, plan.due)
  const idNextPeriod = await completionRecordId(plan.id, '2026-07-04')

  assert.equal(idWithSubtle, idSame)
  assert.notEqual(idWithSubtle, idNextPeriod)
  assert.match(idWithSubtle, /^[0-9a-f]{64}$/)
  assert.equal(idWithSubtle.includes(plan.id), false)
  assert.equal(idWithSubtle.includes('2026-04-01'), false)
  assert.equal(idWithSubtle.includes('滤芯'), false)

  // 验证纯 JS SHA-256 降级与 WebCrypto 完全一致
  const payloadBytes = new TextEncoder().encode(`daysji-completion-v1\0${plan.id}\0${plan.due}`)
  assert.equal(sha256HexFallback(payloadBytes), idWithSubtle)

  // 同日双端生成条目完全一致
  const entryA = buildCompletionEntry(plan, '2026-04-05', idWithSubtle)
  const entryB = buildCompletionEntry(plan, '2026-04-05', idSame)
  assert.deepEqual(entryA, entryB)
  assert.equal(entryA.writtenAt, undefined)

  // 异日共享同一 ID，日期不同交由主线同步冲突处理
  const entryOtherDay = buildCompletionEntry(plan, '2026-04-06', idWithSubtle)
  assert.equal(entryOtherDay.id, entryA.id)
  assert.notEqual(entryOtherDay.date, entryA.date)
})

test('表单字段校验与按单位递增日期', () => {
  const invalid = validatePlanForm({
    title: '  ',
    mode: '滚动',
    anchor: '2025-02-29',
    nText: '0',
    unit: '天',
    due: '',
    advanceText: '-1',
    clock: '25:00',
  })
  assert.equal(invalid.ok, false)
  assert.ok(invalid.errors.title)
  assert.ok(invalid.errors.anchor)
  assert.ok(invalid.errors.n)
  assert.ok(invalid.errors.due)
  assert.ok(invalid.errors.advance)
  assert.ok(invalid.errors.clock)

  const valid = validatePlanForm({
    title: '换芯',
    mode: '固定',
    anchor: '2026-01-31',
    nText: '1',
    unit: '个月',
    due: '2026-02-28',
    advanceText: '0',
    clock: '09:05',
  })
  assert.equal(valid.ok, true)
  assert.equal(add('2026-01-31', 3, '个月'), '2026-04-30')
  assert.equal(add('2026-01-31', 90, '天'), '2026-05-01')
})

test('往年今日只分析月日匹配的历史正文', () => {
  const otherDay = { ...makeEntry('other', '2025-01-02'), get text() { throw Error('不应分析无关日期') } }
  const anniversary = makeEntry('match', '2025-01-01', { text: '收到了书。' })
  const result = getTodaySections({
    date: '2026-01-01', today: '2026-01-01', entries: [otherDay, anniversary], plans: [],
  })
  assert.deepEqual(result.memories, [anniversary])
})

test('F01 首页四种组合与 2 月 29 日边界', () => {
  const mem = makeEntry('mem', '2024-02-29', { text: '闰日看海' })
  const partial = makeEntry('partial', '2025-02', { text: '年月记录不进往年今日' })
  const recToday = makeEntry('today-r', '2026-04-05', { text: '今日记录' })
  const duePlan = makePlan({ due: '2026-04-05' })
  const latePlan = makePlan({ id: 'late', due: '2026-04-04' })

  // 1. 有待办 + 有往年今日
  const both = getTodaySections({
    date: '2028-02-29',
    today: '2028-02-29',
    entries: [mem, partial],
    plans: [makePlan({ due: '2028-02-29' })],
  })
  assert.equal(both.due.length, 1)
  assert.equal(both.memories.length, 1)
  assert.equal(both.isEmpty, false)

  // 2. 非闰年 02-28 不出现 2024-02-29
  const nonLeap = getTodaySections({
    date: '2025-02-28',
    today: '2025-02-28',
    entries: [mem, partial],
    plans: [],
  })
  assert.equal(nonLeap.memories.length, 0)
  assert.equal(nonLeap.isEmpty, true)
  assert.equal(nonLeap.recent.length, 1)

  // 3. 有待办 + 无往年今日 + 逾期摘要
  const dueOnly = getTodaySections({
    date: '2026-04-05',
    today: '2026-04-05',
    entries: [],
    plans: [duePlan, latePlan],
  })
  assert.equal(dueOnly.due.length, 1)
  assert.equal(dueOnly.late.length, 1)
  assert.equal(dueOnly.memories.length, 0)

  // 4. 无待办 + 无往年今日 + 有今日记录 vs 无记录
  const recordOnly = getTodaySections({
    date: '2026-04-05',
    today: '2026-04-05',
    entries: [recToday],
    plans: [],
  })
  assert.equal(recordOnly.isEmpty, false)
  assert.equal(recordOnly.records.length, 1)

  const completelyEmpty = getTodaySections({
    date: '2026-04-05',
    today: '2026-04-05',
    entries: [],
    plans: [],
  })
  assert.equal(completelyEmpty.isEmpty, true)
  assert.equal(completelyEmpty.recent.length, 0)
})

test('固定计划跨期改期、完成和跳过都只消费原定的一期', async () => {
  const cases = [
    ['个月', 1, '2026-01-31', '2026-02-28', '2026-03-31', '2026-01-27', '2026-04-02'],
    ['个月', 2, '2026-01-31', '2026-03-31', '2026-05-31', '2026-03-20', '2026-06-03'],
    ['天', 10, '2026-01-01', '2026-01-11', '2026-01-21', '2026-01-03', '2026-01-25'],
    ['周', 2, '2026-01-01', '2026-01-15', '2026-01-29', '2026-01-03', '2026-02-01'],
    ['年', 1, '2024-02-29', '2027-02-28', '2028-02-29', '2026-12-31', '2028-03-01'],
  ]
  for (const [unit, n, anchor, due, next, earlier, later] of cases) {
    const original = makePlan({ mode: '固定', unit, n, anchor, due })
    const save = (existing, adjustedDue, scope = 'current') => buildSavedPlan({
      ...existing, existing, scope, due: adjustedDue, advance: 0, isPrivate: false, newId: 'unused',
    })
    const early = save(original, earlier)
    const late = save(early, later)
    const normal = save(late, due)
    assert.equal(normal.occurrence, undefined)
    assert.equal(save(late, next, 'rule').occurrence, undefined)
    for (const plan of [early, late]) {
      assert.equal(plan.occurrence, due)
      assert.equal(previewNextDue(plan), next)
      const id = await completionRecordId(plan.id, planOccurrence(plan))
      assert.equal(id, await completionRecordId(original.id, original.due))
      const entries = []
      const data = { plans: [plan], entries, chains: [] }
      const completed = applyPlanCompletion(data, plan, plan.due, '', id)
      assert.equal(completed.plan.due, next)
      assert.equal(completed.plan.occurrence, undefined)
      assert.deepEqual(completed.plan.completed, [id])
      assert.throws(() => applyPlanCompletion(completed.data, plan, plan.due, '', id), /内容已更新/)
      const skipped = applyPlanSkip(data, plan)
      assert.equal(skipped.plans[0].due, next)
      assert.equal(skipped.plans[0].occurrence, undefined)
      assert.equal(skipped.entries, entries)
      assert.throws(() => applyPlanSkip(skipped, plan), /内容已更新/)
    }
  }
})

test('计划操作接受缺省字段的等价表示，并在最新计划上延后或恢复提醒', () => {
  const plan = makePlan({
    mode: '固定', anchor: '2026-01-31', unit: '个月', n: 1, due: '2026-02-28',
    clock: undefined,
  })
  const current = {
    ...plan, private: false, done: false, advance: 0, source: '', clock: '', completed: [],
    occurrence: plan.due,
  }
  const other = makePlan({ id: 'other' })
  const data = { plans: [other, current], entries: [], chains: [] }
  const snooze = '2026-03-01 09:00'
  const deferred = applyPlanSnooze(data, plan, snooze)
  assert.equal(deferred.plans[0], other)
  assert.deepEqual(deferred.plans[1], { ...current, snooze })
  assert.equal(deferred.entries, data.entries)
  assert.equal(deferred.chains, data.chains)
  assert.throws(() => applyPlanSnooze(deferred, plan, snooze), /内容已更新/)
  const restored = applyPlanSnooze(deferred, structuredClone(deferred.plans[1]))
  assert.deepEqual(restored.plans[1], { ...current, snooze: undefined })
  assert.throws(() => applyPlanSnooze(restored, deferred.plans[1]), /内容已更新/)
  assert.equal(applyPlanSkip(data, plan).plans[1].due, '2026-03-31')
  assert.equal(applyPlanCompletion(data, plan, plan.due, '', 'generated').plan.due, '2026-03-31')
})

const guardedOperations = [
  ['完成', (data, plan) => applyPlanCompletion(data, plan, '2026-02-20', '', 'generated').data],
  ['跳过', applyPlanSkip],
  ['延后', (data, plan) => applyPlanSnooze(data, plan, '2026-02-21 09:00')],
]

for (const [name, apply] of guardedOperations) {
  test(`${name}拒绝并发删除、真实更新和同一快照的重复提交`, () => {
    const plan = makePlan({
      mode: '固定', unit: '个月', n: 1, anchor: '2026-01-31', due: '2026-02-20',
      occurrence: '2026-02-28', source: 'jan', completed: ['dec', 'jan'], snooze: '2026-02-20 10:00',
    })
    const data = { plans: [], entries: [], chains: [] }
    assert.throws(() => apply(data, plan), /内容已更新/)
    const changes = {
      id: 'replacement', title: '新标题', due: '2026-02-21', mode: '滚动', n: 2,
      unit: '周', anchor: '2026-01-30', occurrence: '2026-03-31', source: undefined,
      object: '新对象', action: '新动作', private: true, done: true, snooze: undefined,
      advance: 1, clock: '09:01', completed: ['jan', 'dec'],
    }
    for (const [field, value] of Object.entries(changes)) {
      const changed = { ...data, plans: [{ ...plan, [field]: value }] }
      const before = structuredClone(changed)
      assert.throws(() => apply(changed, plan), /内容已更新/, field)
      assert.deepEqual(changed, before)
    }
    const same = { ...data, plans: [structuredClone(plan)] }
    const applied = apply(same, plan)
    assert.throws(() => apply(applied, plan), /内容已更新/)
  })
}

test('无法推进期次的固定计划拒绝跳过', () => {
  const plan = makePlan({ mode: '固定', n: 0 })
  assert.throws(() => applyPlanSkip({ plans: [plan], entries: [], chains: [] }, plan), /内容已更新/)
})

test('本机事实判断排除探针反例，保留同句中独立发生的动作', () => {
  const rejected = [
    '本来打算周五签约，后来没签',
    '下个月可能搬家',
    '90 天后换芯',
    '换芯未能如期进行',
    '房主爽约，合同没能签成',
    '原定的签约泡汤了',
    '原定的滤芯更换泡汤了',
    '净水器换芯未能如期进行',
    '净水器换芯，结果未能成功',
    '净水器换芯无法按时进行',
    '净水器准备更换滤芯',
    '我后来没给净水器换芯',
    '净水器换芯但未能如期进行',
    '今天计划在周五签约',
    '原定换芯被取消',
  ]
  const actual = '2026-02-20'
  const plan = makePlan()
  for (const [index, text] of rejected.entries()) {
    const entry = makeEntry(String(index), actual, { text })
    assert.deepEqual(factClauses(text), [], text)
    assert.equal(isFactEntry(entry), false, text)
    assert.deepEqual(getCompletionCandidates(plan, [entry], actual), [], text)
  }
  const mixed = [
    ['净水器换芯未能如期进行但修好了漏水', '修漏水'],
    ['净水器修好了漏水但换芯未能如期进行', '修漏水'],
    ['今天收到滤芯，本来打算换芯，结果没成功', '收货'],
    ['今天收到滤芯，但没完成换芯', '收货'],
    ['厨房净水器换了滤芯但打算明年再换', '换芯'],
    ['原定签约泡汤了后来签了合同', '签约'],
  ]
  for (const [text, action] of mixed) {
    assert.equal(isFactEntry({ text }), true, text)
    assert.equal(inferAction(text), action, text)
    assert.equal(getCompletionCandidates(plan, [makeEntry('mixed', actual, { text, action: '' })], actual).length,
      action === '换芯' ? 1 : 0, text)
  }
})

test('临时事实屏蔽在候选、提交和完成间隔中生效', () => {
  const actual = '2026-04-05'
  const plan = makePlan({ source: 'source' })
  const source = makeEntry('source', '2026-01-01')
  const entry = makeEntry('blocked', actual, { factBlocked: true })
  const generated = { ...buildCompletionEntry(plan, actual, 'auto'), factBlocked: true }
  for (const record of [entry, generated, { ...entry, text: '' }]) {
    assert.equal(isFactEntry(record), false)
    assert.deepEqual(getCompletionCandidates(plan, [record], actual), [])
    assert.throws(() => applyPlanCompletion({ plans: [plan], entries: [record], chains: [] }, plan, actual, record.id, 'unused'), /内容已更新/)
    assert.equal(getPlanInterval({ ...plan, completed: [record.id] }, [source, record]).days, null)
  }
  assert.equal(isFactEntry({ ...entry, factBlocked: false }), true)
  const raw = makeEntry(entry.id, actual)
  const data = { plans: [plan], entries: [source, raw], chains: [] }
  assert.throws(() => applyPlanCompletion(data, plan, actual, raw.id, '', [source, entry]), /内容已更新/)
  const saved = applyPlanCompletion(data, plan, actual, raw.id, '', [source, { ...raw, factBlocked: false }])
  assert.equal(saved.entry, raw)
  assert.equal(saved.data.entries, data.entries)
})

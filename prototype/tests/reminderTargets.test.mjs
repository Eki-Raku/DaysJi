import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(/^\.\/(?:reviewRules|offlineRules|planRules|replica|model)$/.test(name) ? name + '.ts' : name, context)
  },
})
const { destination, notificationSchedule, review, upcoming } = await import('../src/reminderTargets.ts')
hooks.deregister()

const empty = { entries: [], plans: [], chains: [] }
const pref = {
  due: false, memory: false, month: false, year: false, delivery: '09:00', omitted: [], timeZone: 'Asia/Shanghai',
}
const now = new Date('2026-04-01T08:00:00+08:00')

test('多日回顾排程不为每个候选日期重复读取全部正文', async () => {
  let reads = 0
  const entries = Array.from({ length: 80 }, (_, i) => ({
    ...entry(String(i), new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10)),
    get text() { reads++; return '今天去散步。' },
  }))
  const state = { data: { ...empty, entries }, pref: { ...pref, memory: true, month: true, year: true } }
  const { items, waiting } = await notificationSchedule(state, now)
  assert.equal(items.length, 48)
  assert.equal(waiting.length, 32)
  assert.ok(reads <= 12 * entries.length, `读取了 ${reads} 次正文`)
  assert.deepEqual((await destination(state, waiting[0].id))?.page, 'notifications')
})
const entry = (id, date, extra = {}) => ({
  id, date, time: '10:00', text: '河畔路厨房净水器换芯', object: '河畔路厨房净水器', action: '换芯', tags: [], ...extra,
})

test('同刻改期、计划及依据版本更新、转私密均使原到期通知失效', async () => {
  const plan = {
    id: '计划一', due: '2026-04-01', anchor: '2026-01-01', title: '更换滤芯',
    mode: '滚动', n: 90, unit: '天', source: 'source', action: '换芯', object: '河畔路厨房净水器',
  }
  const source = entry('source', '2026-01-01')
  const state = (p = plan, e = source) => ({
    data: { ...empty, plans: [p], entries: [e] },
    pref: { ...pref, due: true },
    session: { userId: 'owner', deviceId: 'phone' },
  })
  const initial = state()
  const [before] = await upcoming(initial, now)
  assert.match(before.id, /^p[a-f0-9]{64}$/)
  assert.deepEqual(Object.keys(before), ['id', 'at'])
  assert.deepEqual(await destination(initial, before.id), { page: 'plan', id: plan.id })

  const rescheduled = state({ ...plan, due: '2026-04-02', advance: 1 })
  const [after] = await upcoming(rescheduled, now)
  assert.equal(after.at, before.at)
  assert.notEqual(after.id, before.id)
  assert.equal(await destination(rescheduled, before.id), undefined)
  assert.deepEqual(await destination(rescheduled, after.id), { page: 'plan', id: plan.id })

  for (const changed of [
    state({ ...plan, title: '新的计划名' }),
    state(plan, { ...source, text: '已换新滤芯' }),
    state(plan, { ...source, private: true }),
    { ...initial, meta: { conflicts: [], versions: { ['plan/' + plan.id]: { version: 2 } } } },
    { ...initial, session: { userId: 'new-owner', deviceId: 'phone' } },
    { ...initial, session: { userId: 'owner', deviceId: 'other' } },
    { ...initial, pref: { ...initial.pref, deviceIds: ['other'] } },
  ]) assert.equal(await destination(changed, before.id), undefined)
  assert.deepEqual(await upcoming(state(plan, { ...source, private: true }), now), [])
})

test('回顾同日替换、原文编辑、期间手动标题或来路版本变化都更新通知', async () => {
  const memory = entry('memory', '2025-01-01')
  const month = entry('month', '2025-12', { text: '十二月换芯' })
  const state = (entries) => ({
    data: { ...empty, entries },
    pref: { ...pref, memory: true, month: true, year: true },
  })
  const before = state([memory, month])
  const start = new Date('2026-01-01T08:00:00+08:00')
  const [item] = await upcoming(before, start)
  assert.match(item.id, /^r20260101[a-f0-9]{64}$/)
  assert.deepEqual(await destination(before, item.id), { page: 'notifications', date: '2026-01-01' })
  assert.deepEqual(review(before, '2026-01-01'), { memories: [memory], periods: ['2025-12', '2025'] })
  for (const after of [
    state([{ ...memory, id: 'replacement' }, { ...month, id: 'other-month' }]),
    state([{ ...memory, text: '河畔路厨房净水器换了滤芯' }, month]),
    state([memory, { ...month, periods: { '2025-12': { title: '年末维护' } } }]),
    state([{ ...memory, private: true }, month]),
    { ...before, meta: { conflicts: [], versions: { 'entry/memory': { version: 2 } } } },
  ]) {
    const [newItem] = await upcoming(after, start)
    assert.equal(newItem.at, item.at)
    assert.notEqual(newItem.id, item.id)
    assert.equal(await destination(after, item.id), undefined)
    assert.ok(await destination(after, newItem.id))
  }
  const excluded = state([{ ...memory, hidden: true }, { ...month, private: true }])
  assert.deepEqual(await upcoming(excluded, start), [])
  assert.equal(await destination(excluded, item.id), undefined)
  assert.equal(await destination(before, 'r20260230' + 'a'.repeat(64)), undefined)
})

test('第 49 条待办进入持久候补，回顾即使更早也排在待办之后', async () => {
  const plans = Array.from({ length: 49 }, (_, i) => ({
    id: `plan-${i}`, title: '更换滤芯',
    due: new Date(Date.UTC(2026, 3, i + 2)).toISOString().slice(0, 10),
  }))
  const state = {
    data: { ...empty, plans: plans.toReversed(), entries: [entry('memory', '2025-04-01')] },
    pref: { ...pref, due: true, memory: true },
    session: { userId: 'owner', deviceId: 'phone' },
  }
  const { items, waiting } = await notificationSchedule(state, now)
  assert.equal(items.length, 48)
  assert.equal(waiting.length, 2)
  assert.ok(items.every(({ id }, index) => id.startsWith('p') && (!index || items[index - 1].at < items[index].at)))
  assert.ok(waiting[1].at < items[0].at)
  assert.deepEqual(await destination(state, waiting[0].id), { page: 'plan', id: plans.at(-1).id })
  assert.deepEqual(await destination(state, waiting[1].id), { page: 'notifications', date: '2026-04-01' })
  assert.ok([...items, ...waiting].every((item) => Object.keys(item).join() === 'id,at'))

  const revoked = {
    ...state, data: { ...state.data, plans: [...plans.slice(0, -1), { ...plans.at(-1), private: true }] },
  }
  assert.deepEqual((await notificationSchedule(revoked, now)).waiting, [waiting[1]])
  assert.equal(await destination(revoked, waiting[0].id), undefined)
  for (const changed of [
    { ...state, pref: { ...state.pref, deviceIds: ['other'] } },
    { ...state, pref: { ...state.pref, due: false, memory: false } },
  ]) assert.deepEqual(await notificationSchedule(changed, now), { items: [], waiting: [] })
})

test('同刻打开一条不清掉其他通知，元旦合并回顾仍可点开，失效后及时撤回', async () => {
  const before = new Date('2026-01-01T08:59:00+08:00')
  const after = new Date('2026-01-01T09:01:00+08:00')
  const state = {
    pref: { ...pref, due: true, memory: true, month: true, year: true },
    data: {
      ...empty,
      entries: [entry('a', '2025-01-01'), entry('b', '2025-12-10', { important: true })],
      plans: ['甲', '乙'].map(id => ({ id, title: id, due: '2026-01-01', mode: '一次' })),
    },
  }
  const { items } = await notificationSchedule(state, before)
  const ids = items.filter(item => item.at === +before + 60000).map(item => item.id)
  assert.equal(ids.length, 3)
  const reviewId = ids.find(id => id.startsWith('r'))
  assert.deepEqual(await destination(state, reviewId), { page: 'notifications', date: '2026-01-01' })
  assert.deepEqual(review(state, '2026-01-01').periods, ['2025-12', '2025'])
  const refreshed = await notificationSchedule(state, after)
  assert.deepEqual(new Set(refreshed.keepDelivered), new Set(ids))
  assert.ok(refreshed.items.every(item => !ids.includes(item.id)))
  const planId = ids.find(id => id.startsWith('p'))
  state.data.plans[0].due = '2026-01-02'
  assert.equal(await destination(state, planId), undefined)
  assert.deepEqual((await notificationSchedule(state, after)).keepDelivered, ids.filter(id => id !== planId))
  state.pref.due = false
  assert.deepEqual((await notificationSchedule(state, after)).keepDelivered, [reviewId])
  state.pref.month = false
  assert.equal(await destination(state, reviewId), undefined)
  assert.ok(!(await notificationSchedule(state, after)).keepDelivered.includes(reviewId))
  assert.ok(!(await notificationSchedule(state, new Date('2026-01-02T08:00:00+08:00'))).keepDelivered)
})

test('旧账号同步返回空时区时使用设备时区，保留显式设置', async () => {
  const { zonedTime } = await import('../src/model.ts')
  assert.equal(zonedTime(now, null), zonedTime(now))
  assert.equal(zonedTime(now, 'UTC'), '2026-04-01T00:00')
  assert.equal(zonedTime(now, 'Asia/Shanghai'), '2026-04-01T08:00')
})

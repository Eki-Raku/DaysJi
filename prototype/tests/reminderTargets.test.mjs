import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(/^\.\/(?:reviewRules|offlineRules|planRules|replica|model)$/.test(name) ? name + '.ts' : name, context)
  },
})
const { destination, review, upcoming } = await import('../src/reminderTargets.ts')
hooks.deregister()

const empty = { entries: [], plans: [], chains: [] }
const pref = {
  due: false, memory: false, month: false, year: false, delivery: '09:00', omitted: [], timeZone: 'Asia/Shanghai',
}
const now = new Date('2026-04-01T08:00:00+08:00')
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

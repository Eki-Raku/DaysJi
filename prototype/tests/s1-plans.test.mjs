import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

globalThis.window = {}
const { outputFiles: [module] } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      export { blank } from './src/journal'
      export { getRows, resolveConflict } from './src/sync'
      export { completionConflict, fresh, hydrate, keyOf, reconcile } from './src/replica'
      export { applyPlanCompletion, applyPlanSkip, buildSavedPlan, completionRecordId, getPlanInterval, previewCompletionInterval } from './src/planRules'
    `,
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
})
const bundled = { exports: {} }
new Function('module', 'exports', module.text)(bundled, bundled.exports)
const {
  blank, getRows, resolveConflict, completionConflict, fresh, hydrate, keyOf, reconcile,
  applyPlanCompletion, applyPlanSkip, buildSavedPlan, completionRecordId, getPlanInterval, previewCompletionInterval,
} = bundled.exports

const planFixture = {
  id: 'filter', title: '换芯', mode: '滚动', unit: '天', n: 90,
  anchor: '2026-01-01', due: '2026-04-01', object: '厨房净水器', action: '换芯',
}
const entry = (id, date, extra = {}) => ({
  id, date, time: '09:00', text: '厨房净水器换了滤芯', object: '厨房净水器', action: '换芯', tags: [], ...extra,
})

test('独立计划从同区、同对象同动作的历史实录得出 94 天，确认后两份副本均为 07-04', async () => {
  const actual = '2026-04-05'
  const plan = { ...planFixture }
  const jan = entry('jan', '2026-01-01', { object: '', action: '' })
  const apr = entry('apr', actual)
  const entries = [jan,
    entry('older', '2025-12-01'),
    entry('other-object', '2026-04-04', { object: '阳台净水器', text: '阳台净水器换了滤芯' }),
    entry('other-action', '2026-04-04', { action: '修漏水', text: '厨房净水器修漏水' }),
    entry('other-scope', '2026-04-04', { private: true }),
    entry('month-only', '2026-03'),
    entry('pending', '2026-04-04', { pending: true }),
    entry('intent', '2026-04-06', { text: '计划下周换芯' }),
    entry('negated', '2026-04-06', { text: '厨房净水器没有更换滤芯' }),
  ]
  assert.equal(previewCompletionInterval(plan, [apr, ...entries], actual), '设定 90 天 · 本次间隔 94 天')

  const start = blank()
  const blocked = entry('blocked', '2026-04-06', { factBlocked: true })
  for (const recordId of ['', apr.id]) {
    const data = { entries: recordId ? [apr, ...entries] : entries, plans: [plan], chains: [] }
    const completed = applyPlanCompletion(data, plan, actual, recordId, 'generated', [...data.entries, blocked])
    assert.deepEqual(completed.plan.completed, [recordId || 'generated'])
    const synced = hydrate(getRows({ ...start, data: completed.data }), start.data, start.pref).data
    for (const copy of [completed.data, synced]) {
      assert.equal(copy.plans[0].due, '2026-07-04')
      const interval = getPlanInterval(copy.plans[0], [...copy.entries, blocked])
      assert.equal(interval.label, '设定 90 天 · 上次间隔 94 天')
      assert.deepEqual(interval.records.map(({ id }) => id), [recordId || 'generated', 'jan', 'older'])
    }
  }
})

for (const operation of ['完成', '跳过']) {
  test(`固定月末计划改本期后，同步重建等价计划时首次${operation}成功`, async () => {
    const start = blank()
    const source = entry('jan', '2026-01-31')
    const prior = entry('prior', '2026-01-31')
    const original = {
      ...planFixture, mode: '固定', unit: '个月', n: 1, anchor: '2026-01-31', due: '2026-02-28',
      clock: '09:00', advance: 0, source: source.id, completed: [prior.id], snooze: '2026-02-28 10:00',
    }
    const confirmed = buildSavedPlan({
      ...original, existing: original, scope: 'current', due: '2026-04-02', isPrivate: false, newId: 'unused',
    })
    const before = { ...start.data, entries: [source, prior], plans: [confirmed] }
    const rows = JSON.parse(JSON.stringify(getRows({ ...start, data: before })))
    const current = hydrate(rows, before, start.pref).data
    assert.notEqual(current.plans[0], confirmed)
    assert.notEqual(current.plans[0].completed, confirmed.completed)
    assert.equal(confirmed.occurrence, '2026-02-28')

    const id = await completionRecordId(confirmed.id, confirmed.occurrence)
    const submit = operation === '完成'
      ? (data) => applyPlanCompletion(data, confirmed, confirmed.due, '', id).data
      : (data) => applyPlanSkip(data, confirmed)
    const result = submit(current)
    assert.equal(result.plans[0].due, '2026-03-31')
    assert.equal(result.plans[0].occurrence, undefined)
    assert.equal(result.plans[0].snooze, undefined)
    assert.deepEqual(result.plans[0].completed, operation === '完成' ? [prior.id, id] : [prior.id])
    assert.deepEqual(result.entries.map((item) => item.id), operation === '完成' ? [id, source.id, prior.id] : [source.id, prior.id])
    assert.throws(() => submit(result), /内容已更新/)
  })
}

for (const [mode, storedDue] of [['一次', '2026-01-31'], ['滚动', '2026-02-28']]) {
  test(`${mode}计划异日完成且结果相同时，冲突成对且可选择任一方`, async () => {
    const start = blank()
    const plan = { ...planFixture, mode, n: 1, unit: '个月', due: '2026-01-31' }
    const id = await completionRecordId(plan.id, plan.due)
    const base = { ...start.data, plans: [plan] }
    const rows = (data, version) => getRows({ ...start, data }).map((row) => ({ ...row, version }))
    const { meta } = await reconcile([], rows(base, 1), fresh(), 'test')
    const local = applyPlanCompletion(base, plan, '2026-01-30', '', id).data
    const remote = applyPlanCompletion(base, plan, '2026-01-31', '', id).data
    const remoteRows = rows(remote, 2)
    const waiting = await reconcile(rows(local, 0), remoteRows, meta, 'test')
    assert.deepEqual(waiting.changes, [])
    assert.deepEqual(waiting.meta.conflicts.map(keyOf).sort(), [`entry/${id}`, 'plan/filter'])
    const retry = await reconcile(waiting.merged, remoteRows, JSON.parse(JSON.stringify(waiting.meta)), 'test')
    const state = { ...start, ...hydrate(retry.merged, local, start.pref), meta: retry.meta }
    for (const conflict of retry.meta.conflicts) {
      const pair = completionConflict(state.meta, state.data, conflict)
      assert.deepEqual([pair.here.date, pair.plan.due, pair.there.date, pair.remote.due],
        ['2026-01-30', storedDue, '2026-01-31', storedDue])
    }
    const conflict = retry.meta.conflicts.find(({ kind }) => kind === 'plan')
    for (const useRemote of [false, true]) {
      const settled = await resolveConflict(state, conflict, useRemote)
      const chosenDate = useRemote ? '2026-01-31' : '2026-01-30'
      assert.deepEqual(settled.meta.conflicts, [])
      assert.deepEqual(settled.data.plans[0].completed, [id])
      assert.deepEqual(settled.data.entries.map(({ date }) => date), [chosenDate])
      assert.equal(settled.data.plans[0].due, storedDue)
      assert.equal(settled.data.plans[0].done, mode === '一次')
      const replay = await reconcile(getRows(settled), remoteRows, settled.meta, 'test')
      assert.deepEqual(replay.meta.conflicts, [])
      assert.deepEqual(replay.changes.map(keyOf), useRemote ? [] : [`entry/${id}`])
    }
    const sameDay = await reconcile(rows(remote, 0), remoteRows, meta, 'test')
    assert.deepEqual(sameDay.meta.conflicts, [])
    assert.deepEqual(sameDay.changes, [])
    const oldEdit = await reconcile(rows(local, 0), rows(remote, 3), sameDay.meta, 'test')
    assert.deepEqual(oldEdit.meta.conflicts.map(keyOf), [`entry/${id}`])
    assert.deepEqual(oldEdit.changes, [])
  })
}

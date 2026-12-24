import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(/^\.\/(?:planRules|model)$/.test(name) ? name + '.ts' : name, context)
  },
})
const { digestRows, milestone, visibleDigestRows } = await import('../src/reviewRules.ts')
hooks.deregister()

const entry = (id, text, extra = {}) => ({
  id, date: '2026-04-05', time: '09:00', object: '河畔路厨房净水器', action: '换芯', tags: [], text, ...extra,
})

test('未发生、失败、待确认与不可见记录先排除，人工选择在自动推荐之前生效', () => {
  const manual = entry('included', '收到滤芯', { periods: { '2026-04': { selected: true } } })
  const omitted = entry('excluded', '河畔路厨房净水器换芯', {
    important: true,
    periods: { '2026-04': { selected: false } },
  })
  const entries = [
    manual,
    omitted,
    ...[
      '90 天后换芯',
      '净水器换芯失败了',
      '打算周五签约，后来没签',
      '下个月可能搬家',
      '净水器换芯，结果没成功',
      '没去看房，先等等',
    ].map((text, index) => entry(String(index), text, { important: true, periods: manual.periods })),
    ...['hidden', 'private', 'pending'].map((key) => entry(key, '河畔路厨房净水器换芯', {
      [key]: true,
      periods: manual.periods,
    })),
  ]
  const rows = digestRows(entries, '2026-04', '2026-04-30', [], false)
  assert.deepEqual(rows.map(({ entry }) => entry.id), ['included', 'excluded'])
  assert.deepEqual(rows.filter(({ selected }) => selected).map(({ reason }) => reason), ['手动补选'])
  assert.equal(milestone(manual), '')
  assert.equal(milestone(entry('done', '给厨房净水器换了滤芯，90 天后换芯')), '完成节点')
  assert.equal(milestone(entry('failure', '净水器换芯失败了')), '')
})

test('本期移除的完成节点不再占用其他候选的推荐名额，其他期间独立', () => {
  const rows = [
    entry('new', '河畔路厨房净水器换芯', {date:'2026-04-24', periods:{'2026-04':{ selected:false }}}),
    entry('prior', '河畔路厨房净水器换芯', {date:'2026-04-02'}),
  ]
  const pick = period => digestRows(rows, period, '2026-04-30', [], false).filter(r => r.selected).map(r => r.entry.id)
  assert.deepEqual(pick('2026-04'), ['prior'])
  assert.deepEqual(pick('2026'), ['new'])
})

test('解锁后分区选取再按日期汇排，私密项不挤掉普通摘录', () => {
  const a = entry('public', '看了一本书')
  const b = entry('private', a.text, { private: true, time: '11:00' })
  for (const period of ['2026-04', '2026']) {
    const rows = (open) => visibleDigestRows([a, b], period, '2026-04-30', [], open)
      .filter(row => row.selected).map(row => row.entry.id)
    assert.deepEqual(rows(false), [a.id])
    assert.deepEqual(rows(true), [b.id, a.id])
    assert.deepEqual(rows(false), [a.id])
  }
})

test('仅年月排在同月已知日期之后，普通与混合月报顺序一致', () => {
  const input = [
    entry('month', '收到了新相机', { date: '2026-04', time: '23:00' }),
    entry('day', '拍了玉兰花', { date: '2026-04-10', time: '08:00' }),
    entry('private', '整理了相册', { date: '2026-04-10', time: '10:00', private: true }),
  ]
  const ids = open => visibleDigestRows(input, '2026-04', '2026-04-30', [], open).map(r => r.entry.id)
  assert.deepEqual(ids(false), ['day', 'month'])
  assert.deepEqual(ids(true), ['private', 'day', 'month'])
})

import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import test from 'node:test'

const bundle = await build({
  stdin: {
    contents:
      "export { timelineMatches, digestRows, foldDigestRows, applyChainChanges } from './src/Browse'; export { objectChanges, applyObjectChanges } from './src/Objects'",
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
  loader: { '.css': 'empty', '.svg': 'text' },
  // The search and digest rules can be exercised without parsing the app logo in Node.
  plugins: [{
    name: 'omit-browser-artwork',
    setup(builder) {
      builder.onLoad({ filter: /[\\/]Brand\.tsx$/ }, () => ({ contents: 'export const Brand = () => null' }))
    },
  }],
})
globalThis.window = { matchMedia: () => ({ matches: true }) }
const { timelineMatches, digestRows, foldDigestRows, applyChainChanges, objectChanges, applyObjectChanges } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
delete globalThis.window

const entry = (id, date, extra = {}) => ({
  id,
  date,
  text: id,
  time: '',
  object: '',
  tags: [],
  action: '',
  ...extra,
})
const plan = (id, object, extra = {}) => ({ id, object, title: id, due: '2026-02-01', ...extra })

test('时间线维度取交集，同组取并集，具体日期范围含首尾且不补齐年月', () => {
  const records = [
    entry('A', '2026-01-12', { tags: ['维护'], object: '新家净水器', action: '换芯' }),
    entry('B', '2026-01-13', { tags: ['家事'], object: '爸妈家净水器、其他', action: '换芯' }),
    entry('C', '2026-01-13', { tags: ['家事'], object: '新家净水器', action: '安装' }),
    entry('D', '2026-01', { tags: ['家事'], object: '新家净水器', action: '换芯' }),
    entry('E', '待定', { tags: ['家事'], object: '新家净水器', action: '换芯' }),
  ]
  const filters = {
    day: '',
    year: '2026',
    month: '2026-01',
    start: '2026-01-12',
    end: '2026-01-13',
    q: '净水器',
    selected: ['0-维护', '0-家事', '1-新家净水器', '1-爸妈家净水器', '2-换芯'],
    important: false,
  }
  const matching = (criteria) => records.filter((item) => timelineMatches(item, criteria)).map(({ id }) => id)
  assert.deepEqual(matching(filters), ['A', 'B'])
  assert.deepEqual(matching({ ...filters, start: '', end: '' }), ['A', 'B', 'D'])
  assert.deepEqual(matching({ ...filters, day: '2026-01-13' }), ['B'])
  assert.deepEqual(matching({ ...filters, start: '2026-01-14' }), [])
})

test('拆分对象按显式选择更新记录和计划的准确对象，普通与私密区隔离', () => {
  const data = {
    entries: [
      entry('record', '2026-01-01', { object: '净水器、柜子' }),
      entry('same-name', '2026-01-02', { object: '净水器' }),
      entry('tag-only', '2026-01-02', { tags: ['净水器'] }),
      entry('record', '2026-01-03', { object: '净水器、柜子', private: true }),
    ],
    plans: [plan('record', '净水器'), plan('record', '净水器', { private: true })],
    chains: [],
  }
  const rows = objectChanges(data, '净水器', false)
  assert.deepEqual(
    rows.map(({ kind, id }) => [kind, id]),
    [
      ['entries', 'record'],
      ['entries', 'same-name'],
      ['plans', 'record'],
    ],
  )
  const preview = {
    mode: '区分同名',
    source: '净水器',
    target: '新家净水器',
    rows,
    selected: ['entries/record', 'plans/record'],
  }
  const changed = applyObjectChanges(data, preview, false)
  assert.deepEqual(
    changed.entries.map(({ object }) => object),
    ['新家净水器、柜子', '净水器', '', '净水器、柜子'],
  )
  assert.deepEqual(
    changed.plans.map(({ object }) => object),
    ['新家净水器', '净水器'],
  )
  assert.equal(changed.plans[0].due, data.plans[0].due)
  assert.deepEqual(
    applyObjectChanges(
      changed,
      {
        mode: '合并',
        source: '净水器',
        target: '新家净水器',
        rows: objectChanges(changed, '净水器', false),
        selected: ['entries/same-name'],
      },
      false,
    ).entries.map(({ object }) => object),
    ['新家净水器、柜子', '新家净水器', '', '净水器、柜子'],
  )
  assert.throws(() => applyObjectChanges(changed, preview, false), /重新预览/)
})

test('事件链批量变更和撤销只改涉及的链，已变更的链或记录无法被旧撤销覆盖', () => {
  const home = { id: 'home', name: '安家', ids: ['A', 'C'] }
  const purifier = { id: 'device', name: '换芯', ids: ['C', 'E'] }
  const secret = { ...home, private: true }
  const data = {
    entries: ['A', 'C', 'E'].map((id) => entry(id, '2026-01-01')),
    plans: [plan('reminder', '厨房')],
    chains: [home, purifier, secret],
  }
  const after = { ...home, ids: ['A'], manual: true }
  const changes = [{ before: home, after }, { after: { id: 'new', name: '新链', ids: ['C'], manual: true } }]
  const changed = applyChainChanges(data, changes, false)
  assert.deepEqual(
    changed.chains.map((chain) => chain.ids),
    [['A'], ['C', 'E'], ['A', 'C'], ['C']],
  )
  assert.equal(changed.entries, data.entries)
  assert.equal(changed.plans, data.plans)
  assert.deepEqual(applyChainChanges(changed, changes, false, true), data)
  assert.throws(
    () =>
      applyChainChanges(
        { ...changed, entries: changed.entries.filter(({ id }) => id !== 'C') },
        changes,
        false,
        true,
      ),
    /已更新/,
  )
  assert.throws(
    () =>
      applyChainChanges(
        { ...changed, chains: [{ ...after, name: '新版本' }, ...changed.chains.slice(1)] },
        changes,
        false,
        true,
      ),
    /已更新/,
  )
})

test('事件链合并和撤销还原来源、目标及重复节点，隐藏保留原文引用', () => {
  const from = { id: 'offline:0:家', name: '旧链', ids: ['A', 'C'] }
  const target = { id: 'target', name: '目标链', ids: ['C'] }
  const data = { entries: ['A', 'C'].map((id) => entry(id, '2026-01-01')), plans: [], chains: [from, target] }
  const merged = [
    { before: from, after: { ...from, ids: [], manual: true, frozen: true, hidden: true } },
    { before: target, after: { ...target, ids: ['C', 'A'], manual: true } },
  ]
  const changed = applyChainChanges(data, merged, false)
  assert.deepEqual(changed.chains[1].ids, ['C', 'A'])
  assert.deepEqual(applyChainChanges(changed, merged, false, true), data)
  const hidden = [{ before: from, after: { ...from, hidden: true } }]
  assert.deepEqual(applyChainChanges(data, hidden, false).chains[0].ids, from.ids)
})

test('大事记按区域和资格先过滤，按期间保留人工修订，重复描述可分别核对', () => {
  const rows = [
    entry('start', '2025-01-03', { text: '去看了新房', important: true }),
    entry('milestone', '2025-02', {
      text: '签下新房合同',
      periods: { 2025: { selected: false }, '2025-02': { selected: true, title: '签约' } },
    }),
    entry('completion', '2025-02-05', { text: '终于装好了' }),
    entry('duplicate', '2025-02-02', { text: '终于装好了', important: true }),
    entry('negative', '2025-02-08', {
      text: '本来打算周五签约，后来没签',
      important: true,
      periods: { 2025: { selected: true } },
    }),
    entry('negative-viewing', '2025-02-08', { text: '没去看房', important: true }),
    entry('hidden', '2025-02-12', { hidden: true, important: true }),
    entry('vault', '2025-02-11', { private: true, important: true }),
    entry('pending', '2025-02-13', { pending: true, important: true }),
    entry('unknown', '待定', { important: true }),
  ]
  const month = digestRows(rows, '2025-02', '2026-01-01', [], false)
  assert.deepEqual(
    month.map(({ entry }) => entry.id),
    ['completion', 'duplicate', 'milestone'],
  )
  assert.equal(month.at(-1).entry.periods['2025-02'].title, '签约')
  assert.deepEqual(
    foldDigestRows(month.filter(({ selected }) => selected)).map((group) =>
      group.map(({ entry }) => entry.id),
    ),
    [['duplicate', 'completion'], ['milestone']],
  )
  assert.deepEqual(
    digestRows(rows, '2025', '2026-01-01', [], false)
      .filter(({ selected }) => selected)
      .map(({ entry }) => entry.id),
    ['completion', 'duplicate', 'start'],
  )
  assert.deepEqual(
    digestRows(rows, '2025', '2026-01-01', ['2025-completion', '2025-milestone'], false)
      .filter(({ selected }) => selected)
      .map(({ entry }) => entry.id),
    ['duplicate', 'start'],
  )
  assert.deepEqual(
    digestRows(rows, '2025', '2026-01-01', [], true).map(({ entry }) => entry.id),
    ['vault'],
  )
})

test('未分类与显式日常、只有对象的记录按同一显示规则检索', () => {
  const data = [entry('plain', '2026-01-01'), entry('object', '2026-01-01', { object: '自行车' }),
    entry('tag', '2026-01-01', { tags: ['日常'] })]
  const ids = (q, selected = []) => data.filter(e => timelineMatches(e, { q, selected })).map(e => e.id)
  assert.deepEqual(ids('未分类'), ['plain'])
  assert.deepEqual(ids('', ['0-未分类']), ['plain'])
  assert.deepEqual(ids('日常'), ['tag'])
  assert.deepEqual(ids('自行车'), ['object'])
})

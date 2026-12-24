import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

// 生产代码使用 Vite 无扩展名导入，本测试只为该导入提供 Node 的 .ts 路径。
const rulesUrl = new URL('../src/offlineRules.ts', import.meta.url)
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (['./reviewRules', './planRules', './model'].includes(specifier)) {
      return nextResolve(specifier + '.ts', context)
    }
    return nextResolve(specifier, context)
  },
})
const { reminders, inferFields, organize, pruneEmptyTopics } = await import(rulesUrl.href)
hooks.deregister()
const { add, nextDue } = await import('../src/model.ts')

const empty = { entries: [], plans: [], chains: [] }
const off = { due: false, memory: false, month: false, year: false, delivery: '09:00', omitted: [] }
const local = (day, time = '09:00') => new Date(`${day}T${time}:00`)
const schedule = (data, pref, now) => reminders({ ...empty, ...data }, { ...off, ...pref }, now)
const times = (items) => items.map(({ at }) => at)

function plan(id, due, extra = {}) {
  return {
    id,
    due,
    title: '不出现在桥中的标题',
    mode: '一次',
    n: 1,
    unit: '天',
    anchor: due,
    object: '',
    action: '',
    ...extra,
  }
}

function entry(id, date, text = '', extra = {}) {
  return { id, date, time: '10:00', text, object: '', tags: [], action: '', ...extra }
}

test('计划按当地日历提前，以计划时钟或偏好时间投递，每个未完成计划只保留当前期', () => {
  const plans = [
    plan('含标题的标识', '2026-03-09', { advance: 1, clock: '08:30' }),
    plan('fixed', '2026-03-09', { mode: '固定', n: 1, unit: '天' }),
    plan('rolling', '2026-03-10', { mode: '滚动', n: 90, completed: ['earlier'] }),
    plan('overdue', '2026-03-06', { mode: '固定', n: 1 }),
    plan('advance-passed', '2026-03-08', { advance: 1, clock: '09:00' }),
    plan('done', '2026-03-10', { done: true }),
    plan('private', '2026-03-10', { private: true }),
    plan('sourced-private', '2026-03-10', { source: 'vault' }),
    plan('sourced-hidden', '2026-03-11', { source: 'hidden' }),
    plan('invalid-day', '2026-02-30', {}),
    plan('invalid-advance', '2026-03-10', { advance: -1 }),
    plan('invalid-time', '2026-03-10', { clock: '24:00' }),
  ]
  const entries = [
    entry('vault', '2024-03-01', '', { private: true }),
    entry('hidden', '2024-03-01', '', { hidden: true }),
  ]
  const now = local('2026-03-07')
  const before = structuredClone({ plans, entries })
  const result = schedule({ plans, entries }, { due: true }, now)
  assert.deepEqual(times(result), [
    +local('2026-03-08', '08:30'),
    +local('2026-03-09'),
    +local('2026-03-10'),
    +local('2026-03-11'),
  ])
  assert.ok(
    result.every(
      (item) => JSON.stringify(Object.keys(item)) === '["id","at"]' && /^[a-z0-9]+$/.test(item.id),
    ),
  )
  assert.deepEqual({ plans, entries }, before)
  assert.deepEqual(schedule({ plans, entries }, {}, now), [])
})

test('稍后提醒覆盖提前量和时钟，支持完整当地时间与绝对时间，过期或年不明时停止', () => {
  const plans = [
    plan('later', '2026-12-31', { advance: 7, clock: '15:30', snooze: '2027-01-01 09:00' }),
    plan('instant', '2026-12-31', { snooze: '2026-12-31T23:58:10.123-03:00' }),
    plan('instant-z', '2026-12-31', { snooze: '2026-12-31T23:58:10.123Z' }),
    plan('ancient', '2027-01-03', { snooze: '2025-12-31 13:00' }),
    plan('expired', '2027-01-03', { snooze: '2026-12-30 09:00' }),
    plan('at-now', '2027-01-03', { snooze: '2026-12-31 09:00' }),
    plan('yearless', '2027-01-03', { snooze: '12/31 10:00' }),
    plan('impossible', '2027-01-03', { snooze: '2027-02-29 10:00' }),
  ]
  assert.deepEqual(
    times(schedule({ plans }, { due: true }, local('2026-12-31'))),
    [+local('2027-01-01'), +new Date(plans[1].snooze), +new Date(plans[2].snooze)].sort((a, b) => a - b),
  )
})

test('往年今日按公历同月日，只保留每个日期最近的未来提醒', () => {
  const entries = [
    entry('leap', '2096-02-29'),
    entry('leap-again', '2092-02-29'),
    entry('today', '2100-02-28', '', { time: '07:00' }),
    entry('later-today', '2100-02-28', '', { time: '10:00' }),
    entry('tomorrow', '2100-03-01'),
    entry('hidden', '2099-03-01', '', { hidden: true }),
    entry('private', '2099-03-02', '', { private: true }),
    entry('invalid', '2099-02-29'),
    entry('pending', '2099-03-03', '', { pending: true }),
    entry('month-only', '2099-02'),
  ]
  const now = local('2100-02-28')
  assert.deepEqual(times(schedule({ entries }, { memory: true }, now)), [
    +local('2101-02-28'),
    +local('2104-02-29'),
  ])
  const oldEvents = [entry('one', '2025-04-20'), entry('two', '2026-04-20')]
  assert.deepEqual(times(schedule({ entries: oldEvents }, { memory: true }, local('2027-04-20', '08:59'))), [
    +local('2027-04-20'),
  ])
  assert.deepEqual(times(schedule({ entries: oldEvents }, { memory: true }, local('2027-04-20'))), [
    +local('2028-04-20'),
  ])
})

test('上月上年按当期选择投递，回顾同日合并，到期独立', () => {
  const entries = [
    entry('recent', '2026-12-31'),
    entry('old', '2026-12-01'),
    entry('anniversary', '2026-01-01'),
  ]
  const plans = [plan('due', '2027-01-01')]
  const all = { due: true, memory: true, month: true, year: true }
  const now = local('2027-01-01', '08:00')
  const result = schedule({ entries, plans }, all, now)
  assert.equal(result.filter(({ at }) => at === +local('2027-01-01')).length, 2)
  assert.equal(new Set(result.map(({ id }) => id)).size, result.length)
  const omitted = ['2026-12-recent', '2026-recent']
  assert.deepEqual(schedule({ entries }, { month: true, year: true, omitted }, now), [])
  assert.deepEqual(times(schedule({ entries }, { month: true, omitted: [...omitted, '2026-12-old'] }, now)), [
    +local('2027-01-01'),
  ])
  assert.deepEqual(schedule({ entries }, { month: true, year: true }, local('2027-01-01')), [])
  assert.deepEqual(
    schedule(
      {
        entries: [
          entry('hidden', '2026-12-01', '', { hidden: true }),
          entry('private', '2026-12-02', '', { private: true }),
          entry('pending', '2026-12-03', '', { pending: true }),
        ],
      },
      { month: true, year: true },
      now,
    ),
    [],
  )
  const monthOnly = [entry('month-only', '2026-12')]
  assert.deepEqual(times(schedule({ entries: monthOnly }, { month: true, year: true }, now)), [
    +local('2027-01-01'),
  ])
  assert.deepEqual(schedule({ entries: monthOnly }, { memory: true }, now), [])
  assert.deepEqual(times(schedule({ entries }, { month: true, year: true }, local('2026-12-31', '11:00'))), [
    +local('2027-01-01'),
  ])
})

test('桥接容量为 48，先保留最近的到期，再填入最近的回顾', () => {
  const now = local('2027-01-01', '08:00')
  const plans = Array.from({ length: 50 }, (_, i) => plan(`plan-${i}`, add('2027-01-02', i))).reverse()
  const entries = [entry('earlier-review', '2026-01-01'), entry('later-review', '2026-01-02')]
  const pref = { due: true, memory: true }
  const expected = plans
    .toReversed()
    .slice(0, 48)
    .map(({ due }) => +local(due))
  assert.deepEqual(times(schedule({ plans, entries }, pref, now)), expected)
  assert.deepEqual(times(schedule({ plans: plans.slice(-47), entries }, pref, now)), [
    +local('2027-01-01'),
    ...expected.slice(0, 47),
  ])
})

const examples = [
  entry('A', '2025-03-16', '和小林去看了河畔路的房子'),
  entry('B', '2025-04-20', '签下河畔路那套房子了'),
  entry('C', '2025-08-09', '河畔路新家装好了厨房净水器'),
  entry('D', '2026-03-16', '帮爸妈家的净水器换芯'),
  entry('E', '2026-04-20', '河畔路厨房净水器第一次换芯'),
]

function saveNew(data, item) {
  const next = {
    ...item,
    ...inferFields(
      item.text,
      data.entries.filter((old) => !!old.private === !!item.private),
    ),
  }
  return organize({ ...data, entries: [next, ...data.entries] }, next)
}

test('五条房子样例按对象入链，安装记录同时属于安家和设备，爸妈家的设备只做分类', () => {
  const data = examples.reduce(saveNew, empty)
  assert.deepEqual(
    data.chains.map(({ name, ids }) => ({ name, ids })),
    [
      { name: '河畔路安家', ids: ['A', 'B', 'C'] },
      { name: '河畔路厨房净水器', ids: ['C', 'E'] },
    ],
  )
  assert.deepEqual(
    data.entries.filter(({ tags }) => tags.includes('净水器')).map(({ id }) => id),
    ['E', 'D', 'C'],
  )
  assert.equal(data.entries.find(({ id }) => id === 'D').object, '')
  assert.deepEqual(
    data.entries.filter(({ text }) => text.includes('净水器')).map(({ id }) => id).sort(),
    ['C', 'D', 'E'],
  )
  assert.deepEqual(
    data.entries.filter(({ object, action }) => object === '河畔路厨房净水器' && action === '换芯').map(({ id }) => id),
    ['E'],
  )
  assert.deepEqual(data.entries.map(({ action }) => action).reverse(), ['看房', '签约', '安装', '换芯', '换芯'])
  assert.deepEqual(data.plans, [])
})

test('否定、尚未发生与不同所有人可保留分类，未写地点或有歧义时不猜对象', () => {
  const data = examples.reduce(saveNew, empty)
  for (const text of [
    '本来打算周五签约，后来没签',
    '河畔路厨房净水器还没换芯',
    '小林家的净水器换芯',
    '帮朋友修了河畔路厨房净水器',
    '给朋友河畔路厨房净水器换芯',
    '厨房净水器换芯',
    '准备搬进河畔路的房子',
    '看了河畔路的房子，又看了江南路的房子',
  ]) {
    const fields = inferFields(text, data.entries)
    assert.equal(fields.object, '', text)
    assert.ok(fields.tags.length, text)
    assert.equal(saveNew(data, entry('new', '2026-04-21', text)).chains, data.chains, text)
  }
  assert.equal(inferFields('江南路厨房净水器换芯', data.entries).object, '江南路厨房净水器')
  assert.equal(inferFields('签下河畔路那套房子了；下午去店里看净水器', data.entries).object, '河畔路的家')
  assert.equal(inferFields('河畔路新家的厨房装好了净水器', data.entries).object, '河畔路厨房净水器')
  assert.equal(inferFields('早上在公园跑步', data.entries).object, '')
  const typed = entry('personal', '2026-01-03', '写完了《旧书店》', { object: '旧书店', tags: ['阅读'] })
  assert.deepEqual(inferFields('今天又想起《旧书店》', [typed]), {
    object: '旧书店',
    tags: ['阅读'],
    action: '',
  })
  assert.deepEqual(inferFields('今天又想起《旧书店》', [{ ...typed, private: true }]), {
    object: '',
    tags: [],
    action: '',
  })
})

test('动作取自已经发生的原文，收货与修漏水分别归类', () => {
  for (const [text, action] of [
    ['河畔路厨房净水器换了滤芯，90 天后再换', '换芯'],
    ['收到滤芯，打算下个月换芯', '收货'],
    ['净水器接头修好了漏水', '修漏水'],
    ['净水器换芯失败了', ''],
    ['90 天后换芯', ''],
    ['预约了净水器换芯', ''],
  ]) assert.equal(inferFields(text, []).action, action, text)
  assert.equal(inferFields('河畔路厨房净水器换了滤芯，打算 90 天后再换', []).object, '河畔路厨房净水器')
})

test('只处理新记录，尊重隐藏链、人工改名与移出，普通区和私密区独立', () => {
  const data = examples.reduce(saveNew, empty)
  const [home, filter] = data.chains
  const manual = { id: 'manual', name: '我选的事件', ids: ['B', 'D'] }
  const edited = {
    ...data,
    chains: [{ ...home, name: '我改的名字', ids: ['A', 'B'] }, { ...filter, hidden: true }, manual],
  }
  const again = saveNew(edited, entry('F', '2026-04-21', '搬进河畔路的房子了'))
  assert.deepEqual(again.chains[0], { ...edited.chains[0], ids: ['A', 'B', 'F'] })
  assert.equal(again.chains[1], edited.chains[1])
  assert.equal(again.chains[2], manual)
  assert.equal(organize(again, again.entries[0]), again)
  assert.equal(organize(again, entry('missing', '2026-04-21', '河畔路厨房净水器换芯')), again)
  assert.equal(saveNew(again, entry('G', '2026-04-22', '河畔路厨房净水器换芯')).chains, again.chains)
  const vault = saveNew(again, entry('H', '2026-04-22', '河畔路厨房净水器换芯', { private: true }))
  assert.equal(vault.chains, again.chains)
  const nextVault = saveNew(vault, entry('I', '2026-04-24', '河畔路厨房净水器换芯', { private: true }))
  assert.deepEqual(nextVault.chains.slice(0, 3), again.chains)
  assert.deepEqual(nextVault.chains.at(-1).ids, ['H', 'I'])
  assert.equal(nextVault.chains.at(-1).private, true)
})

test('已隐藏或人工整理过的同对象链不会被自动追加或重建', () => {
  const a = { ...examples[0], ...inferFields(examples[0].text, []) }
  const manual = { id: 'historical-chain', name: '用户起的名字', ids: ['A'], hidden: true }
  const data = { ...empty, entries: [a], chains: [manual] }
  assert.equal(saveNew(data, examples[1]).chains, data.chains)
  const visible = { ...data, chains: [{ ...manual, hidden: false }] }
  assert.equal(saveNew(visible, examples[1]).chains, visible.chains)
  assert.equal(saveNew({ ...empty, entries: [{ ...a, hidden: true }] }, examples[1]).chains, empty.chains)
  assert.equal(saveNew({ ...empty, entries: [a] }, { ...examples[1], pending: true }).chains, empty.chains)
})

test('既有 nextDue 固定期始终从原锚点计算，短月和闰年后恢复原日号', () => {
  const fixed = plan('fixed', '2026-01-31', { mode: '固定', unit: '个月' })
  assert.equal(nextDue(fixed, '2026-02-03'), '2026-02-28')
  assert.equal(nextDue({ ...fixed, due: '2026-02-28' }, '2026-02-24'), '2026-03-31')
  const leap = plan('leap', '2027-02-28', { mode: '固定', unit: '年', anchor: '2024-02-29' })
  assert.equal(nextDue(leap, '2027-03-01'), '2028-02-29')
  assert.equal(nextDue({ ...fixed, due: '2026-04-25' }, '2026-04-27'), '2026-04-30')
})

test('既有 nextDue 滚动 90 天以实际完成日为第 0 天，一次性计划不延展', () => {
  const due = plan('filter', '2026-04-01', { mode: '滚动', n: 90, anchor: '2026-01-01' })
  assert.equal(add(due.anchor, 90), due.due)
  assert.equal(nextDue(due, '2026-04-05'), '2026-07-04')
  assert.equal(nextDue({ ...due, mode: '一次' }, '2026-04-05'), '2026-04-01')
})

test('最后一条移入私密区时不残留普通链、地点和封面，保留手建的空链', () => {
  const id = 'offline:0:桥南路的家'
  const manual = { id:'manual', name:'读书', ids:[], manual:true }
  const cleaned = pruneEmptyTopics({ ...empty,
    entries:[{id:'last',private:true}],
    chains:[{id,ids:['last'],name:'桥南路安家'},manual],
    reviewCovers:[{id:'cover',target:id,kind:'chain',icon:null}],
  })
  assert.deepEqual(cleaned.chains,[manual])
  assert.equal(JSON.stringify(cleaned).includes('桥南路'),false)
})

import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { build } from 'esbuild'

const bundle = await build({
  stdin: {
    contents: `
      import { createElement } from 'react'
      import { renderToStaticMarkup } from 'react-dom/server'
      import { Store } from './src/store'
      import { Suggestion } from './src/AiService'
      export { suggestion, prompt } from './src/provider'
      export { suggestionsFor, derivedChains } from './src/insights'
      export function showSuggestions(journal, item) {
        return renderToStaticMarkup(createElement(Store.Provider, { value: { journal } },
          createElement(Suggestion, { item })))
      }
    `,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
  loader: { '.css': 'empty', '.svg': 'text' },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(process.cwd() + '/package.json')" },
})
globalThis.window = { matchMedia: () => ({ matches: true }) }
const { suggestion, prompt, suggestionsFor, derivedChains, showSuggestions } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
delete globalThis.window

const text = '昨天和林晓在河畔书店取了相机'
const record = {
  id: 'record', date: '2020-02-02', text, tags: [], time: '09:00', object: '', action: '',
  icon: 'camera', aiReferenceDate: '2026-12-24', writtenAt: '2026-12-24T23:55:00+08:00',
}
const reply = {
  evidence: text, summary: text, tags: ['相机'], object: '相机', action: '取了', state: 'fact',
  people: ['林晓'], places: ['河畔书店'], objects: ['相机'], eventTime: '昨天',
}
const generate = (raw = reply, entry = record) => suggestion(JSON.stringify(raw), entry)

test('自选渠道保留分类、原文与录入参照，解析不依赖发生日或当前时区', () => {
  const originalZone = process.env.TZ
  try {
    const input = Object.freeze({ ...record, writtenAt: '2026-12-25T07:55:00Z' })
    for (const zone of ['Asia/Taipei', 'Pacific/Honolulu']) {
      process.env.TZ = zone
      const result = generate(reply, input)
      assert.deepEqual(result.people, ['林晓'])
      assert.deepEqual(result.places, ['河畔书店'])
      assert.deepEqual(result.objects, ['相机'])
      assert.equal(result.evidence, text)
      assert.deepEqual(result.eventTime, { text: '昨天', date: '2026-12-23' })
      assert.equal(input.date, '2020-02-02')
      assert.equal(input.icon, 'camera')
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  }
})

test('两渠道共有日历算例，保持精度并拒绝补造具体日期', () => {
  const cases = [
    ['昨天上午 9 点', { aiReferenceDate: '2026-12-24' }, '2026-12-23'],
    ['上周五', { aiReferenceDate: '2026-12-24' }, '2026-12-18'],
    ['明年 3 月', { aiReferenceDate: '2026-12-24' }, '2027-03'],
    ['90 天后', { aiReferenceDate: '2026-01-01' }, '2026-04-01'],
    ['一个月后', { aiReferenceDate: '2024-01-31' }, '2024-02-29'],
    ['昨天', { writtenAt: '2026-12-24T00:02:00+08:00' }, '2026-12-23'],
    ['昨天', { date: '2026-12-24' }],
    ['2026-04-05', {}, '2026-04-05'],
    ['2026年2月29日', {}],
    ['2026年13月', {}],
  ]
  for (const [eventTime, extra, date] of cases) {
    const text = eventTime + '取相机'
    const raw = { tags: [], object: '', action: '取', summary: text, state: 'pending', evidence: text, eventTime }
    const entry = { ...record, aiReferenceDate: undefined, writtenAt: undefined, text, ...extra }
    assert.deepEqual(generate(raw, entry).eventTime, { text: eventTime, ...(date && { date }) })
  }
})

test('字段必须出现在同一段引用中，模型不能提供换算日期或把计划当事实', () => {
  const original = { ...record, text: text + '。陈云记下周一。' }
  for (const extra of [
    { people: ['陈云'] }, { places: ['公园'] }, { objects: ['手机'] },
    { eventTime: '下周一' }, { eventTime: { text: '昨天', date: '2020-01-01' } },
  ]) {
    assert.throws(() => generate({ ...reply, ...extra, state: 'pending' }, original), /原文依据/)
  }
  const future = '90 天后换芯'
  assert.throws(() => generate({
    ...reply, people: [], places: [], objects: [], tags: [], object: '', action: '换芯',
    eventTime: '90 天后', evidence: future, summary: future,
  }, { ...record, text: future }), /原文状态/)
  assert.throws(() => generate(reply, { ...record, private: true }), /普通文字/)
})

test('详情通过现有入口同时呈现双渠道，原文失效或转私密即撤下结果', () => {
  const personal = generate()
  const account = { ...personal, version: 2 }
  const journal = {
    data: { entries: [record], chains: [] },
    providers: { results: [personal] },
    meta: { results: [account] },
  }
  assert.deepEqual(suggestionsFor(journal, record.id).map(({ source }) => source), ['account', 'personal'])
  const html = showSuggestions(journal, personal)
  for (const label of ['AI 整理 · 自选渠道', 'AI 整理 · 账号云端整理', '人物 · 林晓',
    '地点 · 河畔书店', '物品 · 相机', '事件时间 · 昨天 · 2026-12-23', '原文依据「' + text + '」']) {
    assert.ok(html.includes(label), label)
  }
  for (const entry of [{ ...record, text: '原文已更新' }, { ...record, private: true }, { ...record, ignored: true }]) {
    assert.equal(showSuggestions({ ...journal, data: { entries: [entry] } }, personal), '')
  }
})

test('提取的物品可形成建议链，人工链优先且待确认结果不成链', () => {
  const second = { ...record, id: 'second', date: '2020-02-03' }
  const journal = {
    data: { entries: [record, second], chains: [] },
    providers: { results: [generate({ ...reply, object: '' }), generate({ ...reply, object: '' }, second)] },
  }
  assert.deepEqual(derivedChains(journal), [{ id: 'ai:相机', name: '相机', ids: ['record', 'second'] }])
  const manual = { id: 'manual', name: '相机', ids: ['record', 'second'], manual: true }
  assert.deepEqual(derivedChains({ ...journal, data: { ...journal.data, chains: [manual] } }), [])
  const [first, other] = journal.providers.results
  assert.deepEqual(derivedChains({ ...journal, providers: { results: [{ ...first, state: 'pending' }, other] } }), [])
})

test('Android 和 iOS 自选提取指令约定相同字段，照片仍用单独指令', async () => {
  const files = [
    '../../android/app/src/main/java/cn/daysji/android/Inference.kt',
    '../../ios/DaysJi/Inference.swift',
  ]
  for (const file of files) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8')
    assert.match(source, /people（人物）、places（地点）、objects（物品）/)
    assert.match(source, /eventTime（主要事项的完整原文时间表达）/)
    assert.match(source, /不要换算日期/)
    assert.match(source, /你负责识读纸质笔记/)
    assert.match(source, /完整识读整页，按纸面阅读顺序输出/)
  }
})

test('ISO 日期紧接时间仍可定位，电话和长数字仍遮挡', () => {
  for (const [prefix, expected] of [['10','10'],['13812345678','█']])
    assert.equal(prompt({ ...record, text:prefix + ' 2026-04-05 09:00' }), expected + ' 2026-04-05 09:00')
  assert.equal(prompt({ ...record, text:'链接 https://example.test/2026-04-05' }), '链接 █')
  assert.equal(prompt({ ...record, text:'日期 2026-04-05 09:00，电话 138 1234 5678，编号 123456789012' }),
    '日期 2026-04-05 09:00，电话 █，编号 █')
})

test('保存同一渠道和改名不撤回授权、不丢队列，换渠道、地址、密钥或模型必须重新授权', async () => {
  const { selectProvider } = await import('../src/provider.ts')
  const active = { id: 'a', name: '渠道', base: 'https://model.invalid/v1', key: 'fixture', model: 'vision' }
  const state = { active: 'a', items: [active], allowed: true, queue: ['pending'], results: [reply] }
  assert.equal(selectProvider(state, { ...active }), state)
  const renamed = selectProvider(state, { ...active, name: '新名称' })
  assert.equal(renamed.allowed, true)
  assert.deepEqual(renamed.queue, ['pending'])
  assert.equal(renamed.items[0].name, '新名称')
  for (const change of [{ id: 'b' }, { key: 'new' }, { base: 'https://other.invalid/v1' }, { model: 'new' }]) {
    const selected = selectProvider(state, { ...active, ...change })
    assert.equal(selected.allowed, false)
    assert.deepEqual(selected.queue, [])
    assert.equal(selected.results, state.results)
  }
  assert.equal(selectProvider({ ...state, allowed: false }, active).allowed, false)
})

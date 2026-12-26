import assert from 'node:assert/strict'
import test from 'node:test'
import { splitBook, reuseBlocks, restoreBook } from '../src/blocks.ts'
import { draftEntry, createBlankDraft, reviewDisclosure } from '../src/ocrDraft.ts'

test('跨账号记录、私密草稿、版本和转移引用分块后按原顺序读回', () => {
  const entries = Array.from({ length: 1300 }, (_, i) => ({ id: String(i), text: '新行\\n😀"\\\\' + i, zero: 0 }))
  const book = {
    byOwner: { local: { data: { entries }, drafts: [entries[0]], importDraft: '敏感', transferTargets: { a: 'b' } } },
    shelves: { user: { data: { entries }, meta: { versions: Object.fromEntries(entries.map(e => [e.id, { version: 1 }])) } } },
    other: undefined, empty: [], missing: null,
  }
  const parts = splitBook(book)
  assert.equal(restoreBook(null, parts), JSON.stringify(book))
  assert.equal(restoreBook('v1'), 'v1')
  assert.throws(() => restoreBook('{}', []))
  const changed = { ...book, byOwner: {} }
  const delta = reuseBlocks(splitBook(changed), parts)
  assert.equal(delta.map(v => typeof v === 'number' ? parts[v] : v).join(''), JSON.stringify(changed))
})

test('一万条长记录修改一条后重用加密分块，桥接字节数低于原库 5%', () => {
  const entries = Array.from({ length: 10000 }, (_, i) => ({ id: String(i), text: '记'.repeat(1000) }))
  const book = { data: { entries, plans: [], chains: [] }, pref: { theme: '系统' } }
  const before = splitBook(book)
  const size = Buffer.byteLength(before.join(''))
  for (const index of [0, 5000, 9999]) {
    const updated = entries.with(index, { ...entries[index], text: '修改' })
    const next = { ...book, data: { ...book.data, entries: updated } }
    const delta = reuseBlocks(splitBook(next), before)
    const bytes = Buffer.byteLength(JSON.stringify(delta))
    assert.ok(bytes < size / 20, String(bytes))
    assert.equal(delta.map(v => typeof v === 'number' ? before[v] : v).join(''), JSON.stringify(next))
    console.log("rows=10000 index=%d full=%d delta=%d bytes", index, size, bytes)
  }
})

test('OCR 草稿映射和文案按授权与实际分区选择', () => {
  const draft = { ...createBlankDraft(), text: ' 跑步 ', visibility: 'private' }
  const record = draftEntry(draft, true)
  assert.equal(record.text, '跑步')
  assert.equal(record.private, true)
  assert.equal(record.date, '待定')
  assert.match(reviewDisclosure(true, true, true), /不参与/)
  assert.match(reviewDisclosure(false, true, true), /个人渠道/)
  assert.match(reviewDisclosure(false, false, true), /云端/)
  assert.equal(reviewDisclosure(false, false, false), '')
})

test('桥接失联、重放、重复回执和异常写入后重新读回', async () => {
  const events = []
  const messages = []
  globalThis.window = {
    DaysJi: { postMessage: raw => messages.push(JSON.parse(raw)) },
    dispatchEvent: event => events.push(event.type),
  }
  const { native, deadline } = await import('../src/native.ts')
  const timers = new Map()
  const timed = globalThis.setTimeout, clear = globalThis.clearTimeout
  try {
    globalThis.setTimeout = (f, delay) => { timers.set(delay, f); return delay }
    globalThis.clearTimeout = id => timers.delete(id)
    const task = native('save', { ordinary: '{}' })
    timers.get(deadline('save'))()
    await assert.rejects(task, /重新读取/)
    assert.deepEqual(events, ['daysji-uncertain'])
    const reread = native('load')
    const reply = (index, value) => window.daysjiReply({ id: messages[index].id, ok: true, value })
    reply(0, null)
    reply(1, { ordinary: 'committed' })
    reply(1, null)
    assert.equal((await reread).ordinary, 'committed')
    assert.equal(timers.size, 0)
    const unlock = native('unlock')
    timers.get(deadline('unlock'))()
    await assert.rejects(unlock, /超时/)
    assert.ok(events.includes('daysji-lock'))
    reply(2, null)
  } finally {
    globalThis.setTimeout = timed
    globalThis.clearTimeout = clear
    delete globalThis.window
  }
})

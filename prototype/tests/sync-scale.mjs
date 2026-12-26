// Exercise the production TS transport against the Python TestClient in sync_scale.py.
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { syncTransport, nextBatch } from '../src/syncTransport.ts'

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]()
const send = async body => {
  process.stdout.write(JSON.stringify(body) + '\n')
  const result = await lines.next()
  assert.ok(!result.done)
  return JSON.parse(result.value)
}
const change = i => {
  const id = 'e-' + String(i).padStart(5, '0')
  const text = '今天给净水器更换滤芯'.repeat(i < 1000 ? 300 : 100)
  const value = { id, text, tags: ['家'], action: '', object: '', date: '2026-04-05', time: '09:00' }
  return { id, opId: id, base: 0, deleted: false, value, kind: 'entry' }
}
const sync = syncTransport(true, send)
assert.equal((await sync()).items.length, 0)
let count = 0
while (count < 10000) {
  const batch = nextBatch(Array.from({ length: Math.min(1000, 10000 - count) }, (_, i) => change(count + i)))
  const result = await sync(batch)
  count += batch.length
  assert.equal(result.items.length, count)
  assert.equal(result.conflicts.length, 0)
}
const withdrawal = { ...change(12), opId: 'move', base: 1, deleted: true, withdraw: true, value: null }
const remove = { ...change(15), opId: 'del', base: 1, deleted: true, value: null }
await sync([withdrawal, remove])
await sync([withdrawal, remove])
const reader = syncTransport(true, send)
const book = await reader()
assert.equal(book.items.length, count)
assert.equal(new Set(book.items.map(r => r.id)).size, count)
for (const [i, row] of book.items.entries()) {
  assert.equal(row.id, change(i).id)
  if (i === 12 || i === 15) {
    assert.equal(row.value, null)
    assert.equal(!!row.withdrawn, i === 12)
    assert.equal(row.version, 2)
  } else assert.deepEqual(row.value, change(i).value)
}
console.error('PASS · 10000 unique IDs, values verified, 9998 live, 1 withdrawn, 1 deleted, idempotent replay')
process.exitCode = 0
process.stdin.destroy()

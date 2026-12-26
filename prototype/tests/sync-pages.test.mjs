import assert from 'node:assert/strict'
import test from 'node:test'
import { nextBatch, syncTransport } from '../src/syncTransport.ts'

const row = (id, text = '记录') => ({ kind: 'entry', id, value: { id, text }, deleted: false, version: 1 })
const cursor = id => ({ id, kind: 'entry' })
const page = (items, next = null) => ({ items, next, delta: false, snapshot: '1'.repeat(32), conflicts: [] })

test('按实际 UTF-8 字节和行数拆批，单次撤回绝不拆开', async () => {
  const changes = Array.from({ length: 1000 }, (_, i) => row(String(i), '文'.repeat(3000)))
  const batch = nextBatch(changes)
  assert.ok(batch.length < 1000 && batch.length > 700)
  assert.ok(Buffer.byteLength(JSON.stringify({ changes: batch })) < 8 * 1024 * 1024)
  assert.equal(nextBatch(Array(1005).fill(row('x'))).length, 1000)
  const sync = syncTransport(true, () => assert.fail('不发送部分撤回'))
  await assert.rejects(sync(changes), /尚未撤下/)
  await assert.rejects(sync([{ ...row('a'), value: { private: true } }]), /不支持/)
})

test('并发变更丢弃旧页，续页不重发变更，确认只覆盖本批', async () => {
  const requests = []
  const replies = [page([row('old')], cursor('old')), { restart: true },
    page([row('a')], cursor('a')), page([row('b')]),
    { ...page([row('c')]), delta: true, snapshot: '2'.repeat(32) }]
  const sync = syncTransport(true, async body => { requests.push(body); return replies.shift() })
  assert.deepEqual((await sync()).items.map(r => r.id), ['a', 'b'])
  assert.deepEqual((await sync([row('c')])).items.map(r => r.id), ['a', 'b', 'c'])
  assert.equal(requests[1].changes, undefined)
  assert.deepEqual(requests[4].page, { snapshot: '1'.repeat(32) })
})

test('拒绝断页、重叠、跨快照、漏确认和反复变化的响应', async () => {
  for (const bad of [page([row('a')]), { ...page([row('b')]), snapshot: '3'.repeat(32) }, page([], cursor('b'))]) {
    const replies = [page([row('a')], cursor('a')), bad]
    await assert.rejects(syncTransport(true, async () => replies.shift())(), /快照不完整/)
  }
  const sync = syncTransport(true, async body => body.changes ? { ...page([]), delta: true } : page([row('a')]))
  await sync()
  await assert.rejects(sync([row('a')]), /快照不完整/)
  const busy = syncTransport(true, async body => body.page.after ? { restart: true } : page([row('x')], cursor('x')))
  await assert.rejects(busy(), /稍后/)
})

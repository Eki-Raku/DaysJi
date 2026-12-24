import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { build } from 'esbuild'

let endpoint
globalThis.window = { matchMedia: () => ({ matches: false }), DaysJi: { postMessage(raw) {
  const { id, op, args } = JSON.parse(raw)
  assert.equal(op, 'cloud')
  Promise.resolve().then(() => endpoint(args)).then(
    (value) => window.daysjiReply({ id, ok: true, value }),
    (error) => window.daysjiReply({ id, ok: false, error: error.message }),
  )
} } }

const { outputFiles: [module] } = await build({
  stdin: {
    resolveDir: new URL('..', import.meta.url).pathname,
    contents: `
      export { createElement } from 'react'
      export { renderToStaticMarkup } from 'react-dom/server'
      export { ImportRows, ReviewChoices } from './src/Account'
      export { applyVaultRestore, enableVault, previewImport, privateBook, syncBook } from './src/sync'
      export { blank } from './src/journal'
      export { fresh, keyOf } from './src/replica'
      export { encryptedChange, openSealed, previewAuthorizedImport, recoveryCode, reviewSecret, resolveSecret, quarantineDeletions, localForReview } from './src/vaultSync'
    `,
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
  loader: { '.css': 'empty' },
  plugins: [{
    name: 'account-preview-components',
    setup(builder) {
      builder.onLoad({ filter: /\/Account\.tsx$/ }, async ({ path }) => ({
        contents: (await readFile(path, 'utf8')) + '\nexport { ImportRows, ReviewChoices }',
        loader: 'tsx',
      }))
    },
  }],
})
const bundled = { exports: {} }
new Function('module', 'exports', 'require', module.text)(bundled, bundled.exports, createRequire(import.meta.url))
const {
  createElement, renderToStaticMarkup, ImportRows, ReviewChoices,
  applyVaultRestore, enableVault, previewImport, privateBook, syncBook, blank, fresh, keyOf,
  encryptedChange, openSealed, previewAuthorizedImport, recoveryCode, reviewSecret, resolveSecret, quarantineDeletions, localForReview,
} = bundled.exports
const user = { userId: 'fixture', deviceId: 'device', token: 'token', email: 'fixture@example.test' }
const entry = (id, text, extra = {}) => ({ id, text, date: '2026-04-06', time: '', tags: [], action: '', object: '', ...extra })
const data = (entries, plans = [], chains = []) => ({ entries, plans, chains })
const book = (entries, plans, chains) => ({ data: data(entries, plans, chains), omitted: [] })
const row = (value, kind = 'entry') => ({ kind, id: value.id, version: 1, deleted: false, value })
const vaultRow = async (value, key, base = 0) => ({
  ...await encryptedChange('vault', user.userId, base, value, key), version: base + 1,
})

function cloud(initial, authorized) {
  const records = new Map(initial.map((item) => [keyOf(item), item]))
  const writes = []
  let failure
  endpoint = ({ op, body }) => {
    if (op === 'me') return { ...user, ai: false, vaultAuthorized: authorized }
    if (op === 'ai/results') return { items: [] }
    assert.equal(op, 'sync')
    const changes = body.changes || []
    assert.ok(authorized || changes.every((change) => !['vault', 'envelope'].includes(change.kind)))
    if (changes.length && failure === 'before') throw Error('写入前断网')
    const conflicts = changes.flatMap((change) => {
      const old = records.get(keyOf(change))
      return (old?.version ?? 0) === change.base ? [] : [old]
    })
    if (!conflicts.length && changes.length) {
      writes.push(...changes)
      for (const change of changes) records.set(keyOf(change), { ...change, version: change.base + 1 })
      if (failure === 'after') throw Error('回执丢失')
    }
    return { conflicts, items: [...records.values()] }
  }
  return { records, writes, fail: (mode) => { failure = mode } }
}

test('私密删除与离线改写相遇，旧 ID 无法回传，改稿仅可另存新私密记录', async () => {
  const original = entry('old', '旧原文', { private: true })
  const edit = { ...original, text: '离线改稿' }
  const plan = { id: 'plan', title: '私密计划', private: true, source: original.id, completed: [original.id] }
  const base = book([original], [plan])
  const current = book([edit], [plan])
  const removed = book([], [{ ...plan, source: undefined, completed: [] }])
  const key = recoveryCode()
  const remote = cloud([await vaultRow(removed, key, 1)], true)
  const state = { ...blank(), session: user, meta: fresh(), data: current.data,
    secret: { key, version: 1, deviceId: user.deviceId, previous: base } }

  const waiting = await syncBook(state, () => true)
  assert.equal(remote.writes.length, 0)
  assert.ok(waiting.secret.conflict)
  for (const [local, incoming] of [[current, removed], [removed, current]]) {
    const review = reviewSecret(base, local, incoming)
    assert.equal(review.reviews[0].deletion, true)
    const html = renderToStaticMarkup(createElement(ReviewChoices, { reviews: review.reviews, choices: {}, choose() {} }))
    assert.match(html, /将改稿另存为新私密记录/)
    assert.doesNotMatch(html, /保留本机版本|保留云端版本|合并原文/)
    assert.deepEqual(resolveSecret(review, { 'entry/old': 'local' }).data.entries, [])
    const copy = resolveSecret(review, { 'entry/old': 'both' })
    assert.equal(copy.data.entries.length, 1)
    assert.equal(copy.data.entries[0].text, edit.text)
    assert.notEqual(copy.data.entries[0].id, original.id)
    assert.equal(copy.data.entries[0].private, true)
    assert.equal(copy.data.plans[0].source, undefined)
    assert.deepEqual(copy.data.plans[0].completed, [])
  }
  const conflict = waiting.secret.conflict
  const review = reviewSecret(base, privateBook(waiting), conflict.book)
  const selected = resolveSecret(review, { 'entry/old': 'both' })
  await syncBook({ ...waiting, data: selected.data, secret: {
    key, version: conflict.version, deviceId: user.deviceId, previous: conflict.book,
  } }, () => true)
  const uploaded = await openSealed(remote.records.get('vault/root'), key, user.userId)
  assert.deepEqual(uploaded.data.entries, JSON.parse(JSON.stringify(selected.data.entries)))
  assert.equal(remote.records.has('entry/old'), false)
})

test('已授权设备可预览并补合入旧私密资料，失败保留本机，确认只写密文', async () => {
  const key = recoveryCode()
  const incoming = book([entry('cloud', '云端私密正文', { private: true })])
  const guest = book([entry('guest', '尚未合入的私密正文', { private: true })])
  const vault = await vaultRow(incoming, key)
  const remote = cloud([vault], true)
  const secret = { key, version: 1, deviceId: user.deviceId, previous: incoming }
  const shelves = { local: { ...blank(), data: guest.data } }
  const start = { ...blank(), session: user, data: incoming.data, secret, privateShelves: shelves }
  const preview = {
    ...await previewAuthorizedImport(secret, privateBook(start), guest, vault, user.userId),
    shelves: { ...shelves },
  }
  assert.deepEqual(preview.review({}).rows.map(({ id }) => id).sort(), ['cloud', 'guest'])
  assert.equal(remote.writes.length, 0)
  assert.equal(start.privateShelves.local.data.entries.length, 1)
  remote.fail('before')
  await assert.rejects(enableVault(start, '', false, true, preview), /写入前断网/)
  assert.equal(start.privateShelves.local.data.entries.length, 1)
  remote.fail()
  const restored = applyVaultRestore(start, start, await enableVault(start, '', false, true, preview))
  assert.deepEqual(restored.privateShelves.local.data.entries, [])
  assert.deepEqual(restored.data.entries.map(({ id }) => id).sort(), ['cloud', 'guest'])
  assert.deepEqual(remote.writes.map(({ kind }) => kind), ['vault'])
  assert.doesNotMatch(JSON.stringify(remote.writes), /尚未合入的私密正文/)
})

test('只登录即可在普通回执核实后结清受保护副本，断网及丢回执时可继续核对', async () => {
  const original = entry('private-original', '受保护正文', { private: true })
  const published = entry('new-public-id', '选中公开正文')
  const remote = cloud([], false)
  const start = { ...blank(), session: user, meta: { ...fresh(), dirty: true }, data: data([published]),
    releaseCopies: [{ id: published.id, original }] }
  remote.fail('before')
  await assert.rejects(syncBook(start, () => true), /写入前断网/)
  assert.deepEqual(start.releaseCopies, [{ id: published.id, original }])
  remote.fail('after')
  await assert.rejects(syncBook(start, () => true), /回执丢失/)
  assert.equal(start.releaseCopies.length, 1)
  remote.fail()
  const locked = await syncBook({ ...start, releaseCopies: undefined }, () => true)
  const synced = await syncBook({ ...locked, releaseCopies: start.releaseCopies }, () => true)
  assert.deepEqual(synced.releaseCopies, [])
  assert.equal(synced.meta.dirty, false)
  assert.equal(remote.writes.filter(({ id }) => id === published.id).length, 1)
  assert.deepEqual(remote.records.get(keyOf(row(published))).value, published)
  assert.doesNotMatch(JSON.stringify(remote.writes), /private-original|受保护正文/)
})

test('普通登录合入分别显示双方记录与计划引用，排除私密及已删除资料', () => {
  const local = entry('local', '本机普通正文')
  const remote = entry('remote', '云端普通正文')
  const hidden = entry('hidden', '私密正文', { private: true })
  const localPlan = { id: 'local-plan', title: '本机计划', source: local.id }
  const remotePlan = { id: 'remote-plan', title: '云端计划', completed: [remote.id] }
  const state = { ...blank(), data: data([local, hidden], [localPlan]) }
  const preview = previewImport(state, user, [
    row(remote), row(remotePlan, 'plan'), row(hidden),
    { ...row(entry('removed', '删除正文')), deleted: true },
  ])
  assert.deepEqual(preview.reviews, [])
  const render = (title, rows) => renderToStaticMarkup(createElement(ImportRows, { title, rows }))
  const fromLocal = render('本机资料', preview.local)
  const fromCloud = render('云端资料', preview.server)
  assert.match(fromLocal, /本机普通正文.*本机计划.*来源 · .*本机普通正文/)
  assert.match(fromCloud, /云端普通正文.*云端计划.*完成记录 · .*云端普通正文/)
  assert.doesNotMatch(fromLocal + fromCloud, /私密正文|删除正文/)
})

test('私密改稿待确认时撤下旧 ID 及普通浏览可见的引用，核对时能另存', () => {
  const before = book([entry('old','原文',{private:true})])
  const draft = entry('old','另一版',{private:true})
  const local = book([draft], [{id:'p',private:true,source:'old',completed:['old']}], [{id:'c',private:true,ids:['old']}])
  const remote = book([])
  const {visible,withheld} = quarantineDeletions(before,local,remote)
  assert.equal(JSON.stringify(visible).includes('old'),false)
  const review = reviewSecret(before,localForReview(visible,{withheld}),remote)
  assert.equal(review.reviews.length,1)
  const restored = resolveSecret(review,{'entry/old':'both'})
  assert.notEqual(restored.data.entries[0].id,'old')
  assert.equal(restored.data.entries[0].text,draft.text)
})

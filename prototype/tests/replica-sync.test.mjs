import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

let endpoint
globalThis.window = {
  DaysJi: { postMessage(raw) {
    const { id, op, args } = JSON.parse(raw)
    assert.equal(op, 'cloud')
    Promise.resolve().then(() => endpoint(args)).then(
      (value) => window.daysjiReply({ id, ok: true, value }),
      (error) => window.daysjiReply({ id, ok: false, error: error.message }),
    )
  } },
}
const { outputFiles: [module] } = await build({
  stdin: {
    resolveDir: new URL('..', import.meta.url).pathname,
    contents: `
      export { blank } from './src/journal'
      export { signIn, signOut, prepareImport, previewImport, syncBook, resolveConflict, previewVault, enableVault } from './src/sync'
      export { recordDeletions, publicRows, fresh, completionConflict, reconcile, keyOf } from './src/replica'
      export { encryptedChange, openSealed, recoveryCode, reviewSecret, resolveSecret } from './src/vaultSync'
    `,
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
})
const bundled = { exports: {} }
new Function('module', 'exports', module.text)(bundled, bundled.exports)
const {
  blank, signIn, signOut, prepareImport, previewImport, syncBook, resolveConflict, previewVault, enableVault,
  recordDeletions, publicRows, fresh, completionConflict, reconcile, keyOf,
  encryptedChange, openSealed, recoveryCode, reviewSecret, resolveSecret,
} = bundled.exports
const user = { userId: 'account', deviceId: 'device-a', token: 'fixture', email: 'fixture@example.test' }
const make = (id, text, date = '2026-04-05') => ({ id, text, date, time: '', tags: [], action: '', object: '' })
const book = (entries) => ({ data: { entries, plans: [], chains: [] }, omitted: [] })
const row = (entry, version = 1) => ({ kind: 'entry', id: entry.id, value: entry, version, deleted: false })

function mock(initial = [], options = {}) {
  const records = new Map(initial.map((item) => [keyOf(item), item]))
  const batches = []
  endpoint = ({ op, body }) => {
    if (op === 'me') {
      if (options.offline) throw Error('模拟断网')
      return { ...user, deviceId: options.deviceId || user.deviceId, vaultAuthorized: options.authorized, ai: false }
    }
    if (op === 'ai/results') return { items: [] }
    if (op === 'ai/consent') {
      options.consent = body.enabled
      return {}
    }
    assert.equal(op, 'sync')
    const changes = body.changes || []
    assert.ok(changes.length <= 1000)
    const conflicts = changes.flatMap((change) => {
      const current = records.get(keyOf(change))
      return (current?.version || 0) !== change.base || (current?.deleted && !change.deleted) ? [current] : []
    })
    if (conflicts.length) return { conflicts, items: [...records.values()] }
    if (changes.length) batches.push(changes)
    for (const { opId, base, ...change } of changes)
      records.set(keyOf(change), { ...change, version: base + 1 })
    if (changes.length && options.drop) {
      options.drop = false
      throw Error('模拟回执丢失')
    }
    return { conflicts: [], items: [...records.values()] }
  }
  return { records, batches }
}
const sync = (s, progress) => syncBook(s, () => true, progress)

test('首次提交已收、回执丢失、删除后从持久状态重试只产生墓碑', async () => {
  const state = { ...blank(), session: user, meta: fresh() }
  state.data.entries = [make('e', '原文')]
  const { records, batches } = mock([], { drop: true })
  await assert.rejects(sync(state), /回执丢失/)
  assert.equal(records.get('entry/e').deleted, false)
  const after = { ...state, data: blank().data }
  after.meta = {
    ...state.meta, dirty: true,
    deletions: recordDeletions(state.meta, publicRows(state.data, state.pref), publicRows(after.data, after.pref)),
  }
  const confirmed = await sync(JSON.parse(JSON.stringify(after)))
  assert.deepEqual(confirmed.data.entries, [])
  assert.deepEqual(confirmed.meta.deletions, {})
  assert.equal(records.get('entry/e').deleted, true)
  assert.equal(batches[1].find((r) => r.id === 'e').value, null)
  assert.deepEqual((await sync(confirmed)).data.entries, [])
})

test('同标识异版预览保留双方并重写来源引用，疑似重复需主动选择合并', async () => {
  const state = blank()
  state.data.entries = [make('same', '本机异版'), make('dup', '同日换新滤芯')]
  state.data.chains = [{ id: 'ch', name: '本机链', ids: ['same', 'dup'] }]
  const initial = [row(make('same', '云端异版')), row(make('cloud-dup', '同日换新滤芯'))]
  const preview = previewImport(state, user, initial)
  assert.deepEqual(preview.reviews.map((r) => [r.key, !!r.similar]), [['entry/same', false], ['entry/dup', true]])
  await assert.rejects(prepareImport(state, user, initial, {}), /逐项/)
  const prepared = await prepareImport(state, user, initial, { 'entry/same': 'both', 'entry/dup': 'merge' })
  const signed = signIn(state, user, true, prepared)
  assert.equal(signed.shelves.local.data.entries.length, 2)
  mock(initial)
  const synced = await sync(signed)
  const copied = synced.data.entries.find((item) => item.text === '本机异版')
  assert.notEqual(copied.id, 'same')
  assert.equal(synced.data.entries.find((item) => item.id === 'same').text, '云端异版')
  assert.deepEqual(synced.data.chains[0].ids, [copied.id, 'cloud-dup'])
  assert.equal(synced.shelves.local.data.entries.length, 0)
})

test('超过 1000 条合入在回执丢失后从服务已确认记录续跑，退出时保留原件', async () => {
  const state = blank()
  state.data.entries = Array.from({ length: 1005 }, (_, i) => make('id-' + i, '原文 ' + i))
  const prepared = await prepareImport(state, user, [], {})
  const signed = signIn(state, user, true, prepared)
  const opts = { drop: true }
  const { records, batches } = mock([], opts)
  await assert.rejects(sync(signed), /回执丢失/)
  assert.equal(batches[0].length, 1000)
  const guest = signOut(JSON.parse(JSON.stringify(signed)))
  assert.equal(guest.data.entries.length, 1005)
  const progress = []
  const done = await sync(signIn(guest, user, false), (...p) => progress.push(p))
  assert.deepEqual(batches.map((batch) => batch.length), [1000, 6])
  assert.deepEqual(progress, [[0, 6], [6, 6]])
  assert.equal(records.size, 1006)
  assert.equal(done.data.entries.length, 1005)
  assert.equal(done.shelves.local.data.entries.length, 0)
})

test('普通转私密锁定、断网和换设备均不发删除，成功需同时确认密文与迁移墓碑', async () => {
  const plain = make('ordinary', '普通原文')
  const privateEntry = { ...make('new-private', '私密原文'), private: true }
  const key = recoveryCode()
  const before = book([])
  const vault = { ...await encryptedChange('vault', user.userId, 0, before, key), version: 1 }
  const opts = { authorized: true }
  const { batches, records } = mock([row(plain), vault], opts)
  const locked = { ...blank(), session: user, meta: {
    ...fresh(), dirty: true, transfers: { ordinary: true }, deletions: { 'entry/ordinary': true }, synced: 123,
  } }
  assert.equal((await sync(locked)).meta.synced, 123)
  const optedOut = await sync({ ...locked, meta: { ...locked.meta, cloud: true, optOut: true } })
  assert.equal(opts.consent, false)
  assert.equal(optedOut.meta.optOut, false)
  assert.equal(optedOut.meta.transfers.ordinary, true)
  assert.equal(batches.length, 0)
  const unlocked = { ...locked, data: book([privateEntry]).data, transferTargets: { ordinary: privateEntry.id },
    secret: { key, version: 1, previous: before, deviceId: user.deviceId } }
  opts.offline = true
  await assert.rejects(sync(unlocked), /断网/)
  opts.offline = false
  assert.equal((await sync({ ...unlocked, secret: { ...unlocked.secret, deviceId: 'revoked' } })).secret, undefined)
  opts.authorized = false
  assert.equal((await sync(unlocked)).secret, undefined)
  assert.equal(batches.length, 0)
  opts.authorized = true
  opts.drop = true
  await assert.rejects(sync(unlocked), /回执丢失/)
  assert.deepEqual(batches[0].map((item) => item.kind), ['vault', 'entry'])
  assert.equal(records.get('entry/ordinary').privacyTransfer, true)
  assert.deepEqual(await openSealed(records.get('vault/root'), key, user.userId), book([privateEntry]))
  const confirmed = await sync(unlocked)
  assert.equal(confirmed.meta.transfers, undefined)
  assert.equal(confirmed.transferTargets, undefined)
  assert.equal(batches.flat().filter((change) => change.id === 'ordinary').length, 1)
})

test('接收普通迁移墓碑时孤立改写不会出现在冲突、旧副本或同步上传', async () => {
  const old = make('e', '旧原文')
  const local = make('e', '孤立改写')
  const tombstone = { ...row(old, 2), value: null, deleted: true, privacyTransfer: true }
  const meta = { ...fresh(), removed: [old], results: [{ id: 'e', evidence: old.text }] }
  const { batches } = mock([tombstone])
  const state = { ...blank(), session: user, data: { ...blank().data, entries: [local] }, meta }
  const got = await sync(state)
  assert.deepEqual(got.data.entries, [])
  assert.deepEqual(got.meta.removed, [])
  assert.deepEqual(got.meta.results, [])
  assert.deepEqual(batches, [])
  const reconciled = await reconcile([row(local)], [tombstone], meta, 'test')
  assert.deepEqual([reconciled.merged, reconciled.meta.removed], [[], []])
})

test('私密恢复按项保留异版并继续合入无冲突条目', () => {
  const privateEntry = (id, text) => ({ ...make(id, text), private: true })
  const local = book([privateEntry('same', '本机版'), privateEntry('only-local', '本机其他')])
  const remote = book([privateEntry('same', '云端版'), privateEntry('only-remote', '云端其他')])
  const review = reviewSecret(undefined, local, remote)
  assert.deepEqual(review.reviews.map((item) => item.key), ['entry/same'])
  assert.throws(() => resolveSecret(review, {}), /逐项/)
  const result = resolveSecret(review, { 'entry/same': 'both' })
  assert.deepEqual(result.data.entries.map((e) => e.text).sort(), ['云端其他', '云端版', '本机其他', '本机版'])
  assert.equal(new Set(result.data.entries.map((e) => e.id)).size, 4)
})

test('同一期关联不同原文时对照实际日和对应下期，异日由用户确认', async () => {
  const a = make('a', '实际更换滤芯', '2026-04-05')
  const b = make('b', '本期更换完成', '2026-04-06')
  const plan = { id: 'p', title: '换芯', due: '2026-07-04', completed: ['a'] }
  const remote = { kind: 'plan', id: 'p', version: 2, deleted: false,
    value: { ...plan, due: '2026-07-05', completed: ['b'] } }
  const data = { entries: [a, b], plans: [plan], chains: [] }
  const meta = { ...fresh(), versions: { 'plan/p': { version: 1, hash: 'base', completed: [] } }, conflicts: [remote] }
  const pair = completionConflict(meta, data, remote)
  assert.deepEqual([pair.here.date, pair.plan.due, pair.there.date, pair.remote.due],
    ['2026-04-05', '2026-07-04', '2026-04-06', '2026-07-05'])
  const selected = await resolveConflict({ ...blank(), session: user, meta, data }, remote, true)
  assert.deepEqual(selected.data.plans[0].completed, ['b'])
  assert.deepEqual(selected.meta.conflicts, [])
})

test('两个端点同日关联不同原文时只保留一次计划完成', async () => {
  const a = make('a', '本机原文')
  const b = make('b', '其他端原文')
  const base = { id: 'p', title: '换芯', due: '2026-04-01', completed: [] }
  const original = { kind: 'plan', id: 'p', version: 1, deleted: false, value: base }
  const stable = await reconcile([], [original], fresh(), 'test')
  const plan = { ...base, due: '2026-07-04', completed: ['a'] }
  mock([row(a), row(b), { ...original, version: 2, value: { ...plan, completed: ['b'] } }])
  const synced = await sync({ ...blank(), session: user, meta: stable.meta,
    data: { entries: [a], plans: [plan], chains: [] } })
  assert.deepEqual(synced.meta.conflicts, [])
  assert.deepEqual(synced.data.plans[0].completed, ['b'])
  assert.deepEqual(synced.data.entries.map((e) => e.id).sort(), ['a', 'b'])
})

test('升级前缺失的普通来源无法区分删除和转私密时，等待核对并保留云端资料', async () => {
  const original = row(make('old', '旧记录'))
  const base = await reconcile([], [original], fresh(), 'test')
  const { batches } = mock([original])
  const state = { ...blank(), session: user, meta: { ...base.meta, synced: 123 } }
  const got = await sync(state)
  assert.equal(got.meta.legacyMissing, true)
  assert.equal(got.meta.synced, 123)
  assert.deepEqual(got.data.entries, [])
  assert.equal(batches.flat().some((change) => change.id === original.id), false)
})

test('私密恢复预览无写入，确认云端密文及当前设备授权后才安装能力', async () => {
  const password = recoveryCode()
  const key = recoveryCode()
  const privateEntry = (text) => ({ ...make('private', text), private: true })
  const cloud = book([privateEntry('云端私密')])
  const envelope = { ...await encryptedChange('envelope', user.userId, 0, key, password), version: 1 }
  const vault = { ...await encryptedChange('vault', user.userId, 0, cloud, key), version: 1 }
  const state = { ...blank(), session: user, data: book([privateEntry('本机私密')]).data }
  const { batches, records } = mock([envelope, vault], { authorized: true })
  const checked = await previewVault(state, password, false, false)
  assert.equal(checked.review({}).reviews.length, 1)
  assert.deepEqual(batches, [])
  await assert.rejects(enableVault(state, password, false, false, checked), /逐项/)
  const restored = await enableVault(state, password, false, false, checked, {}, { 'entry/private': 'both' })
  assert.equal(restored.secret.deviceId, user.deviceId)
  assert.equal(restored.data.entries.length, 2)
  const saved = await openSealed(records.get('vault/root'), key, user.userId)
  assert.equal(saved.data.entries.length, 2)
})

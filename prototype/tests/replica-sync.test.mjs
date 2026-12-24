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
      export { blank, partition } from './src/journal'
      export { signIn, signOut, prepareImport, previewImport, syncBook, resolveConflict, previewVault, enableVault, privateBook, withPrivate } from './src/sync'
      export { recordDeletions, publicRows, fresh, completionConflict, reconcile, keyOf, reviewCoverId } from './src/replica'
      export { applyPlanCompletion, applyPlanSkip, completionRecordId, snoozeLabel, snoozeTime } from './src/planRules'
      export { planOccurrence } from './src/model'
      export { planTime, candidates } from './src/offlineRules'
      export { notificationSchedule } from './src/reminderTargets'
      export { reviewCover, reviewCoverIcon, saveReviewCover } from './src/reviewRules'
      export { encryptedChange, openSealed, recoveryCode, reviewSecret, resolveSecret } from './src/vaultSync'
    `,
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
})
const bundled = { exports: {} }
new Function('module', 'exports', module.text)(bundled, bundled.exports)
const {
  blank, partition, signIn, signOut, prepareImport, previewImport, syncBook, resolveConflict,
  previewVault, enableVault, privateBook, withPrivate,
  recordDeletions, publicRows, fresh, completionConflict, reconcile, keyOf, reviewCoverId,
  applyPlanCompletion, applyPlanSkip, completionRecordId, snoozeLabel, snoozeTime, planOccurrence, planTime, candidates, notificationSchedule,
  reviewCover, reviewCoverIcon, saveReviewCover,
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

test('封面图标按月份、年份和事件链独立保存，重载和另一设备收到同一封面', async () => {
  const state = { ...blank(), session: user, meta: fresh() }
  const source = { ...make('original', '原文'), icon: 'journal', periods: { '2026-04': { title: '本期标题' } } }
  const chain = { id: 'home', name: '安家', ids: [source.id] }
  state.data = { entries: [source], chains: [chain], plans: [] }
  const icon = (data, kind, target) => reviewCoverIcon(reviewCover(data, kind, target, false))
  const setCover = async (data, kind, target, motif, expected = null) =>
    saveReviewCover(data, { id: await reviewCoverId(kind, target), kind, target, icon: motif }, expected)
  assert.equal(icon(state.data, 'period', '2026-04'), undefined)
  assert.equal(icon(state.data, 'chain', chain.id), undefined)
  let data = await setCover(state.data, 'period', '2026-04', 'boat')
  data = await setCover(data, 'period', '2026', 'house')
  data = await setCover(data, 'period', '2026-03', 'cup')
  data = await setCover(data, 'chain', chain.id, 'camera')
  assert.equal(data.entries, state.data.entries)
  assert.equal(data.chains, state.data.chains)
  await assert.rejects(setCover(data, 'chain', chain.id, 'car'), /封面图标已更新/)
  await assert.rejects(setCover({ ...data, chains: [] }, 'chain', chain.id, 'car', 'camera'), /事件链已更新/)
  assert.equal(icon(data, 'period', '2026-05'), undefined)
  assert.equal(icon(data, 'period', '2025'), undefined)
  const options = {}
  mock([], options)
  const saved = await sync(JSON.parse(JSON.stringify({ ...state, data })))
  const second = { ...user, deviceId: 'device-b' }
  options.deviceId = second.deviceId
  const received = await sync({ ...blank(), session: second, meta: fresh() })
  assert.deepEqual(received.data.entries, [source])
  assert.deepEqual(received.data.chains, [chain])
  assert.equal(icon(received.data, 'period', '2026-03'), 'cup')
  assert.equal(icon(received.data, 'period', '2026-04'), 'boat')
  assert.equal(icon(received.data, 'period', '2026'), 'house')
  assert.equal(icon(received.data, 'chain', chain.id), 'camera')
  const reset = await setCover(received.data, 'period', '2026-04', null, 'boat')
  await sync({ ...received, data: reset })
  options.deviceId = user.deviceId
  const restored = await sync(saved)
  assert.equal(icon(restored.data, 'period', '2026-04'), undefined)
  assert.equal(icon(restored.data, 'period', '2026'), 'house')
  assert.equal(icon(restored.data, 'chain', chain.id), 'camera')
  const editedAgain = await setCover(restored.data, 'period', '2026-04', 'plant')
  assert.equal(icon((await sync({ ...restored, data: editedAgain })).data, 'period', '2026-04'), 'plant')
})

test('私密封面图标只进入私密分区，同期普通封面与密文恢复独立', async () => {
  const state = blank()
  const target = '2026-04'
  const id = await reviewCoverId('period', target)
  const common = { id, target, kind: 'period' }
  const publicCover = { ...common, icon: 'cup' }
  const privateCover = { ...common, icon: 'heart', private: true }
  const chain = { id: 'private-chain', name: '私密事件链', ids: [], private: true }
  const chainCover = {
    id: await reviewCoverId('chain', chain.id), kind: 'chain', target: chain.id, icon: 'books', private: true,
  }
  state.data.chains = [chain]
  const ordinary = saveReviewCover(state.data, publicCover, null)
  state.data = saveReviewCover(ordinary, privateCover, null)
  state.data = saveReviewCover(state.data, chainCover, null)
  assert.deepEqual(partition(state, false).data.reviewCovers, [publicCover])
  assert.deepEqual(partition(state, true).data.reviewCovers, [privateCover, chainCover])
  assert.deepEqual(publicRows(state.data, state.pref), publicRows(ordinary, state.pref))
  const variant = privateBook({ ...state, data: { ...state.data,
    reviewCovers: [{ ...privateCover, icon: 'books' }, chainCover] } })
  const conflict = reviewSecret(undefined, privateBook(state), variant)
  assert.equal(conflict.reviews.length, 1)
  const coverKey = conflict.reviews[0].key
  assert.throws(() => resolveSecret(conflict, { [coverKey]: 'both' }), /同一封面/)
  for (const [choice, icon] of [['local', 'heart'], ['remote', 'books']]) {
    const choiceState = withPrivate(state, resolveSecret(conflict, { [coverKey]: choice }))
    assert.equal(reviewCoverIcon(reviewCover(choiceState.data, 'period', target, true)), icon)
  }
  const local = privateBook(state)
  const empty = privateBook(blank())
  const key = recoveryCode()
  const row = { ...await encryptedChange('vault', user.userId, 0, local, key), version: 1 }
  const incoming = await openSealed(row, key, user.userId)
  const restored = withPrivate({ ...state, data: ordinary }, resolveSecret(reviewSecret(undefined, empty, incoming), {}))
  assert.equal(reviewCoverIcon(reviewCover(restored.data, 'period', target, false)), 'cup')
  assert.equal(reviewCoverIcon(reviewCover(restored.data, 'period', target, true)), 'heart')
  assert.equal(reviewCoverIcon(reviewCover(restored.data, 'chain', chain.id, true)), 'books')
  assert.equal(reviewCoverIcon(reviewCover(restored.data, 'chain', chain.id, false)), undefined)
  const changed = { data: saveReviewCover(local.data, { ...privateCover, icon: null }, 'heart'), omitted: [] }
  const reconciled = resolveSecret(reviewSecret(local, local, changed), {})
  assert.equal(reviewCover(reconciled.data, 'period', target, true).icon, null)
})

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

test('转私密与计划删除同批到达时首轮保存立即撤掉旧标题，不影响保留计划', async () => {
  const old = make('e', '原文')
  const plan = { id: 'p', title: '不应出现', source: 'e' }
  const keep = { ...plan, id: 'other', title: '保留' }
  const conflict = { kind: 'plan', id: 'p', version: 1, deleted: false, value: plan }
  mock([{ ...row(old, 2), value: null, deleted: true, privacyTransfer: true },
    { ...conflict, version: 2, value: null, deleted: true }])
  const got = await sync({ ...blank(), session: user, meta: { ...fresh(), conflicts: [conflict] },
    data: { entries: [old], plans: [plan, keep], chains: [] } })
  assert.deepEqual(got.data.plans.map(p => p.title), ['保留'])
  assert.equal(got.data.plans[0].source, undefined)
  assert.equal(got.meta.versions['plan/p'].version, 2)
  assert.deepEqual(got.meta.conflicts, [])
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

test('固定月改期后双端异日完成，下一期一致仍待确认，双向选择后重试只生效一次', async () => {
  const original = {
    id: 'filter', title: '换芯', mode: '固定', n: 1, unit: '个月', anchor: '2026-01-31',
    due: '2026-02-20', occurrence: '2026-02-28', clock: '09:00', object: '净水器', action: '换芯',
  }
  const id = await completionRecordId(original.id, planOccurrence(original))
  const localUser = { ...user, deviceId: 'device-b' }
  for (const useRemote of [false, true]) {
    const options = { deviceId: user.deviceId }
    const { batches, records } = mock([], options)
    const cloud = await sync({ ...blank(), session: user, meta: fresh(), data: { ...book([]).data, plans: [original] } })
    options.deviceId = localUser.deviceId
    const local = await sync({ ...blank(), session: localUser, meta: fresh() })
    const complete = (state, date) => ({
      ...state, data: applyPlanCompletion(state.data, state.data.plans[0], date, '', id).data,
    })
    const done = complete(local, '2026-02-27')
    options.deviceId = user.deviceId
    await sync(complete(cloud, '2026-02-28'))

    options.deviceId = localUser.deviceId
    const uploads = batches.length
    const waiting = await sync(done)
    assert.equal(batches.length, uploads)
    const schedule = (state) => notificationSchedule({
      ...state, pref: { ...state.pref, due: true, month: false, year: false, memory: false, timeZone: 'Asia/Tokyo' },
    }, new Date('2026-03-01T00:00:00Z'))
    assert.deepEqual((await schedule(waiting)).items, [])
    assert.deepEqual(waiting.meta.conflicts.map(keyOf).sort(), ['entry/' + id, 'plan/filter'])
    const conflict = waiting.meta.conflicts.find((r) => r.kind === 'plan')
    const pair = completionConflict(waiting.meta, waiting.data, conflict)
    assert.deepEqual([pair.here.date, pair.plan.due, pair.there.date, pair.remote.due],
      ['2026-02-27', '2026-03-31', '2026-02-28', '2026-03-31'])
    const retry = await sync(JSON.parse(JSON.stringify(waiting)))
    assert.equal(retry.meta.conflicts.length, 2)

    const settled = await resolveConflict(retry, conflict, useRemote)
    const saved = await sync(settled)
    const chosen = useRemote ? '2026-02-28' : '2026-02-27'
    assert.deepEqual(saved.meta.conflicts, [])
    assert.deepEqual(saved.data.plans[0].completed, [id])
    assert.deepEqual(saved.data.entries.map((e) => e.date), [chosen])
    assert.equal(records.get('entry/' + id).value.date, chosen)
    assert.equal(saved.data.plans[0].due, '2026-03-31')
    assert.equal((await sync(saved)).meta.conflicts.length, 0)
    assert.deepEqual((await schedule(saved)).items.map(({ at }) => new Date(at).toISOString()),
      ['2026-03-31T00:00:00.000Z'])
  }
})

test('时区跨日与夏令时间下，延后时刻和实际排程一致', () => {
  const plan = { id: 'p', due: '2026-02-28', clock: '09:00' }
  const now = new Date('2026-02-28T00:30:18.321Z')
  const tokyo = 'Asia/Tokyo'
  const shanghai = 'Asia/Shanghai'
  assert.ok(planTime(plan, '09:00', tokyo) < +now)
  assert.ok(planTime(plan, '09:00', shanghai) > +now)

  const snoozed = { ...plan, snooze: snoozeTime('hour', now, tokyo) }
  assert.equal(snoozeLabel(snoozed.snooze, tokyo), '2026-02-28 10:30')
  assert.equal(planTime(snoozed, '09:00', tokyo) - +now, 3_600_000)
  assert.equal(snoozed.due, plan.due)

  const beforeMidnight = new Date('2026-02-28T15:30:00Z')
  assert.equal(snoozeTime(1, beforeMidnight, tokyo), '2026-03-02 09:00')
  assert.equal(snoozeTime(7, beforeMidnight, tokyo), '2026-03-08 09:00')
  const newYork = 'America/New_York'
  const beforeDst = new Date('2026-03-08T06:30:00Z')
  const afterDst = snoozeTime('hour', beforeDst, newYork)
  assert.equal(snoozeLabel(afterDst, newYork), '2026-03-08 03:30')
  assert.equal(planTime({ ...plan, snooze: afterDst }, '09:00', newYork) - +beforeDst, 3_600_000)
})

test('固定月提前、完成和跳过后，排程不再出现旧提醒时刻', () => {
  const pref = { ...blank().pref, due: true, timeZone: 'Asia/Tokyo', delivery: '09:00' }
  const now = new Date('2026-02-19T00:00:00Z')
  const original = {
    id: 'p', title: '换芯', mode: '固定', n: 1, unit: '个月', anchor: '2026-01-31',
    due: '2026-02-28', object: '净水器', action: '换芯',
  }
  const early = { ...original, occurrence: original.due, due: '2026-02-20' }
  const base = { ...book([]).data, plans: [original] }
  const adjusted = { ...base, plans: [early] }
  const completion = applyPlanCompletion(adjusted, early, '2026-02-20', '', 'done').data
  const queueDays = (data) => candidates(data, pref, now).filter((x) => x.route === 'plan/p')
    .map((x) => new Date(x.at).toISOString())
  assert.deepEqual(queueDays(base), ['2026-02-28T00:00:00.000Z'])
  assert.deepEqual(queueDays(adjusted), ['2026-02-20T00:00:00.000Z'])
  assert.deepEqual(queueDays(completion), ['2026-03-31T00:00:00.000Z'])
  assert.deepEqual(queueDays(applyPlanSkip(adjusted, early)), ['2026-03-31T00:00:00.000Z'])
})

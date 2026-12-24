import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

let endpoint
globalThis.window = { DaysJi: { postMessage(raw) {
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
      export { mergeEntries, mergedPreviews } from './src/syncReview'
      export { applyVaultRestore } from './src/sync'
      export { blank, partition, markPendingReview } from './src/journal'
      export { fresh, keyOf } from './src/replica'
      export { prepareImport, signIn, signOut, syncBook, privateBook, previewVault, enableVault, resolveConflict } from './src/sync'
      export { encryptedChange, openSealed, recoveryCode, reviewSecret, resolveSecret } from './src/vaultSync'
    `,
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
})
const bundled = { exports: {} }
new Function('module', 'exports', module.text)(bundled, bundled.exports)
const { blank, partition, markPendingReview, mergeEntries, mergedPreviews, applyVaultRestore, fresh, keyOf, prepareImport, signIn, signOut, syncBook, privateBook,
  previewVault, enableVault, resolveConflict, encryptedChange, openSealed, recoveryCode, reviewSecret, resolveSecret } = bundled.exports

const user = { userId: 'account', deviceId: 'a', token: 'fixture-a', email: 'fixture@example.test' }
const second = { ...user, deviceId: 'b', token: 'fixture-b' }
const entry = (id, text, fields = {}) => ({ id, text, date: '2026-04-05', time: '', tags: [], action: '', object: '', ...fields })
const book = (entries) => ({ data: { entries, plans: [], chains: [] }, omitted: [] })
const row = (value) => ({ kind: 'entry', id: value.id, version: 1, deleted: false, value })
const sealed = async (kind, data, key, id, base = 0) => ({
  ...await encryptedChange(kind, user.userId, base, data, key, id), version: base + 1,
})
const sync = (state) => syncBook(state, () => true)
const reload = (state) => JSON.parse(JSON.stringify(state))

function server(initial, options = {}) {
  const records = new Map(initial.map((item) => [keyOf(item), item]))
  const writes = []
  const grants = new Set(options.authorized || [])
  let attempts = 0
  endpoint = ({ op, body, token }) => {
    const session = token === second.token ? second : user
    if (op === 'me') return { ...session, ai: false, vaultAuthorized: grants.has(session.deviceId) }
    if (op === 'ai/results') return { items: [] }
    assert.equal(op, 'sync')
    if (body.vaultProof) {
      attempts++
      if (options.invite !== body.vaultProof) throw Error('恢复或授权已失效，请重新验证')
      delete options.invite
      grants.add(session.deviceId)
      if (options.dropGrant) {
        options.dropGrant = false
        throw Error('授权回执丢失')
      }
    }
    const changes = body.changes || []
    if (!grants.has(session.deviceId)) assert.ok(changes.every((r) => r.kind !== 'vault' && r.kind !== 'envelope'))
    const conflicts = changes.flatMap((change) => {
      const current = records.get(keyOf(change))
      return (current?.version || 0) === change.base ? [] : [current]
    })
    if (changes.length && !conflicts.length) {
      if (options.stopBefore?.(changes)) throw Error('上传前断网')
      writes.push(changes)
      for (const { base, opId, ...change } of changes)
        records.set(keyOf(change), { ...change, version: base + 1 })
      if (options.dropAfter?.(changes)) throw Error('同步回执丢失')
    }
    return { conflicts, items: [...records.values()].filter((r) =>
      grants.has(session.deviceId) || r.kind !== 'vault' && (r.kind !== 'envelope' || r.id === session.deviceId || r.id === 'root')) }
  }
  return { records, writes, grants, proofAttempts: () => attempts }
}

test('普通记录多对一合并累积原文、标签和关联，交换顺序及回执丢失后仍只合入一次', async () => {
  const cloud = entry('cloud', '四月一起复查新的滤水设备', { tags: ['云'] })
  const a = entry('a', cloud.text + '甲', { tags: ['甲'], periods: { '2026-04': { title: '维护' } } })
  const b = entry('b', cloud.text + '乙', { tags: ['乙'], periods: { '2026-04': { selected: true } } })
  const followup = entry('followup', '约了下一次检查', { source: 'b' })
  const chain = { id: 'chain', name: '维护', ids: ['a', 'b', 'followup'] }
  const plan = { id: 'plan', title: '换滤芯', mode: '滚动', n: 90, unit: '天', due: '2026-07-04',
    anchor: cloud.date, source: 'a', completed: ['b'], object: '', action: '' }
  const choices = { 'entry/a': 'merge', 'entry/b': 'merge' }
  const before = { ...blank(), data: { entries: [b, followup, a], plans: [plan], chains: [chain] } }
  const initial = [row(cloud)]
  const prepared = await prepareImport(before, user, initial, choices)
  const target = (rows) => rows.find((item) => item.id === cloud.id).value
  const reversed = await prepareImport({ ...before, data: { ...before.data, entries: [a, followup, b] } }, user, initial, choices)
  assert.deepEqual(target(prepared.rows), target(reversed.rows))
  assert.deepEqual(target(prepared.rows).text.split('\n\n'), [cloud.text, a.text, b.text])
  assert.deepEqual(target(prepared.rows).tags, ['云', '甲', '乙'])
  assert.deepEqual(target(prepared.rows).periods, { '2026-04': { title: '维护', selected: true } })
  const signed = signIn(before, user, true, prepared)
  assert.deepEqual(signed.data.chains[0].ids, ['cloud', 'followup'])
  assert.equal(signed.data.entries.find((e) => e.id === 'followup').source, 'cloud')
  assert.deepEqual(signed.data.plans[0], { ...plan, source: 'cloud', completed: ['cloud'] })

  const options = { dropAfter: () => true }
  const remote = server(initial, options)
  await assert.rejects(sync(signed), /回执丢失/)
  const guest = signOut(reload(signed))
  assert.equal(guest.data.entries.length, 3)
  options.dropAfter = undefined
  const synced = await sync(signIn(guest, user, false))
  assert.deepEqual(reload(synced.data.entries.find((e) => e.id === 'cloud')), reload(target(prepared.rows)))
  assert.deepEqual(synced.shelves.local.data.entries, [])
  assert.equal(remote.writes.flat().filter((r) => r.id === 'cloud').length, 1)
})

test('私密合并在解锁状态先核对两版，回传密文后另一设备恢复同一内容', async () => {
  const original = book([entry('private', '原文', { private: true })])
  const local = book([entry('private', '本机甲\n\n第二段', { private: true, tags: ['甲'] })])
  const cloud = book([entry('private', '云端乙', { private: true, tags: ['乙'] })])
  const key = recoveryCode()
  const incoming = await sealed('vault', cloud, key, 'root', 1)
  const remote = server([incoming], { authorized: [user.deviceId, second.deviceId] })
  const reviewed = reviewSecret(original, local, cloud)
  assert.equal(reviewed.reviews.length, 1)
  const merged = resolveSecret(reviewed, { 'entry/private': 'merge' })
  assert.deepEqual(local.data.entries[0].text, '本机甲\n\n第二段')
  assert.deepEqual(await openSealed(incoming, key, user.userId), cloud)
  assert.equal(merged.data.entries[0].text, '云端乙\n\n本机甲\n\n第二段')
  assert.deepEqual(merged.data.entries[0].tags, ['乙', '甲'])
  const state = { ...blank(), session: user, data: merged.data,
    secret: { key, version: incoming.version, previous: cloud, deviceId: user.deviceId } }
  const synced = await sync(state)
  assert.equal(remote.records.has('entry/private'), false)
  const restored = await sync({ ...blank(), session: second,
    secret: { key, version: 0, deviceId: second.deviceId } })
  assert.deepEqual(reload(privateBook(restored)), reload(privateBook(synced)))
  assert.equal(privateBook(restored).data.entries[0].text, merged.data.entries[0].text)
})

test('退出时保留未同步的账号资料，换账号不可见，原账号重登仍可重试', async () => {
  const local = entry('local', '本机记录')
  const pending = entry('pending', '待同步的账号记录')
  const current = { ...blank(), session: user, meta: { ...fresh(), dirty: true }, data: book([pending]).data,
    shelves: { local: { ...blank(), data: book([local]).data } } }
  const guest = signOut(reload(current))
  assert.deepEqual(guest.data.entries, [local])
  assert.equal(guest.session, undefined)
  const otherAccount = signIn(guest, { ...second, userId: 'other-account' }, false)
  assert.deepEqual(otherAccount.data.entries, [])
  const returned = signIn(signOut(otherAccount), user, false)
  const options = { stopBefore: () => true }
  server([], options)
  await assert.rejects(sync(returned), /上传前断网/)
  assert.deepEqual(reload(returned.data.entries), [pending])
  options.stopBefore = undefined
  assert.deepEqual(reload((await sync(returned)).data.entries), [pending])
})

test('只有期次原文冲突时，两种选择都保留单一期次和已确认的计划版本', async () => {
  const local = entry('completion', '本机完成')
  const remote = { ...row({ ...local, date: '2026-04-06', text: '云端完成' }), version: 2 }
  const plan = { id: 'plan', title: '换滤芯', mode: '固定', n: 1, unit: '个月', due: '2026-05-01',
    anchor: '2026-04-01', completed: [local.id], object: '', action: '' }
  const version = { version: 3, hash: 'acknowledged-plan', completed: [local.id] }
  const state = { ...blank(), session: user, data: { ...book([local]).data, plans: [plan] },
    meta: { ...fresh(), conflicts: [remote], versions: { 'plan/plan': version } } }
  for (const useRemote of [false, true]) {
    const selected = await resolveConflict(state, remote, useRemote)
    assert.equal(selected.data.entries[0].date, useRemote ? remote.value.date : local.date)
    assert.deepEqual(reload(selected.data.plans), [plan])
    assert.deepEqual(selected.meta.versions['plan/plan'], version)
    assert.deepEqual(selected.meta.conflicts, [])
  }
})

test('临时授权预览取消或丢回执后可重试，确认前保留本机和云端原资料', async () => {
  const key = recoveryCode()
  const code = recoveryCode()
  const proof = recoveryCode()
  const cloud = book([entry('cloud-private', '云端原文', { private: true })])
  const local = book([entry('local-private', '本机原文', { private: true })])
  const invite = await sealed('envelope', { key, proof, until: Date.now() + 600_000 }, code, user.deviceId)
  const vault = await sealed('vault', cloud, key, 'root')
  const remote = server([invite, vault], { invite: proof, dropGrant: true })
  const state = { ...blank(), session: user, data: local.data }
  await assert.rejects(previewVault(state, code, false, false, () => false), /重新预览/)
  assert.equal(remote.proofAttempts(), 0)
  await assert.rejects(previewVault(state, code, false, false), /授权回执丢失/)
  assert.equal(remote.grants.has(user.deviceId), true)
  const canceled = await previewVault(reload(state), code, false, false)
  assert.equal(canceled.review({}).rows.length, 2)
  await assert.rejects(enableVault(state, code, false, false, canceled, {}, {}, () => false), /重新确认/)
  assert.equal(state.secret, undefined)
  assert.deepEqual(reload(privateBook(state)), local)
  assert.deepEqual(await openSealed(remote.records.get('vault/root'), key, user.userId), cloud)
  assert.deepEqual(remote.writes, [])
  assert.equal(remote.records.get(keyOf(invite)).version, 1)
  const reopened = await previewVault(reload(state), code, false, false)
  assert.equal(reopened.review({}).rows.length, 2)

  const expired = await sealed('envelope', { key, proof, until: Date.now() - 1 }, code, user.deviceId, 1)
  remote.records.set(keyOf(invite), expired)
  await assert.rejects(previewVault(state, code, false, false), /授权码已过期/)
  const replacement = recoveryCode()
  const nextInvite = await sealed('envelope', { key, proof: recoveryCode(), until: Date.now() + 600_000 }, replacement, user.deviceId, 2)
  remote.records.set(keyOf(invite), nextInvite)
  const restored = await previewVault(state, replacement, false, false)
  const enabled = await enableVault(state, replacement, false, false, restored)
  assert.equal(enabled.secret.deviceId, user.deviceId)
  assert.equal(remote.proofAttempts(), 1)
  assert.equal(remote.records.get(keyOf(invite)).version, 4)
  assert.deepEqual(enabled.data.entries.map((e) => e.id).sort(), ['cloud-private', 'local-private'])
})

test('私密转普通在发布前断网、切换进程及两次丢回执时都有可恢复副本', async () => {
  const original = entry('private-id', '原文', { private: true, source: 'private-link' })
  const published = entry('ordinary-id', '原文')
  const key = recoveryCode()
  const before = book([original])
  const vault = await sealed('vault', before, key, 'root')
  const options = { authorized: [user.deviceId, second.deviceId], stopBefore: (changes) =>
    changes.some((r) => r.id === published.id) }
  const remote = server([vault], options)
  const local = { ...blank(), session: user, meta: { ...fresh(), dirty: true }, data: book([published]).data,
    releaseCopies: [{ id: published.id, original }], secret: { key, version: 1, previous: before, deviceId: user.deviceId } }
  const newDevice = () => sync({ ...blank(), session: second,
    secret: { key, version: 0, deviceId: second.deviceId } })
  await assert.rejects(sync(local), /上传前断网/)
  assert.equal((await newDevice()).data.entries.some((e) => e.id === original.id), true)
  assert.equal(partition(local, false).releaseCopies, undefined)
  assert.deepEqual(partition(local, true).releaseCopies, local.releaseCopies)

  options.stopBefore = undefined
  options.dropAfter = (changes) => changes.some((r) => r.id === published.id)
  await assert.rejects(sync(reload(local)), /回执丢失/)
  assert.equal(remote.records.get('vault/root').version, 1)
  assert.deepEqual(remote.records.get('entry/' + published.id).value, published)
  options.dropAfter = (changes) => changes.some((r) => r.kind === 'vault')
  await assert.rejects(sync(reload(local)), /回执丢失/)
  assert.deepEqual(await openSealed(remote.records.get('vault/root'), key, user.userId), book([]))
  assert.deepEqual((await newDevice()).data.entries, [published])
  options.dropAfter = undefined
  const confirmed = await sync(reload(local))
  assert.deepEqual(confirmed.releaseCopies, [])
  assert.equal(remote.writes.flat().filter((r) => r.id === published.id).length, 1)
  assert.equal(remote.writes.flat().filter((r) => r.kind === 'vault').length, 1)
})

test('已转普通的记录在核对前被删除或转回私密，重试不复活、不丢副本', async () => {
  for (const action of ['delete', 'private', 'remote', 'neverPublished']) {
    const original = entry('private-id', '原文', { private: true })
    const ordinary = entry('ordinary-id', '原文')
    const returned = { ...original, id: 'new-private-id', text: '改回私密' }
    const key = recoveryCode()
    const before = book([original])
    const vault = await sealed('vault', before, key, 'root')
    const move = action === 'private'
    const options = { authorized: [user.deviceId] }
    const remote = server([vault], options)
    const start = { ...blank(), session: user, meta: fresh(), data: book([ordinary]).data }
    const locked = action === 'neverPublished' ? start : await sync(start)
    if (action === 'remote') remote.records.set('entry/ordinary-id', {
      kind: 'entry', id: ordinary.id, deleted: true, value: null, version: 2,
    })
    const local = { ...locked, data: book(move ? [returned] : action === 'remote' ? [ordinary] : []).data,
      releaseCopies: [{ id: ordinary.id, original }],
      secret: { key, version: 1, previous: before, deviceId: user.deviceId },
      transferTargets: move ? { [ordinary.id]: returned.id } : undefined,
      meta: { ...locked.meta, dirty: true,
        transfers: move ? { [ordinary.id]: true } : undefined,
        deletions: action === 'remote' ? undefined : { 'entry/ordinary-id': true } } }
    options.dropAfter = (changes) => changes.some((r) => r.kind === 'vault')
    await assert.rejects(sync(reload(local)), /回执丢失/)
    options.dropAfter = undefined
    const confirmed = await sync(reload(local))
    assert.deepEqual(confirmed.releaseCopies, [])
    assert.deepEqual(reload((await sync(confirmed)).data.entries), move ? [returned] : [])
    const tombstone = remote.records.get('entry/ordinary-id')
    assert.equal(tombstone.deleted, true)
    assert.equal(!!tombstone.privacyTransfer, move)
    assert.deepEqual(await openSealed(remote.records.get('vault/root'), key, user.userId), book(move ? [returned] : []))
    assert.equal(remote.writes.filter((batch) => batch.some((r) => r.kind === 'vault')).length, 1)
    if (move) assert.ok(remote.writes.some((batch) => batch.some((r) => r.kind === 'vault') &&
      batch.some((r) => r.privacyTransfer)))
  }
})

test('合并空字段不抹去原有信息，事实状态按实际正文重算', () => {
  const first = entry('a', '换芯未能如期进行', { time:'11:45', object:'净水器', action:'换芯',
    title:'厨房', periods:{'2026-04': {title:'旧标题', selected:true}} })
  const second = entry('b', '后来取消了', { title:' ', periods:{'2026-04':{ title:'', selected:false }} })
  const merged = mergeEntries(first, second)
  const third = entry('c', '另一个片段')
  const previews = mergedPreviews([third, second].map(e => ({
    key:'entry/' + e.id, local:row(e), remote:row(first), similar:true,
  })), { 'entry/c':'merge', 'entry/b':'merge' })
  assert.deepEqual([...previews.values()], [mergeEntries(merged, third).text])
  assert.deepEqual([merged.time,merged.object,merged.action,merged.title], ['11:45','净水器','换芯','厨房'])
  assert.deepEqual(merged.periods['2026-04'], { title:'旧标题', selected:false })
  assert.equal(merged.pending, true)
  assert.equal(mergeEntries(merged, entry('c', '今天确实换了滤芯')).pending, false)
})

test('恢复私密资料保留并行普通同步的值，拒绝跨账号、私密改动及过期授权', async () => {
  const before = { ...blank(), session: user }
  const ordinary = entry('public', '新普通值')
  const secret = entry('vault', '隐私内容', { private:true })
  const updated = { ...before, meta: { ...fresh(), synced: 123 }, data: book([ordinary]).data }
  const restored = { ...before, data: book([secret]).data, secret: {
    deviceId: user.deviceId, version: 2, previous: book([secret]) } }
  const result = applyVaultRestore(updated, before, restored)
  assert.equal(result.meta.synced, 123)
  assert.deepEqual(result.data.entries.map(e => e.id).sort(), ['public', 'vault'])
  assert.equal(result.secret.version, 2)
  for (const newer of [{ ...updated, session: second }, { ...updated, secret: restored.secret }, restored])
    assert.throws(() => applyVaultRestore(newer, before, restored), /重新预览/)
  assert.ok(!markPendingReview(result).meta.needsReview)
  for (const edited of [{...result, data:book([ordinary]).data},
    {...result, secret:{ ...result.secret, conflict:{ book:book([secret]), version:3 } }}]) {
    const locked = partition(markPendingReview(edited), false)
    assert.equal(locked.meta.needsReview, true)
    assert.equal(JSON.stringify(locked).includes('隐私内容'), false)
    server([])
    assert.equal((await sync(locked)).meta.needsReview, true)
  }
})

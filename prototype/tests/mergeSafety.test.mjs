import { fileURLToPath } from 'node:url'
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
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
      export { mergeEntries, mergedPreviews } from './src/syncReview'
      export { blank, pack, unpack, join } from './src/journal'
      export { fresh, keyOf } from './src/replica'
      export { prepareImport, signIn, signOut, syncBook, resolveConflict } from './src/sync'
    `,
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
})
const bundled = { exports: {} }
new Function('module', 'exports', module.text)(bundled, bundled.exports)
const { blank, pack, unpack, join, mergeEntries, mergedPreviews, fresh, keyOf, prepareImport, signIn, signOut, syncBook, resolveConflict } = bundled.exports

const user = { userId: 'account', deviceId: 'a', token: 'fixture-a', email: 'fixture@example.test' }
const second = { ...user, deviceId: 'b', token: 'fixture-b' }
const entry = (id, text, fields = {}) => ({ id, text, date: '2026-04-05', time: '', tags: [], action: '', object: '', ...fields })
const book = (entries) => ({ data: { entries, plans: [], chains: [] }, omitted: [] })
const row = (value) => ({ kind: 'entry', id: value.id, version: 1, deleted: false, value })
const sync = (state) => syncBook(state, () => true)
const reload = (state) => JSON.parse(JSON.stringify(state))

function server(initial, options = {}) {
  const records = new Map(initial.map((item) => [keyOf(item), item]))
  const writes = []
  endpoint = ({ op, body, token }) => {
    const session = token === second.token ? second : user
    if (op === 'me') return { ...session, ai: false }
    if (op === 'ai/results') return { items: [] }
    assert.equal(op, 'sync')
    const changes = body.changes || []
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
    return { conflicts, items: [...records.values()] }
  }
  return { writes }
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

test('本机私密分区按账号读取，切回原账号后仍可打开', () => {
  const privateEntry = (id) => entry(id, id, { private: true })
  const guest = entry('guest', '访客普通记录')
  const account = entry('account', '账号普通记录')
  const localPrivate = privateEntry('guest-private')
  const accountPrivate = privateEntry('account-private')
  const raw = JSON.stringify({ byOwner: {
    local: { ...blank(), data: book([localPrivate]).data },
    [user.userId]: { ...blank(), data: book([accountPrivate]).data },
  } })
  const current = { ...blank(), session: user, data: book([account]).data,
    shelves: { local: { ...blank(), data: book([guest]).data } } }
  const unlocked = join(current, unpack(raw, current))
  assert.deepEqual(unlocked.data.entries, [account, accountPrivate])
  const saved = pack(unlocked)
  const signedOut = signOut(unlocked)
  assert.deepEqual(join(signedOut, unpack(saved, signedOut)).data.entries, [guest, localPrivate])
  const other = signIn(signedOut, { ...second, userId: 'second-account' }, false)
  assert.deepEqual(join(other, unpack(saved, other)).data.entries, [])
  const returned = signIn(signOut(other), user, false)
  assert.deepEqual(reload(join(returned, unpack(saved, returned)).data.entries), [account, accountPrivate])
})

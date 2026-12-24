import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

let mock
globalThis.window = {
  DaysJi: { postMessage(raw) {
    const { id, op, args } = JSON.parse(raw)
    Promise.resolve().then(() => mock(op, args)).then(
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
      export { organizePersonal } from './src/network'
      export { syncBook, resolveTransferPlan } from './src/sync'
      export { fresh, keyOf } from './src/replica'
      export { encryptedChange, openSealed, recoveryCode } from './src/vaultSync'
    `,
  },
  bundle: true, platform: 'node', format: 'cjs', write: false, jsx: 'automatic',
})
const bundled = { exports: {} }
new Function('module', 'exports', module.text)(bundled, bundled.exports)
const { blank, organizePersonal, syncBook, resolveTransferPlan, fresh, keyOf, encryptedChange, openSealed, recoveryCode } =
  bundled.exports
const user = { userId: 'fixture', token: 'test', deviceId: 'device-a', email: 'test@example.test' }
const entry = { id: 'ordinary', text: '上周取了相机', date: '2026-04-05', time: '', tags: ['相机'], action: '', object: '相机' }
const live = (kind, value, version = 1) => ({ kind, id: value.id, value, version, deleted: false })
const sync = (state) => syncBook(state, () => true)

function cloud(initialRows, options = {}) {
  const records = new Map(initialRows.map((row) => [keyOf(row), row]))
  const submissions = []
  mock = async (op, { op: route, body }) => {
    assert.equal(op, 'cloud')
    if (route === 'me') return { ...user, ai: true, aiEpoch: options.epoch ?? 3, vaultAuthorized: true }
    if (route === 'ai/results') return { items: [] }
    if (route === 'ai/run') {
      submissions.push(body)
      return {}
    }
    assert.equal(route, 'sync')
    if (body.changes?.some((change) => change.privacyTransfer) && options.race) {
      const plan = options.race
      options.race = undefined
      records.set(keyOf(plan), plan)
      return { items: [...records.values()], conflicts: [plan] }
    }
    for (const { base, opId, ...change } of body.changes || [])
      records.set(keyOf(change), { ...change, version: base + 1 })
    return { items: [...records.values()], conflicts: [] }
  }
  return { records, submissions }
}

test('重开授权后旧队列零提交，新任务携带当前授权代次', async () => {
  const { submissions } = cloud([live('entry', entry)])
  const state = { ...blank(), session: user, meta: { ...fresh(), cloud: true, aiEpoch: 1, queue: [entry.id] } }
  state.data.entries = [entry]
  const updated = await sync(state)
  assert.deepEqual(submissions, [])
  assert.deepEqual(updated.meta.queue, [])
  assert.equal(updated.meta.aiEpoch, 3)
  await sync({ ...updated, meta: { ...updated.meta, queue: [entry.id] } })
  assert.deepEqual(submissions, [{ id: entry.id, version: 1, aiEpoch: 3 }])
})

test('同正文手改使在途回包失效，重算不会恢复清掉的对象或标签', async () => {
  let release
  const output = JSON.stringify({
    tags: ['相机'], object: '相机', action: '取了', objects: ['相机'],
    summary: entry.text, evidence: entry.text, state: 'fact',
  })
  mock = (op) => {
    assert.equal(op, 'inference')
    return new Promise((resolve) => { release = () => resolve({ output }) })
  }
  let state = {
    ...blank(), data: { entries: [entry], chains: [], plans: [] },
    providers: {
      allowed: true, active: 'model', queue: [entry.id],
      items: [{ id: 'model', base: 'https://model.invalid/v1', key: 'test', model: 'test' }],
    },
  }
  const commit = async (update) => { state = update(state) }
  const oldRequest = organizePersonal(state, entry, () => state, commit)
  await Promise.resolve()
  const corrected = { ...entry, object: '', tags: [] }
  state = {
    ...state, data: { ...state.data, entries: [corrected] },
    providers: { ...state.providers, manualFields: { [entry.id]: { object: true, tags: true } } },
  }
  release()
  await oldRequest
  assert.equal(state.providers.results, undefined)
  mock = () => ({ output })
  await organizePersonal(state, corrected, () => state, commit)
  const result = state.providers.results[0]
  assert.equal(result.status, 'ready')
  assert.equal(result.action, '取了')
  for (const key of ['object', 'objects', 'people', 'tags']) assert.equal(result[key], undefined)
  assert.deepEqual(state.providers.queue, [])
})

test('拉取之后并发出现的计划需确认，同一批才提交计划处理、密文与墓碑', async () => {
  const key = recoveryCode()
  const previous = { data: { entries: [], plans: [], chains: [] }, omitted: [] }
  const vault = { ...await encryptedChange('vault', user.userId, 0, previous, key), version: 1 }
  const plan = {
    id: 'plan', title: '测试计划', due: '2026-04-12', mode: '一次', n: 1, unit: '天',
    anchor: '2026-04-12', object: '', action: '', source: entry.id, completed: [entry.id],
  }
  const { records } = cloud([live('entry', entry), vault], { race: live('plan', plan) })
  const state = {
    ...blank(), session: user,
    meta: { ...fresh(), transfers: { [entry.id]: true }, deletions: { ['entry/' + entry.id]: true } },
    transferTargets: { [entry.id]: 'private-id' },
    secret: { key, version: 1, previous, deviceId: user.deviceId },
  }
  state.data.entries = [{ ...entry, id: 'private-id', private: true }]
  const waiting = await sync(state)
  assert.deepEqual(waiting.meta.blockedTransfers[entry.id].map((row) => row.value), [plan])
  assert.equal(records.get('entry/' + entry.id).deleted, false)
  assert.equal(records.get('vault/root').version, 1)
  assert.deepEqual((await sync(waiting)).meta.blockedTransfers, waiting.meta.blockedTransfers)
  const resolved = await resolveTransferPlan(waiting, waiting.meta.blockedTransfers[entry.id][0], 'move')
  const complete = await sync(resolved)
  assert.equal(complete.meta.blockedTransfers, undefined)
  assert.equal(complete.meta.transfers, undefined)
  assert.equal(records.get('entry/' + entry.id).privacyTransfer, true)
  assert.equal(records.get('plan/plan').deleted, true)
  const book = await openSealed(records.get('vault/root'), key, user.userId)
  assert.equal(book.data.plans[0].source, 'private-id')
  assert.deepEqual(book.data.plans[0].completed, ['private-id'])
})

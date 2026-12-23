import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { publicRows, fresh, hydrate, reconcile, settle } from '../src/replica.ts'
import { suggestion, prompt, endpoint } from '../src/provider.ts'
import { derivedChains, revise } from '../src/insights.ts'

const hooks = registerHooks({
  resolve(name, ctx, next) {
    return next(
      /^\.\/(?:replica|syncReview|model|offlineRules|reviewRules|planRules)$/.test(name) ? name + '.ts' : name,
      ctx,
    )
  },
})
const { recoveryCode, encryptedChange, openSealed, mergeSecret } = await import('../src/vaultSync.ts')
const { upcoming, destination } = await import('../src/reminderTargets.ts')
hooks.deregister()

const entry = {
  id: 'e1',
  date: '2026-02-01',
  time: '12:00',
  text: '净水器换芯',
  tags: [],
  action: '',
  object: '',
}
const secret = { ...entry, id: 'secret', text: '私密原文', private: true }
const flags = {
  memory: true,
  due: true,
  month: true,
  year: true,
  delivery: '09:00',
  omitted: [],
  timeZone: 'Asia/Shanghai',
}
const data = { entries: [entry], plans: [], chains: [] }
const row = (text) => ({ ...publicRows(data, flags)[0], value: { ...entry, text } })
const remote = (text, version) => ({ ...row(text), version })

test('普通同步请求按范围过滤正文、计划、草稿和私密引用', () => {
  const out = publicRows(
    {
      entries: [secret, { ...entry, source: 'secret', draftChain: 'secret', draftRemind: true }],
      plans: [
        { id: 'p', source: 'secret', completed: ['secret'] },
        { private: true, id: 'secret' },
      ],
      chains: [{ id: 'c', ids: ['e1', 'secret'] }],
    },
    { ...flags, omitted: ['2026-secret'], key: 'credential' },
  )
  assert.doesNotMatch(JSON.stringify(out), /secret|私密原文|draft|credential/)
  assert.equal(hydrate(out, { ...data, entries: [secret] }, flags).data.entries.length, 2)
})

test('首次写入丢失回执可重放，后续拉取不回写，离线冲突手动选择版本', async () => {
  const local = [row('原文')]
  const send = () => reconcile(local, [], fresh(), 'first')
  const one = await send()
  assert.equal(one.changes.length, 1)
  assert.deepEqual((await send()).changes, one.changes)
  const accepted = await reconcile(local, [remote('原文', 1)], fresh(), 'first')
  assert.equal(accepted.changes.length, 0)
  const theirs = remote('来自第二端', 2)
  const pull = await reconcile(local, [theirs], accepted.meta, 'first')
  assert.deepEqual(pull.merged, [theirs])
  const ours = [row('来自第一端')]
  const both = await reconcile(ours, [theirs], accepted.meta, 'first')
  assert.deepEqual(both.merged, ours)
  assert.deepEqual(both.meta.conflicts, [theirs])
  const choose = await settle(both.meta, theirs, false, ours)
  const retry = await reconcile(choose.rows, [theirs], choose.meta, 'first')
  assert.equal(retry.changes[0].base, 2)
  assert.equal(retry.changes[0].value.text, '来自第一端')
})

test('离线修改遇到删除，保留本地待核对内容，旧版本不会复活', async () => {
  const base = await reconcile([], [remote('原文', 1)], fresh(), 'b')
  const gone = { ...remote('', 2), deleted: true, value: null }
  const { changes, merged, meta } = await reconcile([row('未提交')], [gone], base.meta, 'b')
  assert.deepEqual([changes, merged], [[], []])
  assert.equal(meta.removed[0].text, '未提交')
  await assert.rejects(reconcile([], [remote('原文', 1)], meta, 'b'), /较旧/)
})

test('私密密文绑定账号和版本，恢复码错误不产生空库', async () => {
  const key = recoveryCode()
  const book = { data: { ...data, entries: [secret] }, omitted: [] }
  const change = await encryptedChange('vault', 'owner', 2, book, key)
  assert.doesNotMatch(JSON.stringify(change), /私密原文|secret|2026-02/)
  const saved = { ...change, version: 3 }
  assert.deepEqual(await openSealed(saved, key, 'owner'), book)
  await assert.rejects(openSealed(saved, recoveryCode(), 'owner'))
  await assert.rejects(openSealed(saved, key, 'another'))
  await assert.rejects(openSealed({ ...saved, version: 4 }, key, 'owner'))
  const newer = (text) => ({ ...book, data: { ...book.data, entries: [{ ...secret, text }] } })
  assert.equal(mergeSecret(book, newer('一'), newer('二')), undefined)
  assert.deepEqual(mergeSecret(book, book, newer('二')), newer('二'))
})

test('个人渠道只接收已保存的普通片段，整理依据和事实状态必须可信', () => {
  assert.equal(endpoint('https://model.invalid/v1/models'), 'https://model.invalid/v1')
  for (const candidate of [
    'http://model.invalid',
    'https://user:secret@model.invalid',
    'https://model.invalid/v1?key=123',
  ])
    assert.throws(() => endpoint(candidate))
  assert.throws(() => prompt(secret))
  assert.throws(() => suggestion(JSON.stringify({ evidence: entry.text, summary: '凭空补写' }), entry))
  const text = '打算周五签约，后来没签'
  const r = suggestion(JSON.stringify({ evidence: text, state: 'fact' }), { ...entry, text })
  assert.notEqual(r.state, 'fact')
})

test('同一对象有原文依据才成链，清除结果保留人工改名和原始分类', () => {
  const second = { ...entry, id: 'e2', text: '净水器安装' }
  const entries = [entry, second]
  const s = {
    data: { ...data, entries },
    meta: {
      results: entries.map((e) => ({
        id: e.id,
        evidence: e.text,
        object: '净水器',
        state: 'fact',
        status: 'ready',
      })),
    },
  }
  assert.equal(derivedChains(s).length, 1)
  assert.equal(
    derivedChains({ ...s, data: { ...data, entries: [entry, { ...second, ignored: true }] } }).length,
    0,
  )
  const saved = revise(s, (d) => ({
    ...d,
    chains: d.chains.map((c) => ({ ...c, manual: true, name: '家用设备' })),
  }))
  assert.equal(derivedChains({ ...s, data: saved }).length, 0)
  assert.equal(saved.chains[0].name, '家用设备')
  assert.equal(saved.entries[0].object, '')
})

test('同刻不同计划分别定位，取消、切换账号和非接收设备使旧通知失效', async () => {
  const plans = ['a', 'b'].map((id) => ({ id, due: '2026-02-02', clock: '09:00' }))
  const now = new Date('2026-02-01T08:00:00+08:00')
  const s = { data: { ...data, entries: [], plans }, pref: flags }
  const scheduled = await upcoming(s, now)
  assert.equal(scheduled.length, 2)
  assert.notEqual(scheduled[0].id, scheduled[1].id)
  assert.equal((await destination(s, scheduled[1].id)).id, 'b')
  assert.equal(await destination({ ...s, data }, scheduled[0].id), undefined)
  const logged = { ...s, session: { userId: 'u', deviceId: 'b' } }
  assert.equal(await destination(logged, scheduled[0].id), undefined)
  assert.equal((await upcoming({ ...logged, pref: { ...flags, deviceIds: ['a'] } }, now)).length, 0)
})

test('仅有月份的资料可点开月报，不生成同日提醒', async () => {
  const s = { data: { ...data, entries: [{ ...entry, date: '2026-02' }] }, pref: flags }
  const [item] = await upcoming(s, new Date('2026-02-20T12:00:00+08:00'))
  assert.deepEqual(await destination(s, item.id), { page: 'digest', date: '2026-02' })
})

test('完成日冲突与滚动计划一起核对，决策前停止本期通知', async () => {
  const { completionConflict } = await import('../src/replica.ts')
  const local = { id: 'plan', title: '换芯', mode: '滚动', completed: ['e1'], due: '2026-03-01' }
  const items = { ...data, plans: [local] }
  const remoteEntry = { ...remote('净水器换芯', 2), value: { ...entry, date: '2026-02-02' } }
  const remotePlan = {
    kind: 'plan',
    id: 'plan',
    value: { ...local, due: '2026-03-02' },
    version: 3,
    deleted: false,
  }
  const meta = { ...fresh(), conflicts: [remoteEntry, remotePlan] }
  const pair = completionConflict(meta, items, remoteEntry)
  assert.equal(pair.plan.due, '2026-03-01')
  assert.equal(pair.remote.due, '2026-03-02')
  const pref = { ...flags, month: false, year: false, memory: false }
  const now = new Date('2026-02-02T12:00:00+08:00')
  assert.equal((await upcoming({ data: items, pref, meta }, now)).length, 0)
  assert.equal((await upcoming({ data: items, pref, meta: fresh() }, now)).length, 1)
})

test('个人模型请求遮蔽直接标识，回复不得引用已遮蔽的内容', () => {
  const text = '净水器换芯 user@example.test 13800138000 https://example.test'
  const e = { ...entry, text }
  assert.equal(prompt(e), '净水器换芯 █ █ █')
  assert.throws(() => suggestion(JSON.stringify({ evidence: '净水器换芯 █' }), e))
})

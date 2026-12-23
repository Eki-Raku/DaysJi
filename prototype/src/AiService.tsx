import { useState, useEffect } from 'react'
import { Sheet, Row, Toggle } from './ui'
import { useApp } from './store'
import { type Provider, type ProviderState, validate, endpoint } from './provider'
import { useOperation } from './operation'
import { native } from './native'
import { request } from './sync'
import { type Profile, type Digest, fresh } from './replica'
import { uid } from './model'
import { CheckCircle, CloudCog, Plus, ShieldCheck } from 'lucide-react'

export function Providers({ editId }: { editId?: string }) {
  const { journal, push, notify, ask, pop, layers } = useApp()
  const config = journal.providers || { items: [] }
  const [edit, open] = useState<Provider | undefined>(() =>
    editId
      ? (config.items.find((item) => item.id === editId) ?? {
          id: editId,
          base: '',
          name: '',
          key: '',
          model: '',
        })
      : undefined,
  )
  const existing = edit && config.items.some((p) => p.id === edit.id)
  const [list, models] = useState<string[]>([])
  const [changed, dirty] = useState(false)
  const { busy, status, run } = useOperation()
  const save = async (value: ProviderState) => {
    if (!(await journal.change((s) => ({ ...s, providers: value })))) throw Error('未能保存本机配置')
  }
  function update(value: Partial<Provider>) {
    if (!edit) return
    dirty(true)
    if ('base' in value || 'key' in value) models([])
    if ('base' in value && value.base !== edit.base) value.key = ''
    open({ ...edit, ...value })
  }
  const close = () => {
    if (!changed) return pop()
    ask('放弃未保存的配置？', '本次修改将不会保存。', '放弃', pop)
  }
  return (
    <Sheet title={edit ? (existing ? '编辑 AI 渠道' : '添加 AI 渠道') : 'AI 服务'} onClose={close}>
      <div className="stack account">
        {edit ? (
          <>
            <label>
              渠道名称
              <input
                value={edit.name}
                onChange={(e) => update({ name: e.target.value })}
                placeholder="例如 个人服务"
              />
            </label>
            <label>
              服务地址
              <input
                inputMode="url"
                autoCapitalize="none"
                value={edit.base}
                placeholder="https://api.example.com/v1"
                onChange={(e) => update({ base: e.target.value })}
              />
            </label>
            <p className="hint">服务需兼容 Chat Completions。更改地址后请重新填写密钥。</p>
            <label>
              API 密钥
              <input
                type="password"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={edit.key}
                onChange={(e) => update({ key: e.target.value })}
              />
            </label>
            <button
              className="soft"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const { base, key } = validate(edit, true)
                  const response = await native('inference', { base, key })
                  models([...new Set(response.models || [])])
                  return response.models?.length ? '已获取可用模型' : '没有返回模型，仍可手动填写'
                })
              }
            >
              获取模型列表
            </button>
            {list.length > 0 && (
              <label>
                选择模型
                <select
                  value={list.includes(edit.model) ? edit.model : ''}
                  onChange={(e) => update({ model: e.target.value })}
                >
                  <option value="">自定义…</option>
                  {list.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              模型名称
              <input
                autoCapitalize="none"
                placeholder="可手动填写模型名称"
                value={edit.model}
                onChange={(e) => update({ model: e.target.value })}
              />
            </label>
            <p className="hint">
              密钥仅在本机加密保存。获取模型列表时会将密钥发给所填服务。保存配置不会发送记录。
            </p>
            <button
              className="primary full"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const active = validate(edit)
                  await save({
                    ...config,
                    items: [...config.items.filter((x) => x.id !== active.id), active],
                    active: active.id,
                    allowed: false,
                    queue: [],
                  })
                  pop()
                  notify('已保存，开启前请确认发送范围')
                })
              }
            >
              保存并选用
            </button>
            {existing && (
              <button
                className="link danger"
                disabled={busy}
                onClick={() =>
                  ask(
                    '删除渠道？',
                    '本机密钥和此项配置将一起删除，已保存的原文不变。',
                    '删除',
                    () =>
                      void run(async () => {
                        const reset =
                          config.active === edit.id ? { active: undefined, allowed: false, queue: [] } : {}
                        await save({
                          ...config,
                          ...reset,
                          items: config.items.filter((p) => p.id !== edit.id),
                        })
                        pop()
                      }),
                  )
                }
              >
                删除渠道
              </button>
            )}
          </>
        ) : (
          <>
            <p className="hint">请选择你信任的服务。照片只在本机识别。</p>
            {config.items.map((p) => (
              <section className="surface stack provider-card" key={p.id}>
                <div className="between">
                  <h3>{p.name}</h3>
                  {p.id === config.active ? (
                    <CheckCircle size={20} />
                  ) : (
                    <button
                      className="link"
                      onClick={() => run(() => save({ ...config, active: p.id, allowed: false, queue: [] }))}
                    >
                      选用
                    </button>
                  )}
                </div>
                <small>
                  {new URL(p.base).hostname} · {p.model}
                </small>
                <button className="soft" onClick={() => push({ page: 'providers', id: p.id })}>
                  编辑渠道
                </button>
              </section>
            ))}
            <button className="primary full" onClick={() => push({ page: 'providers', id: uid() })}>
              <Plus size={18} />
              添加渠道
            </button>
            <Row
              icon={<CloudCog />}
              onClick={() => (layers.at(-2)?.page === 'cloud' ? pop() : push({ page: 'cloud' }))}
            >
              整理授权与历史记录
            </Row>
          </>
        )}
        {status}
      </div>
    </Sheet>
  )
}

export function CloudConsent() {
  const { journal, network, entries, ask, push, pop, layers } = useApp()
  const [profile, set] = useState<Profile>()
  const [selection, pick] = useState<string[]>([])
  const [history, show] = useState(false)
  const { run, status, busy } = useOperation()
  const user = journal.session
  const meta = journal.meta || fresh()
  const cfg = journal.providers
  const direct = cfg?.items.find((p) => p.id === cfg.active)
  useEffect(() => {
    if (user) void run(async () => set(await request<Profile>('me', {}, user)))
  }, [user])
  const message =
    '开启后会把新增普通记录的文字片段发给所选服务，用于整理标签和时间。历史记录需手动选择。原图、草稿和私密记录不会发送。已发送的内容由服务方按其规则处理。'
  async function authorize(enabled: boolean, personal: boolean) {
    if (enabled && (personal ? meta.cloud || meta.optOut : cfg?.allowed))
      throw Error('请先关闭另一渠道的整理授权，避免重复发送')
    if (personal) {
      if (!cfg) return
      await journal.change((s) => ({ ...s, providers: { ...cfg, allowed: enabled, queue: [] } }))
    } else if (user) {
      if (enabled) await request('ai/consent', { enabled: true }, user)
      await journal.change((s) => ({
        ...s,
        meta: { ...(s.meta || fresh()), cloud: enabled, optOut: !enabled, queue: [] },
      }))
      network.refresh()
    }
  }
  function enqueue(personal: boolean) {
    if (!selection.length) return
    void run(async () => {
      const ids = selection.filter((id) => entries.some((e) => e.id === id && !e.private))
      if (personal && cfg?.allowed)
        await journal.change((s) => ({
          ...s,
          providers: { ...cfg, queue: [...new Set([...(cfg.queue || []), ...ids])] },
        }))
      else if (!personal && meta.cloud && !cfg?.allowed) {
        await journal.change((s) => ({
          ...s,
          meta: { ...meta, queue: [...new Set([...(meta.queue || []), ...ids])], dirty: true },
        }))
        network.refresh()
      }
      pick([])
      show(false)
      return '已提交整理'
    })
  }
  const results = [...(cfg?.results || []), ...(meta.results || [])]
  return (
    <Sheet title="云端 AI">
      <div className="stack account">
        <ShieldCheck size={30} />
        <p>{message}</p>
        <Row
          icon={<CloudCog />}
          onClick={() => (layers.at(-2)?.page === 'providers' ? pop() : push({ page: 'providers' }))}
          detail={direct?.name || '添加渠道'}
        >
          本机 AI 服务
        </Row>
        {direct && (
          <>
            <small>
              {endpoint(direct.base)} · {direct.model}
            </small>
            <Toggle
              label="允许使用本机所选渠道"
              checked={!!cfg?.allowed}
              onClick={() => {
                if (cfg?.allowed) void run(() => authorize(false, true))
                else
                  ask(
                    '允许发送普通文字？',
                    direct.name +
                      ' · ' +
                      direct.base +
                      '。使用此服务可能产生费用，请先了解服务方的隐私与保留规则。' +
                      message,
                    '允许',
                    () => void run(() => authorize(true, true)),
                  )
              }}
            />
          </>
        )}
        {user ? (
          <>
            <h3>账号云端整理</h3>
            <small>
              {profile?.configured ? profile.provider + ' · ' + profile.retention : '暂未配置可用服务'}
            </small>
            {meta.optOut ? (
              <p>已停止发送，设置将在联网后同步。</p>
            ) : (
              <Toggle
                label="允许账号服务整理"
                checked={!!meta.cloud}
                onClick={() => {
                  if (meta.cloud) void run(() => authorize(false, false))
                  else if (profile?.configured)
                    ask(
                      '开启账号云端整理？',
                      profile.provider + '。' + profile.retention + '。' + message,
                      '允许',
                      () => void run(() => authorize(true, false)),
                    )
                }}
              />
            )}
          </>
        ) : (
          <Row onClick={() => push({ page: 'account' })}>登录后可使用账号云端整理</Row>
        )}
        {(cfg?.allowed || meta.cloud) && (
          <button className="soft" onClick={() => show(!history)}>
            选择历史记录或重试
          </button>
        )}
        {history && (
          <>
            {entries
              .filter((e) => !e.private)
              .map((e) => (
                <Toggle
                  key={e.id}
                  label={e.date + ' · ' + e.text.slice(0, 30)}
                  checked={selection.includes(e.id)}
                  onClick={() =>
                    pick(
                      selection.includes(e.id) ? selection.filter((id) => id !== e.id) : [...selection, e.id],
                    )
                  }
                />
              ))}
            {cfg?.allowed && (
              <button className="primary" disabled={!selection.length || busy} onClick={() => enqueue(true)}>
                通过 {direct?.name} 整理所选 {selection.length} 条
              </button>
            )}
            {meta.cloud && !cfg?.allowed && (
              <button className="primary" disabled={!selection.length || busy} onClick={() => enqueue(false)}>
                通过账号整理所选 {selection.length} 条
              </button>
            )}
          </>
        )}
        {results.length > 0 && (
          <p>
            已整理 {results.filter((r) => r.status === 'ready').length} 条 · 失败{' '}
            {results.filter((r) => r.status === 'failed').length} 条
          </p>
        )}
        <button
          className="link danger"
          onClick={() =>
            ask(
              '清除 AI 整理结果？',
              '将删除已生成的建议并取消未完成的整理，原文和手动修改会保留。',
              '清除',
              () =>
                void run(async () => {
                  await journal.change((s) => ({
                    ...s,
                    providers: s.providers && { ...s.providers, results: [], queue: [] },
                    meta: s.meta && { ...s.meta, results: [], queue: [], clear: true, dirty: true },
                  }))
                  network.refresh()
                }),
            )
          }
        >
          清除 AI 整理结果
        </button>
        {status}
      </div>
    </Sheet>
  )
}

export function Suggestion({ item }: { item: Digest }) {
  const { update, notify } = useApp()
  const apply = async (ignore: boolean) => {
    if (
      await update((d) => ({
        ...d,
        entries: d.entries.map((e) => {
          if (e.id !== item.id || e.private || !item.evidence || !e.text.includes(item.evidence)) return e
          if (ignore) return { ...e, ignored: true }
          return {
            ...e,
            tags: [...new Set([...e.tags, ...(item.tags || [])])],
            object: e.object || item.object || '',
            action: e.action || item.action || '',
          }
        }),
      }))
    )
      notify(ignore ? '已忽略这条建议' : '已采用分类，原文保持不变')
  }
  if (item.status !== 'ready')
    return (
      <p className="hint">
        {item.status === 'failed' ? '原文已保存，暂时无法整理。可从云端 AI 重试。' : 'AI 整理中…'}
      </p>
    )
  return (
    <section className="note stack">
      <strong>AI 整理</strong>
      <p>{item.summary || item.evidence}</p>
      <small>{[item.object, item.action, ...(item.tags || [])].filter(Boolean).join(' · ')}</small>
      <p className="hint">原文依据「{item.evidence}」</p>
      <div className="between">
        <button className="link" onClick={() => void apply(true)}>
          忽略建议
        </button>
        <button className="link" onClick={() => void apply(false)}>
          采用标签并补全分类
        </button>
      </div>
    </section>
  )
}

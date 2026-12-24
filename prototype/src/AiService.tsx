import { useState, useEffect } from 'react'
import { Sheet, Row, Toggle } from './ui'
import { useApp } from './store'
import { type Provider, type ProviderState, selectProvider, validate } from './provider'
import { useOperation } from './operation'
import { native } from './native'
import { request, requestProfile } from './sync'
import { type Profile, type Digest, fresh } from './replica'
import { uid } from './model'
import { suggestionsFor } from './insights'
import { CheckCircle, Plus, ShieldCheck } from 'lucide-react'
import './ai-service.css'

function hostLabel(base: string) {
  try {
    return new URL(base).hostname
  } catch {
    return base
  }
}

export function Providers({ editId }: { editId?: string }) {
  const { journal, push, notify, ask, pop } = useApp()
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
  const save = async (updateConfig: (current: ProviderState) => ProviderState) => {
    if (!await journal.change((s) => {
      if (s.session !== journal.session || s.providers?.items !== journal.providers?.items ||
          s.providers?.active !== journal.providers?.active) throw Error('账号或渠道已更改，请重新确认')
      const providers = updateConfig(s.providers ?? { items: [] })
      return providers === s.providers ? s : { ...s, providers }
    })) throw Error('未能保存本机配置')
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
      <div className="ai-root account">
        {edit ? (
          <>
            <div className="ai-form-group">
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
              <p className="hint">支持兼容 OpenAI 的对话接口。更改地址后需重填密钥。</p>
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
                className="soft full"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const { base, key } = validate(edit, true)
                    const response = await native('inference', { base, key })
                    models([...new Set(response.models || [])])
                    return response.models?.length ? '已获取可用模型' : '未返回模型，可手动填写'
                  })
                }
              >
                获取模型列表
              </button>
            </div>
            <div className="ai-form-group">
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
            </div>
            <p className="hint">密钥仅在本机加密保存；获取模型列表时会发送密钥，保存配置不会发送记录。</p>
            <button
              className="primary full"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const active = validate(edit)
                  await save((current) => selectProvider(current, active))
                  pop()
                  notify(journal.get().providers?.allowed ? '已保存' : '已保存，开启前请确认发送范围')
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
                        await save((current) => ({
                          ...current,
                          ...(current.active === edit.id ? { active: undefined, allowed: false, queue: [] } : {}),
                          items: current.items.filter((p) => p.id !== edit.id),
                        }))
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
            <div className="ai-boundary">
              <ShieldCheck size={18} aria-hidden="true" />
              <span>自动整理只处理已保存的普通文字。照片识别需单独确认，私密记录不发送。</span>
            </div>
            <section className="ai-section">
              <h3 className="ai-section-title">自选渠道</h3>
              {config.items.map((p) => (
                <article className="ai-provider-card" key={p.id}>
                  <div className="ai-provider-head">
                    <h4>{p.name}</h4>
                    {p.id === config.active ? (
                      <span className="ai-active-badge">
                        <CheckCircle size={15} aria-hidden="true" />
                        已选用
                      </span>
                    ) : (
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() => run(() => save((current) => selectProvider(current, p)))}
                      >
                        选用
                      </button>
                    )}
                  </div>
                  <span className="ai-provider-meta">
                    {hostLabel(p.base)} · {p.model}
                  </span>
                  <div className="ai-provider-actions">
                    <button className="soft" onClick={() => push({ page: 'providers', id: p.id })}>
                      编辑渠道
                    </button>
                  </div>
                </article>
              ))}
              <button
                className={config.items.length ? 'soft full' : 'primary full'}
                onClick={() => push({ page: 'providers', id: uid() })}
              >
                <Plus size={18} aria-hidden="true" />
                添加渠道
              </button>
            </section>
            <Consent key={JSON.stringify([config.active, journal.session?.deviceId])} />
          </>
        )}
        {status}
      </div>
    </Sheet>
  )
}

function Consent() {
  const { journal, network, entries, ask, push } = useApp()
  const [profile, setProfile] = useState<Profile | null>()
  const [selection, pick] = useState<string[]>([])
  const [history, show] = useState(false)
  const { run, status, busy } = useOperation()
  const user = journal.session
  const meta = journal.meta || fresh()
  const cfg = journal.providers
  const direct = cfg?.items.find((p) => p.id === cfg.active)
  useEffect(() => {
    if (!user) return
    // The account lookup must not block a local channel's consent controls.
    let live = true
    void requestProfile(user).then(
      (data) => { if (live) setProfile(data) },
      () => { if (live) setProfile(null) },
    )
    return () => { live = false }
  }, [user])
  const message =
    '自动整理仅发送新增普通记录的必要文字片段，历史记录需手动选择。照片识别的 AI 增强需每次单独确认。私密记录不发送。'
  async function authorize(enabled: boolean, personal: boolean) {
    const now = journal.get()
    if (now.session !== user || now.providers?.active !== direct?.id)
      throw Error('账号或渠道已更改，请重新确认')
    if (enabled && (personal ? now.meta?.cloud || now.meta?.optOut : now.providers?.allowed))
      throw Error('请先关闭另一渠道的整理授权，避免重复发送')
    if (personal) {
      if (!direct) return
      if (!await journal.change((s) => {
        const provider = s.providers
        if (s.session !== user || provider?.active !== direct.id ||
            provider.items.find((p) => p.id === direct.id) !== direct ||
            (enabled && (s.meta?.cloud || s.meta?.optOut))) throw Error('账号或渠道已更改，请重新确认')
        return { ...s, providers: { ...provider, allowed: enabled, queue: [] } }
      })) throw Error('设置未保存，请重试')
    } else if (user) {
      const granted = enabled ? await request<{ aiEpoch: number }>('ai/consent', { enabled: true }, user) : undefined
      if (enabled && !Number.isSafeInteger(granted?.aiEpoch)) throw Error('请重新确认整理授权')
      if (!await journal.change((s) => {
        if (s.session !== user || (enabled && s.providers?.allowed)) throw Error('账号或渠道已更改，请重新确认')
        return {
          ...s,
          meta: { ...(s.meta || fresh()), cloud: enabled, aiEpoch: granted?.aiEpoch, optOut: !enabled, queue: [] },
        }
      })) throw Error('设置未保存，请重试')
      network.refresh()
    }
  }
  function enqueue(personal: boolean) {
    if (!selection.length) return
    void run(async () => {
      if (!await journal.change((s) => {
        const ids = selection.filter((id) => s.data.entries.some((e) => e.id === id && !e.private &&
          entries.some((prior) => prior.id === id && prior.text === e.text)))
        if (s.session !== user || !ids.length) throw Error('记录或账号已更改，请重新选择')
        const provider = s.providers
        if (personal && provider?.allowed && provider === cfg && !s.meta?.cloud)
          return { ...s, providers: { ...provider, queue: [...new Set([...(provider.queue || []), ...ids])] } }
        if (!personal && s.meta?.cloud && !s.meta.optOut && !provider?.allowed &&
            s.meta.aiEpoch !== undefined && s.meta.aiEpoch === meta.aiEpoch)
          return { ...s, meta: { ...s.meta, queue: [...new Set([...(s.meta.queue || []), ...ids])], dirty: true } }
        throw Error('授权已更改，请重新确认')
      })) throw Error('未提交，请检查授权和记录')
      if (!personal) network.refresh()
      pick([])
      show(false)
      return '已提交整理'
    })
  }
  const results = [...(cfg?.results || []), ...(meta.results || [])]
  const readyCount = results.filter((r) => r.status === 'ready').length
  const failedCount = results.filter((r) => r.status === 'failed').length
  const ordinaryEntries = entries.filter((e) => !e.private)

  return (
    <div className="ai-section ai-consent">
      {direct && (
        <div className="ai-group">
          <p className="ai-group-note">当前渠道：{direct.name}</p>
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
        </div>
      )}
      {user && (profile?.configured || meta.cloud || meta.optOut || (!direct && profile === null)) && (
        <section className="ai-section">
          <h3 className="ai-section-title">账号云端整理</h3>
          <div className="ai-group">
            <p className="ai-group-note">
              {profile?.configured ? profile.provider + ' · ' + profile.retention
                : profile === null ? '暂时无法连接账号服务' : profile ? '账号云端整理暂不可用' : '正在查询账号服务…'}
            </p>
            {meta.optOut ? (
              <p className="ai-group-note">已关闭发送，将在联网后同步。</p>
            ) : (
              (profile?.configured || meta.cloud) && (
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
              )
            )}
          </div>
        </section>
      )}
      {!user && (
        <div className="ai-group">
          <Row onClick={() => push({ page: 'account' })}>登录后可使用账号云端整理</Row>
        </div>
      )}
      {(cfg?.allowed || meta.cloud) && (
        <button className="soft full" onClick={() => show(!history)}>
          选择历史记录或重试
        </button>
      )}
      {history && (cfg?.allowed || meta.cloud) && (
        <div className="ai-history-list">
          {ordinaryEntries.length ? (
            <div className="ai-group">
              {ordinaryEntries.map((e) => (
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
            </div>
          ) : (
            <p className="hint">暂无可整理的普通记录。</p>
          )}
          {cfg?.allowed && (
            <button className="primary full" disabled={!selection.length || busy} onClick={() => enqueue(true)}>
              通过 {direct?.name} 整理所选 {selection.length} 条
            </button>
          )}
          {meta.cloud && !cfg?.allowed && (
            <button className="primary full" disabled={!selection.length || busy} onClick={() => enqueue(false)}>
              通过账号整理所选 {selection.length} 条
            </button>
          )}
        </div>
      )}
      {results.length > 0 && (
        <p className="ai-results-meta">
          已整理 {readyCount} 条{failedCount > 0 ? ` · 失败 ${failedCount} 条` : ''}
        </p>
      )}
      {(results.length > 0 || !!cfg?.queue?.length || !!meta.queue?.length || !!user) && (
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
      )}
      {status}
    </div>
  )
}

export function Suggestion({
  item,
  source,
}: {
  item: Digest
  source?: 'personal' | 'account'
}) {
  const { journal } = useApp()
  return suggestionsFor(journal, item.id)
    .filter((result) => !source || source === result.source)
    .map((result) => <SuggestionCard key={result.source} {...result} />)
}

function SuggestionCard({ item, source }: { item: Digest; source: 'personal' | 'account' }) {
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
  const label = source === 'personal' ? '自选渠道' : '账号云端整理'
  const time = item.eventTime
  const fields: [string, string | undefined][] = [
    ['人物', item.people?.join('、')],
    ['地点', item.places?.join('、')],
    ['物品', item.objects?.join('、')],
    ['对象', item.object],
    ['动作', item.action],
    ['标签', item.tags?.join('、')],
    ['事件时间', time && (time.date && time.date !== time.text ? time.text + ' · ' + time.date : time.text)],
  ]
  return (
    <section className="note ai-suggestion">
      <strong>AI 整理 · {label}</strong>
      {item.status === 'ready' ? (
        <>
          <p>{item.summary || item.evidence}</p>
          {fields.map(([name, value]) => value && <small key={name}>{name} · {value}</small>)}
          <p className="hint">原文依据「{item.evidence}」</p>
          <div className="ai-suggestion-actions">
            <button className="link" onClick={() => void apply(true)}>
              忽略建议
            </button>
            <button className="link" onClick={() => void apply(false)}>
              采用分类
            </button>
          </div>
        </>
      ) : (
        <p className="hint">
          {item.status === 'failed' ? '记录已保存，暂时无法整理，可在 AI 服务重试。' : 'AI 整理中…'}
        </p>
      )}
    </section>
  )
}

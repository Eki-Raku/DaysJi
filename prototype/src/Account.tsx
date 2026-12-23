import type { Entry } from './types'
import { useEffect, useState } from 'react'
import { Sheet, Row, Toggle } from './ui'
import { useApp } from './store'
import { useOperation } from './operation'
import { uid } from './model'
import {
  fresh,
  completionConflict,
  type Profile,
  type Row as Item,
  type Session,
  type Response,
} from './replica'
import { request, signIn, signOut, enableVault, resolveConflict, withPrivate, getRows } from './sync'
import { recoveryCode, encryptedChange } from './vaultSync'
import { Cloud, KeyRound, RefreshCw, Smartphone, ShieldCheck } from 'lucide-react'

function useProfile() {
  const { journal } = useApp()
  const [profile, set] = useState<Profile>()
  const [failure, fail] = useState('')
  useEffect(() => {
    let valid = true
    if (journal.session)
      void request<Profile>('me', {}, journal.session)
        .then((p) => {
          if (valid) set(p)
        })
        .catch((e) => {
          if (valid) fail(e.message)
        })
    return () => {
      valid = false
    }
  }, [journal.session])
  return { profile, failure, set }
}

function Login() {
  const { journal, clear, notify } = useApp()
  const [email, mail] = useState('')
  const [code, enter] = useState('')
  const [login, verified] = useState<Session>()
  const [count, preview] = useState<number>()
  const [device, name] = useState(/Android/.test(navigator.userAgent) ? 'Android 手机' : 'iPhone')
  const { busy, run, status } = useOperation()
  const connect = (merge: boolean) =>
    run(async () => {
      if (!login || !(await journal.change((s) => signIn(s, login, merge)))) return
      clear()
      notify('已登录，正在核对云端记录')
    })
  return (
    <Sheet title="账号与同步">
      <div className="stack account">
        <Cloud size={32} />
        {login ? (
          <>
            <h2>把本机记录并入此账号？</h2>
            <strong>{login.email}</strong>
            <p>
              本机有 {journal.data.entries.filter((e) => !e.private).length} 条普通记录，云端有 {count}{' '}
              条。并入后，普通记录、计划和关联会在已登录设备间同步。相似记录会分开保留。
            </p>
            <p className="hint">
              私密区需单独授权，草稿仅留本机，历史记录不会自动发送给 AI。若暂不并入，退出后仍可回到本机资料。
            </p>
            <button className="primary full" disabled={busy} onClick={() => connect(true)}>
              合入此账号
            </button>
            <button className="soft full" disabled={busy} onClick={() => connect(false)}>
              暂不合入，进入账号
            </button>
          </>
        ) : (
          <>
            <h2>在两台手机上接着记</h2>
            <p>首次验证邮箱后会自动创建账号。离线时也能记录。</p>
            <label>
              邮箱
              <input
                autoComplete="email"
                inputMode="email"
                value={email}
                onChange={(e) => {
                  mail(e.target.value)
                  enter('')
                }}
              />
            </label>
            <button
              className="soft full"
              disabled={busy || !email.includes('@')}
              onClick={() =>
                run(async () => {
                  await request('auth/code', { email: email.trim() })
                  return '验证码已发送，请查看邮箱'
                })
              }
            >
              获取验证码
            </button>
            <label>
              邮箱验证码
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => enter(e.target.value.trim())}
              />
            </label>
            <label>
              设备名称
              <input maxLength={48} value={device} onChange={(e) => name(e.target.value)} />
            </label>
            <button
              className="primary full"
              disabled={busy || !code || !device.trim()}
              onClick={() =>
                run(async () => {
                  const user = await request<Session>('auth/login', {
                    email: email.trim(),
                    code,
                    device: device.trim(),
                  })
                  const { items } = await request<Response>('sync', {}, user)
                  preview(items.filter((row) => row.kind === 'entry' && !row.deleted).length)
                  verified(user)
                })
              }
            >
              验证并继续
            </button>
            <p className="hint">验证前不上传记录，登录账号无法单独解锁私密区。</p>
          </>
        )}
        {status}
      </div>
    </Sheet>
  )
}

function label(row?: Item) {
  if (!row?.value) return '已删除'
  const v = row.value as Record<string, unknown>
  return (
    [v.date, v.text, v.title, v.name, v.due, v.clock, v.delivery].filter(Boolean).join(' · ') ||
    '偏好设置已变化'
  )
}
function Conflict({ row }: { row: Item }) {
  const { journal, network } = useApp()
  const [text, edit] = useState('')
  const { busy, run, status } = useOperation()
  const source = journal.get()
  const pair = completionConflict(source.meta!, source.data, row)
  const own = getRows(source).find((i) => i.id === row.id && i.kind === row.kind)
  function resolve(remote: boolean, merge?: string) {
    void run(async () => {
      const next = await resolveConflict(source, row, remote, merge)
      if (await journal.change((s) => (s === source ? next : s))) network.refresh()
    })
  }
  return (
    <section className="note stack">
      <h3>{pair ? '同一期有两个完成日期' : '两台设备都修改了这项内容'}</h3>
      <small>
        本机 · {journal.session?.deviceId.slice(-5)}{' '}
        {source.meta?.modified && new Date(source.meta.modified).toLocaleString()}
      </small>
      <p>{label(own)}</p>
      {pair && <small>本机下次提醒 · {pair.plan.due}</small>}
      <small>
        云端 · {row.device?.slice(-5)} {row.timestamp && new Date(row.timestamp * 1000).toLocaleString()}
      </small>
      <p>{label(row)}</p>
      {pair && <small>云端下次提醒 · {pair.remote.due}。确认后仅保留所选完成日和对应下期。</small>}
      {row.kind === 'plan' && <p className="hint">解决冲突前，这项计划的系统通知会暂时停用。</p>}
      <div className="actions">
        <button className="soft" disabled={busy} onClick={() => resolve(false)}>
          保留本机
        </button>
        <button className="soft" disabled={busy} onClick={() => resolve(true)}>
          保留云端
        </button>
      </div>
      {row.kind === 'entry' && !pair && (
        <>
          <label>
            合并原文
            <textarea value={text} onChange={(e) => edit(e.target.value)} />
          </label>
          <button
            className="primary"
            disabled={busy || !text.trim()}
            onClick={() => resolve(false, text.trim())}
          >
            采用合并内容
          </button>
        </>
      )}
      {status}
    </section>
  )
}

function SignedIn() {
  const { journal, network, ask, clear, notify, push } = useApp()
  const user = journal.session!
  const { profile, failure, set } = useProfile()
  const { busy, run, status } = useOperation()
  const [code, enter] = useState('')
  const [zone, select] = useState(journal.pref.timeZone || '')
  const meta = journal.meta || fresh()
  const quit = async (remove: boolean) => {
    if (remove && !(await journal.unlock())) throw Error('注销前需验证本人身份')
    try {
      if (remove) await request('account/delete', { code }, user)
      else await request('logout', {}, user).catch(() => {})
      const saved = await journal.change((s) => {
        if (s.session?.userId !== user.userId) throw Error('登录状态已变化')
        return signOut(s, remove)
      }, remove)
      if (!saved) throw Error(remove ? '云端已注销，本机清理未完成' : '请重试退出本机账号')
      clear()
      notify(remove ? '账号已注销' : '已回到本机记录')
    } finally {
      if (remove) journal.lock()
    }
  }
  return (
    <Sheet title="账号与同步">
      <div className="account stack">
        <h2>{user.email}</h2>
        <p>
          {network.running
            ? '正在同步…'
            : network.error ||
              failure ||
              (meta.conflicts.length ? '有冲突' : meta.dirty ? '待同步' : '已同步')}
        </p>
        <small>{meta.synced ? '上次同步 · ' + new Date(meta.synced).toLocaleString() : '尚无同步记录'}</small>
        <button className="primary full" disabled={network.running} onClick={network.sync}>
          <RefreshCw size={17} />
          立即同步
        </button>
        {meta.conflicts
          .filter(
            (c) =>
              c.kind !== 'plan' ||
              !meta.conflicts.some((e) => completionConflict(meta, journal.data, e)?.row.id === c.id),
          )
          .map((c) => (
            <Conflict key={c.kind + c.id} row={c} />
          ))}
        {meta.removed.map((e) => (
          <div key={e.id} className="note">
            <strong>其他设备已删除，但本机仍有修改</strong>
            <p>{e.text}</p>
            <button
              className="soft"
              onClick={() =>
                journal.change((s) => ({
                  ...s,
                  data: { ...s.data, entries: [...s.data.entries, { ...e, id: uid(), source: undefined }] },
                  meta: { ...meta, removed: meta.removed.filter((x) => x.id !== e.id), dirty: true },
                }))
              }
            >
              另存新记录
            </button>
            <button
              className="link"
              onClick={() =>
                journal.change((s) => ({
                  ...s,
                  meta: { ...meta, removed: meta.removed.filter((x) => x.id !== e.id) },
                }))
              }
            >
              放弃本机修改
            </button>
          </div>
        ))}
        <Row icon={<ShieldCheck />} onClick={() => push({ page: 'recovery' })}>
          私密同步与恢复
        </Row>
        <h3>登录设备</h3>
        {profile?.devices.map((d) => (
          <div className="between" key={d.id}>
            <Smartphone size={18} />
            <span>
              {d.name} · {d.id.slice(-5)}
            </span>
            {d.id === user.deviceId ? (
              <small>当前设备</small>
            ) : (
              <button
                className="link danger"
                disabled={busy}
                onClick={() =>
                  ask(
                    '撤销这台设备？',
                    '撤销后无法再同步，但不能删除设备上已有记录。',
                    '撤销',
                    () =>
                      void run(async () => {
                        await request('devices/revoke', { id: d.id }, user)
                        set({ ...profile, devices: profile.devices.filter((x) => x !== d) })
                      }),
                  )
                }
              >
                撤销
              </button>
            )}
          </div>
        ))}
        <Toggle
          label="在这台手机接收通知"
          checked={journal.pref.deviceIds?.includes(user.deviceId) ?? false}
          onClick={() => {
            const list = journal.pref.deviceIds || []
            void journal.field(
              'deviceIds',
              list.includes(user.deviceId)
                ? list.filter((i) => i !== user.deviceId)
                : [...list, user.deviceId],
            )
          }}
        />
        <label>
          账号时区
          <input value={zone} placeholder="Asia/Shanghai" onChange={(e) => select(e.target.value)} />
        </label>
        <button
          className="soft"
          disabled={busy}
          onClick={() =>
            run(async () => {
              let valid
              try {
                valid = Intl.DateTimeFormat('en', { timeZone: zone.trim() }).resolvedOptions().timeZone
              } catch {
                throw Error('请输入有效的时区名称')
              }
              if (await journal.field('timeZone', valid)) return '时区已更新，历史发生日保持不变'
            })
          }
        >
          应用时区
        </button>
        <button
          className="soft full"
          disabled={busy}
          onClick={() =>
            ask(
              '退出当前账号？',
              '未同步记录保留在本机，重新登录后可继续。若当前离线，请在其他设备上移除这台设备。',
              '退出',
              () => void run(() => quit(false)),
            )
          }
        >
          退出登录
        </button>
        <details>
          <summary>注销账号</summary>
          <div className="stack">
            <p>
              将删除云端普通记录、已同步的私密资料及整理结果，并停止同步与提醒。未并入的本机记录会保留，请先导出备份。
            </p>
            <button className="soft" onClick={() => push({ page: 'export' })}>
              导出记录
            </button>
            <button
              className="soft"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await request('auth/code', { email: user.email })
                  return '请查收验证码'
                })
              }
            >
              获取注销验证码
            </button>
            <input
              aria-label="注销验证码"
              inputMode="numeric"
              value={code}
              onChange={(e) => enter(e.target.value)}
            />
            <button
              className="soft danger"
              disabled={!code || busy}
              onClick={() =>
                ask(
                  '永久注销账号？',
                  '未同步变更也会丢失，确认后无法撤销。',
                  '注销',
                  () => void run(() => quit(true)),
                )
              }
            >
              确认注销
            </button>
          </div>
        </details>
        {status}
      </div>
    </Sheet>
  )
}

export function Account() {
  return useApp().journal.session ? <SignedIn /> : <Login />
}
export function Recovery() {
  const { journal, push, notify, clear } = useApp()
  const user = journal.session
  const [ready, show] = useState(false)
  const [create, mode] = useState(false)
  const [code, enter] = useState('')
  const [generated, reveal] = useState('')
  const [pair, select] = useState('')
  const [include, choose] = useState(false)
  const [other, devices] = useState<Profile['devices']>([])
  const { run, status, busy } = useOperation()
  const secret = journal.secret
  useEffect(
    () => () => {
      if (ready) journal.lock()
    },
    [ready],
  )
  function resolve(remote: boolean) {
    void run(async () => {
      const conflict = secret?.conflict
      if (!conflict || !secret) return
      if (
        await journal.change((s) => ({
          ...withPrivate(
            s,
            remote
              ? conflict.book
              : {
                  data: {
                    entries: s.data.entries.filter((e) => e.private),
                    plans: s.data.plans.filter((p) => p.private),
                    chains: s.data.chains.filter((c) => c.private),
                  },
                  omitted: s.pref.omitted.filter((k) =>
                    s.data.entries.some((e) => e.private && k.endsWith('-' + e.id)),
                  ),
                },
          ),
          secret: { key: secret.key, version: conflict.version, previous: conflict.book },
          meta: { ...(s.meta || fresh()), dirty: true },
        }))
      ) {
        notify('已选择版本，解锁后继续同步')
        clear()
      }
    })
  }
  return (
    <Sheet title="私密同步与恢复">
      <div className="stack account">
        <KeyRound size={32} />
        {!user ? (
          <Row onClick={() => push({ page: 'account' })}>先登录同一账号</Row>
        ) : !ready ? (
          <>
            <p>先通过本机验证，再查看或设置私密同步。只有已授权的设备可以读取内容。</p>
            <p className="hint">
              云端仅保存加密内容，无法读取正文（可见同步时间与空间占用）。若丢失所有已授权设备和恢复码，将无法找回私密记录。
            </p>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (!(await journal.unlock())) throw Error('未通过设备验证')
                  show(true)
                  const info = await request<Profile>('me', {}, user)
                  devices(info.devices.filter((d) => d.id !== user.deviceId))
                  const response = await request<Response>('sync', {}, user)
                  const existing = response.items.some((r) => r.kind === 'envelope' && r.id === 'root')
                  mode(!existing)
                  if (!existing) reveal(recoveryCode())
                })
              }
            >
              验证并继续
            </button>
          </>
        ) : secret ? (
          <>
            <h2>这台设备已授权</h2>
            <p>私密资料在解锁后同步。离开私密区即锁定。</p>
            {secret.conflict && (
              <section className="stack note">
                <h3>两端私密资料有冲突</h3>
                <p>
                  本机 ·{' '}
                  {journal.data.entries
                    .filter((e) => e.private)
                    .map((e) => e.text)
                    .join('、')}
                </p>
                <p>云端 · {secret.conflict.book.data.entries.map((e) => e.text).join('、')}</p>
                <p>选择将替换另一版本的整份私密资料，包括计划与关联。</p>
                <button className="soft" onClick={() => resolve(false)}>
                  采用本机资料
                </button>
                <button className="soft" onClick={() => resolve(true)}>
                  采用云端资料
                </button>
              </section>
            )}
            {other.map((d) => (
              <Row
                key={d.id}
                onClick={() => {
                  select(d.id)
                  reveal('')
                }}
              >
                授权 {d.name} · {d.id.slice(-5)}
              </Row>
            ))}
            {pair && (
              <button
                className="soft"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const now = journal.get()
                    if (!now.secret) throw Error('请重新解锁')
                    const target = await request<Response>('sync', {}, user)
                    const previous = target.items.find((r) => r.kind === 'envelope' && r.id === pair)
                    const oneTime = recoveryCode()
                    const data = { key: now.secret.key, until: Date.now() + 600000 }
                    const change = await encryptedChange(
                      'envelope',
                      user.userId,
                      previous?.version || 0,
                      data,
                      oneTime,
                      pair,
                    )
                    if (now !== journal.get()) throw Error('请重新确认授权')
                    const saved = await request<Response>('sync', { changes: [change] }, user)
                    if (saved.conflicts.length) throw Error('设备状态已更新，请重试')
                    reveal(oneTime)
                    return '在目标手机输入下方授权码，10 分钟内有效'
                  })
                }
              >
                确认授权并生成临时码
              </button>
            )}
            {generated && <code>{generated}</code>}
          </>
        ) : (
          <>
            {create ? (
              <>
                <h3>保存恢复码</h3>
                <code>{generated}</code>
                <p>请在本机以外的安全位置保存。下方重新输入以确认。</p>
              </>
            ) : (
              <p>
                使用原恢复码，或请已授权手机在「私密同步与恢复」中选择设备 {user.deviceId.slice(-5)}{' '}
                生成临时授权码。
              </p>
            )}
            <label>
              {create ? '重新输入恢复码' : '恢复码或临时授权码'}
              <input
                type="password"
                autoComplete="off"
                value={code}
                onChange={(e) => enter(e.target.value.trim())}
              />
            </label>
            {(journal.privateShelves?.local?.data.entries.length || 0) > 0 && (
              <Toggle
                label={'同时合入本机私密记录（' + journal.privateShelves!.local.data.entries.length + ' 条）'}
                checked={include}
                onClick={() => choose(!include)}
              />
            )}
            <button
              className="primary full"
              disabled={busy || !code || (create && code !== generated)}
              onClick={() =>
                run(async () => {
                  const before = journal.get()
                  const restored = await enableVault(before, code, create, include)
                  if (
                    !(await journal.change((s) => {
                      if (s !== before) throw Error('资料已变化，请重试')
                      return restored
                    }))
                  )
                    return
                  clear()
                  notify('私密资料已加密同步')
                })
              }
            >
              {create ? '确认并启用私密同步' : '解密并合入此设备'}
            </button>
          </>
        )}
        {status}
      </div>
    </Sheet>
  )
}

type PriorVersion = { version: number; timestamp: number; device: string; value: Entry }
export function History({ entry }: { entry: Entry }) {
  const { journal } = useApp()
  const [versions, show] = useState<PriorVersion[]>()
  const { busy, run, status } = useOperation()
  const user = journal.session
  if (!user) return null
  return (
    <div className="stack">
      <button
        className="link"
        disabled={busy}
        onClick={() => {
          if (versions) {
            show(undefined)
            return
          }
          void run(async () => {
            const { versions } = await request<{ versions: PriorVersion[] }>(
              'sync',
              { history: entry.id },
              user,
            )
            const current = journal.get()
            if (current.session === user && current.data.entries.some((e) => !e.private && e.id === entry.id))
              show(versions)
          })
        }}
      >
        {versions ? '收起历史版本' : '查看历史版本'}
      </button>
      {status}
      {versions?.length === 0 && <small>暂时没有已同步的旧版本</small>}
      {versions?.map((row) => (
        <article className="note" key={row.version}>
          <small>
            {row.timestamp ? new Date(row.timestamp * 1000).toLocaleString() : '未知时间'}
            {row.device ? ' · ' + row.device.slice(-5) : ''}
          </small>
          <p>
            {row.value.date} {row.value.text}
          </p>
        </article>
      ))}
    </div>
  )
}

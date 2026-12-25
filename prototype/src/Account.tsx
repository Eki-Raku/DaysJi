import type { Entry, Plan } from './types'
import { useContext, useEffect, useState } from 'react'
import { Sheet, SheetDepth, Toggle } from './ui'
import { useApp } from './store'
import { useOperation } from './operation'
import { EmailCodeButton } from './EmailCodeButton'
import type { Journal } from './journal'
import { native } from './native'
import { uid } from './model'
import { receivesNotifications } from './reminderTargets'
import {
  fresh,
  completionConflict,
  isReviewCoverRow,
  type Row as Item,
  type Session,
} from './replica'
import {
  request, requestSync, signIn, signOut, previewImport, prepareImport, resolveConflict, resolveTransferPlan, getRows,
} from './sync'
import { mergedPreviews, type Decisions, type Review } from './syncReview'
import { Cloud, KeyRound, Mail, RefreshCw, Smartphone } from 'lucide-react'
import './login.css'

const defaultDevice = () => (/Android/.test(navigator.userAgent) ? 'Android 手机' : 'iPhone')

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12.24 10.285V14.4h6.806c-.275 1.765-2.056 5.174-6.806 5.174-4.095 0-7.439-3.389-7.439-7.574s3.345-7.574 7.439-7.574c2.33 0 3.891.989 4.785 1.849l3.254-3.138C18.189 1.186 15.479 0 12.24 0c-6.635 0-12 5.365-12 12s5.365 12 12 12c6.926 0 11.52-4.869 11.52-11.726 0-.788-.085-1.39-.189-1.989H12.24z" />
    </svg>
  )
}

function Login({ mode }: { mode: 'choose' | 'email' }) {
  const { journal, clear, notify, push } = useApp()
  const [email, mail] = useState('')
  const [code, enter] = useState('')
  const [login, verified] = useState<Session>()
  const [remote, preview] = useState<Item[]>([])
  const [decisions, decide] = useState<Decisions>({})
  const comparison = login && previewImport(journal.get(), login, remote)
  const cloudRows = new Set(comparison?.server)
  const resuming = !!(login && journal.shelves?.[login.userId]?.meta?.importing)
  const [device, name] = useState(defaultDevice)
  const { busy, run, status, clearMessage } = useOperation()
  const verify = async (user: Session) => {
    const { items } = await requestSync(user)
    preview(items)
    decide({})
    verified(user)
  }
  const resetLogin = () => {
    if (busy) return
    verified(undefined)
    preview([])
    decide({})
  }
  const connect = (merge: boolean) =>
    run(async () => {
      if (!login) return
      const before = journal.get()
      const prepared = merge && !resuming ? await prepareImport(before, login, remote, decisions) : undefined
      if (!(await journal.change((s) => {
        if (s !== before) throw Error('本机资料已变化，请重新核对')
        return signIn(s, login, merge, prepared)
      }))) return
      clear()
      notify('已登录，正在核对云端记录')
    })
  const title = login ? '同步本机记录' : mode === 'email' ? '邮箱登录' : '登录'
  return (
    <Sheet title={title} onClose={mode === 'choose' && login ? resetLogin : undefined}>
      {login ? (
        <div className="stack account login-merge">
          <div className="login-merge-head">
            <span className="login-badge" aria-hidden="true">
              <Cloud size={26} />
            </span>
            <h2>合入本机记录？</h2>
            <strong className="login-account-pill">{login.email}</strong>
          </div>
          {comparison && (
            <>
              <ImportRows title="将合入的本机资料" rows={comparison.local} />
              <ImportRows title="此账号的云端资料" rows={comparison.server} />
              <ImportRows title="此账号在本机保留的资料" rows={comparison.target.filter((row) =>
                !cloudRows.has(row))} optional />
            </>
          )}
          <p className="hint">
            草稿与私密记录仅保存在本机。历史记录不会自动发给 AI。暂不合入时，退出账号可查看本机记录。
          </p>
          {!resuming && comparison && (
            <ReviewChoices reviews={comparison.reviews} choices={decisions} choose={decide} />
          )}
          <div className="login-merge-actions">
            <button
              type="button"
              className="primary full"
              disabled={busy || (!resuming && !!comparison?.reviews.some(({ key }) => !decisions[key]))}
              onClick={() => connect(true)}
            >
              {resuming ? '继续上次合入' : '合入此账号'}
            </button>
            <button type="button" className="soft full" disabled={busy} onClick={() => connect(false)}>
              暂不合入，进入账号
            </button>
          </div>
          {status}
        </div>
      ) : mode === 'email' ? (
        <div className="stack account login-email">
          <div className="login-address">
            <label>
              邮箱
              <input
                type="email"
                autoComplete="email"
                inputMode="email"
                placeholder="name@example.com"
                readOnly={busy}
                value={email}
                onChange={(e) => {
                  clearMessage()
                  mail(e.target.value)
                  enter('')
                }}
              />
            </label>
            <EmailCodeButton email={email} busy={busy} run={run} />
          </div>
          <div className="login-group">
            <label>
              邮箱验证码
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="输入邮件中的验证码"
                value={code}
                onChange={(e) => enter(e.target.value.trim())}
              />
            </label>
            <label>
              设备名称
              <input maxLength={48} value={device} onChange={(e) => name(e.target.value)} />
            </label>
            <button
              type="button"
              className="primary full"
              disabled={busy || !code || !device.trim()}
              onClick={() =>
                run(async () => {
                  const user = await request<Session>('auth/login', {
                    email: email.trim(),
                    code,
                    device: device.trim(),
                  })
                  await verify(user)
                })
              }
            >
              验证并继续
            </button>
          </div>
          {status}
          <small className="hint">首次登录将创建账号。</small>
        </div>
      ) : (
        <div className="stack account login-sheet">
          <div className="login-methods">
            <button
              type="button"
              className="login-method"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const user = await native('googleAuth', { device: defaultDevice() })
                  if (!user?.token) throw Error('登录未完成，请重试')
                  await verify({ ...user, provider: 'google' })
                })
              }
            >
              <span className="login-method-icon" aria-hidden="true">
                <GoogleMark />
              </span>
              <span className="login-method-label">使用 Google 登录</span>
              <span className="login-method-tail" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="login-method"
              disabled={busy}
              onClick={() => push({ page: 'account', id: 'email' })}
            >
              <span className="login-method-icon" aria-hidden="true">
                <Mail size={19} />
              </span>
              <span className="login-method-label">使用邮箱登录</span>
              <span className="login-method-tail" aria-hidden="true" />
            </button>
          </div>
          {status}
        </div>
      )}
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
function ImportRows({ title, rows, optional = false }: {
  title: string
  rows: Item[]
  optional?: boolean
}) {
  const live = rows.filter((row) => !row.deleted && row.value &&
    !(row.value as { private?: boolean }).private)
  if (optional && !live.length) return null
  const entries = new Map(live.filter((row) => row.kind === 'entry').map((row) => [row.id, label(row)]))
  return (
    <section className="note stack">
      <strong>{title}</strong>
      {!live.length && <small>没有可合入的资料</small>}
      {live.map((row) => {
        const value = row.value as { source?: string; completed?: string[]; ids?: string[]; target?: string }
        const relations = [
          ['来源', value.source ? [value.source] : []],
          ['完成记录', value.completed || []],
          ['关联记录', value.ids || []],
        ] as const
        return (
          <div key={row.kind + '/' + row.id}>
            <small>{row.kind === 'entry' ? '记录' : row.kind === 'plan' ? '计划' :
              isReviewCoverRow(row) ? '封面' : '事件链'}</small>
            <p>{isReviewCoverRow(row) ? value.target : label(row)}</p>
            {relations.map(([name, ids]) => {
              const linked = ids.flatMap((id) => entries.get(id) || [])
              return linked.length > 0 && <small key={name}>{name} · {linked.join('、')}</small>
            })}
          </div>
        )
      })}
    </section>
  )
}
function ReviewChoices({ reviews, choices, choose }: {
  reviews: (Review & { deletion?: boolean })[]
  choices: Decisions
  choose: (choices: Decisions) => void
}) {
  const previews = mergedPreviews(reviews, choices)
  return reviews.map(({ key, local, remote, similar, deletion }) => (
    <section className="note stack" key={key}>
      <strong>{deletion ? '一端已删除，另一端有修改' : similar ? '疑似重复记录' : '同一条内容在两处有修改'}</strong>
      <small>本机版本</small>
      <p>{label(local)}</p>
      <small>云端版本</small>
      <p>{label(remote)}</p>
      <select aria-label="选择保留的版本" value={choices[key] || ''}
        onChange={(e) => choose({ ...choices, [key]: e.target.value as Decisions[string] })}>
        <option value="" disabled>请选择处理方式</option>
        {deletion ? (
          <>
            <option value="remote">保留删除结果</option>
            <option value="both">将改稿另存为新私密记录</option>
          </>
        ) : (
          <>
            {(!similar || !remote?.value) && <option value="local">保留本机版本</option>}
            {(!similar || !local?.value) && <option value="remote">保留云端版本</option>}
            {local?.value && remote?.value && !isReviewCoverRow(local) && <option value="both">保留两份</option>}
            {local?.kind === 'entry' && remote?.kind === 'entry' && remote.value && local.value &&
              <option value="merge">合并原文</option>}
          </>
        )}
      </select>
      {previews.has(key) && (
        <>
          <small>合并后的原文</small>
          <p style={{ whiteSpace: 'pre-wrap' }}>{previews.get(key)}</p>
        </>
      )}
    </section>
  ))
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
      <h3>{pair ? '核对同一期的完成记录' : '两台设备都修改了这项内容'}</h3>
      <small>
        本机 · {journal.session?.deviceId.slice(-5)}{' '}
        {source.meta?.modified && new Date(source.meta.modified).toLocaleString()}
      </small>
      <p>{pair ? [pair.here.date, pair.here.text].join(' · ') : label(own)}</p>
      {pair && <small>本机下期 · {pair.plan.done ? '计划结束' : pair.plan.due || '无'}</small>}
      <small>
        云端 · {row.device?.slice(-5)} {row.timestamp && new Date(row.timestamp * 1000).toLocaleString()}
      </small>
      <p>{pair ? [pair.there.date, pair.there.text].join(' · ') : label(row)}</p>
      {pair && <small>云端下期 · {pair.remote.done ? '计划结束' : pair.remote.due || '无'}。确认后仅保留所选完成日和对应下期。</small>}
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

function hasPendingSync(s: Journal) {
  const meta = s.meta || fresh()
  return !!(meta.dirty || !meta.synced || meta.importing || meta.legacyMissing ||
    meta.conflicts.length || meta.removed.length || meta.optOut || meta.clear ||
    Object.keys(meta.deletions || {}).length || Object.keys(meta.transfers || {}).length)
}

function SignedIn({ confirmExit }: { confirmExit: boolean }) {
  const { journal, network, ask, clear, setToast, push, pop } = useApp()
  const user = journal.session!
  const devices = network.devices
  useEffect(() => { if (!confirmExit) return network.refreshDevices() }, [user, confirmExit])
  const { busy, run, status } = useOperation()
  const [code, enter] = useState('')
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const zones = new Map([
    ['Asia/Shanghai','北京'],['Asia/Hong_Kong','香港'],['Asia/Taipei','台北'],['Asia/Tokyo','东京'],
    ['Asia/Singapore','新加坡'],['Europe/London','伦敦'],['America/New_York','纽约'],
    ['America/Los_Angeles','洛杉矶'],['Australia/Sydney','悉尼'],['UTC','协调世界时'],
  ])
  const [zone, select] = useState(journal.pref.timeZone || deviceZone)
  const [customZone,custom] = useState(zone !== deviceZone && !zones.has(zone))
  const meta = journal.meta || fresh()
  const waitingPlans = [...new Map(Object.values(meta.blockedTransfers ?? {}).flat().map((row) => [row.id, row])).values()]
  function resolvePlan(row: Item, choice: 'move' | 'detach' | 'cancel') {
    void run(async () => {
      const movesLocally = choice === 'move'
      if (movesLocally && !journal.isUnlocked() && !await journal.unlock()) return
      try {
        const before = journal.get()
        if (before.session !== user) throw Error('账号已更改')
        const next = await resolveTransferPlan(before, row, choice)
        if (!await journal.change((s) => {
          if (s !== before) throw Error('资料已变化，请重新核对')
          return next
        }, movesLocally)) return
        if (!Object.keys(next.meta?.blockedTransfers ?? {}).length) await network.sync()
      } finally {
        if (movesLocally) await journal.lock()
      }
    })
  }
  const quit = async (remove: boolean) => {
    if (remove && !(await journal.unlock())) throw Error('注销前需验证本人身份')
    try {
      if (remove && user.provider === 'google') {
        await native('googleAuth', { device: defaultDevice(), token: user.token })
        if (!journal.isUnlocked() && !(await journal.unlock())) throw Error('账号已注销，请验证后清理本机资料')
      } else if (remove) await request('account/delete', { code }, user)
      const saved = await journal.change((s) => {
        if (s.session !== user) throw Error('登录状态已变化')
        return signOut(s, remove)
      }, remove)
      if (!saved) throw Error(remove ? '云端已注销，本机清理未完成' : '请重试退出本机账号')
      clear()
      setToast({ text: remove ? '账号已注销' : '已回到本机记录', exitReceipt: true })
      if (!remove) void request('logout', {}, user).catch(() => {})
    } finally {
      if (remove) journal.lock()
    }
  }
  const waitingToSync = network.running || hasPendingSync(journal.get())
  if (confirmExit) return (
    <Sheet title="退出当前账号？" onClose={() => { if (!busy) pop() }}>
      <div className="account stack">
        <p>{waitingToSync ? '还有待同步资料。可先继续同步，也可将资料留在本机。' : '退出后将回到本机记录。'}</p>
        <p className="hint">留在本机的账号资料，需重新登录同一账号后才能查看。</p>
        {network.error && <p role="alert">{network.error}</p>}
        <button className="primary full" disabled={busy || network.running} onClick={() => run(async () => {
          const synced = await network.sync()
          const current = journal.get()
          if (current.session !== user) return
          if (!synced) throw Error('同步未完成，请重试')
          return hasPendingSync(current) ? '仍有待核对资料，请取消退出，处理冲突后再同步。' : '同步已确认。'
        })}>{network.running ? '正在同步…' : '继续同步'}</button>
        <button className="soft full" disabled={busy} onClick={() => run(() => quit(false))}>
          {waitingToSync ? '保留在本机后退出' : '退出登录'}
        </button>
        <button className="soft full" disabled={busy} onClick={() => pop()}>取消</button>
        {status}
      </div>
    </Sheet>
  )
  return (
    <Sheet title="账号与同步">
      <div className="account stack">
        <h2>{user.email}</h2>
        <p>
          {network.running
            ? network.progress || '正在同步…'
            : network.error ||
              (meta.conflicts.length || meta.removed.length ? '有冲突' :
                Object.keys(meta.transfers || {}).length ? '待撤回云端普通副本' :
                meta.legacyMissing ? '本机缺少部分旧记录，请在原设备核对后再同步' : meta.dirty ? '待同步' : meta.synced ? '已同步' : '待同步')}
        </p>
        {!!Object.keys(meta.transfers || {}).length && (
          <div className="note">
            <p>私密记录已保存在本机。云端普通副本撤回前，其他设备仍可能看到原文。</p>
          </div>
        )}
        {waitingPlans.map((row) => {
          const plan = row.value as Plan
          return <div className="stack" key={row.id}>
            <strong>另一台设备更改了关联计划</strong>
            <p>{plan.title} · {plan.due}</p>
            <button className="primary full" disabled={busy || network.running}
              onClick={() => resolvePlan(row, 'move')}>一起移入私密区</button>
            <button className="soft" disabled={busy || network.running}
              onClick={() => ask('保留普通计划？', '解除关联后，计划内容在普通区仍然可见。', '解除关联', () => resolvePlan(row, 'detach'))}>解除关联，保留普通计划</button>
            <button className="link" disabled={busy || network.running}
              onClick={() => ask('取消关联计划？', plan.title, '取消计划', () => resolvePlan(row, 'cancel'))}>取消计划</button>
          </div>
        })}
        <small>{meta.synced ? '上次同步 · ' + new Date(meta.synced).toLocaleString() : '尚无同步记录'}</small>
        <button className="primary full" disabled={network.running} onClick={network.sync}>
          <RefreshCw size={17} />
          立即同步
        </button>
        {meta.conflicts
          .filter((c) => {
            if (c.kind !== 'entry') return true
            const pair = completionConflict(meta, journal.data, c)
            return !pair || !meta.conflicts.some((item) => item.kind === 'plan' && item.id === pair.plan.id)
          })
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
        <h3>登录设备</h3>
        {devices?.failed ? (
          <div className="between">
            <span className="hint" role="status">未能更新设备列表</span>
            <button className="link" disabled={busy || network.running} onClick={network.refreshDevices}>
              重新加载
            </button>
          </div>
        ) : !devices && <span className="hint" role="status">正在加载…</span>}
        {devices?.items?.map((d) => (
          <div className="between" key={d.id}>
            <Smartphone size={18} />
            <span>
              {d.name}{devices.items?.some((other)=>other.id!==d.id && other.name===d.name) && ' · '+d.id.slice(-5)}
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
                    () => void run(() => network.revokeDevice(user, d.id)),
                  )
                }
              >
                撤销
              </button>
            )}
          </div>
        ))}
        <DeviceNotifications />
        <label>
          账号时区
          <select value={customZone?'other':zone} onChange={event=>{
            custom(event.target.value==='other')
            if(event.target.value!=='other') select(event.target.value)
          }}>
            <option value={deviceZone}>本机当前时区 · {zones.get(deviceZone)||deviceZone}</option>
            {Array.from(zones, ([id,city])=>id===deviceZone?null:<option key={id} value={id}>{city}</option>)}
            <option value="other">其他时区</option>
          </select>
        </label>
        {customZone && <label>时区名称<input value={zone} placeholder="例如 Europe/Paris" onChange={(e) => select(e.target.value)} /></label>}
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
          保存时区
        </button>
        <button
          className="soft full"
          disabled={busy}
          onClick={() => push({ page: 'account', id: 'exit' })}
        >
          退出登录
        </button>
        <details>
          <summary>注销账号</summary>
          <div className="stack">
            <p>
              注销后立即删除在线库中的普通记录和整理结果，停止同步与提醒。历史备份最多保留 30 天，恢复时排除已注销账号。未并入的本机记录会保留。
            </p>
            <button className="soft" onClick={() => push({ page: 'export' })}>
              导出记录
            </button>
            {user.provider === 'google' ? <p>注销前需要再次使用同一个 Google 账号验证。</p> : <>
            <EmailCodeButton email={user.email} busy={busy} run={run} label="获取注销验证码" />
            <input
              aria-label="注销验证码"
              inputMode="numeric"
              value={code}
              onChange={(e) => enter(e.target.value)}
            />
            </>}
            <button
              className="soft danger"
              disabled={(user.provider !== 'google' && !code) || busy}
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

export function DeviceNotifications() {
  const { journal, network, notify } = useApp()
  const id = journal.session?.deviceId
  if (!id) return null
  const list = journal.pref.deviceIds ?? [id]
  const checked = receivesNotifications(journal)
  const status = network.receiverStatus
  return (
    <>
      <Toggle
        label="在这台手机接收通知"
        checked={checked}
        onClick={async () => {
          const saved = await journal.change((s) => {
            if (s.session?.deviceId !== id) throw Error('登录状态已变化')
            const receivers = s.pref.deviceIds ?? [id]
            // 接管提醒时替换旧设备。关闭时仍允许历史多选账号保留其他接收设备。
            const deviceIds = checked ? receivers.filter((item) => item !== id) : [id]
            return { ...s, pref: { ...s.pref, deviceIds } }
          })
          if (!saved || journal.get().session?.deviceId !== id) return
          const syncing = network.sync()
          if (!checked && !journal.enabled) void journal.schedule(true)
          const synced = await syncing
          if (journal.get().session?.deviceId !== id) return
          if (!synced || journal.get().meta?.dirty) notify('本机设置已保存，待联网同步')
          else if (!checked && list.length) notify('已切换到这台手机，离线设备可能仍会提醒')
        }}
      />
      {status === 'missing' && <p className="hint" role="status">账号没有有效的通知接收设备。开启上方开关，由这台手机接收通知。</p>}
      {status === 'off' && <p className="hint">已关闭通知接收。可开启上方开关，由这台手机接收通知。</p>}
      {status === 'unknown' && <p className="hint" role="status">暂时无法确认通知接收设备。</p>}
    </>
  )
}

export function Account() {
  const { journal, layers, leaving } = useApp()
  const depth = useContext(SheetDepth)
  const layer = layers[depth] ?? (depth === layers.length ? leaving : undefined)
  if (journal.session) return <SignedIn confirmExit={layer?.id === 'exit'} />
  return <Login mode={layer?.id === 'email' ? 'email' : 'choose'} />
}
type PriorVersion = { version: number; timestamp: number; device: string; value: Entry }
export function History({ entry }: { entry: Entry }) {
  const { journal } = useApp()
  const [versions, show] = useState<PriorVersion[]>()
  const { busy, run, status } = useOperation()
  const user = journal.session
  if (!user || entry.private) return null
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
              show(versions.filter((row) => row.value?.id === entry.id && !row.value.private))
          })
        }}
      >
        {busy ? '正在查询…' : versions?.length === 0 ? '暂时没有已同步的旧版本' : versions ? '收起历史版本' : '查看历史版本'}
      </button>
      {!busy && status}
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

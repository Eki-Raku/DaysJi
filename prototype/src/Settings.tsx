import { version } from '../package.json'
import { isNative, native } from './native'
import { useOperation } from './operation'
import { partition } from './journal'
import {
  FileDown,
  Moon,
  Bell,
  LockKeyhole,
  Sparkles,
  RotateCcw,
  Fingerprint,
  BookOpen,
  Info,
} from 'lucide-react'
import { useApp, type Layer } from './store'
import { Account, DeviceNotifications, Recovery } from './Account'
import { CloudConsent, Providers } from './AiService'
import { UserRound, Cloud, Settings2 } from 'lucide-react'
import { Row, Sheet, Toggle, Segment } from './ui'
export function Settings({ layer: l }: { layer: Layer }) {
  const { pref, field, push, zone, ask, reset, notify, enabled, schedule } = useApp()
  const { journal, network } = useApp()
  if (l.page === 'appearance')
    return (
      <Sheet title="外观">
        <div className="stack">
          <Segment
            items={['系统', '浅色', '深色']}
            value={pref.theme}
            onChange={(v) => void field('theme', v as typeof pref.theme)}
          />
          {pref.theme === '系统' && (
            <p className="hint">当前跟随系统，显示为{journal.dark ? '深色' : '浅色'}。</p>
          )}
        </div>
      </Sheet>
    )
  if (l.page === 'about')
    return (
      <Sheet title="关于大世记">
        <div className="stack account">
          <div className="brand">
            <BookOpen />
            <h2>大世记</h2>
          </div>
          <p>版本 {version}</p>
          <p className="hint">
            {isNative
              ? journal.session
                ? '已登录账号，同步状态可在「账号与同步」中查看。'
                : '记录保存在这台手机上，卸载前请先导出或同步。'
              : '网页演示版。普通记录保存在当前浏览器，不跨设备同步。私密区、识别和通知仅供演示。'}
          </p>
        </div>
      </Sheet>
    )
  if (l.page === 'export') return <ExportRecords />
  if (l.page === 'account') return <Account />
  if (l.page === 'cloud') return <CloudConsent />
  if (l.page === 'providers') return <Providers key={l.id} editId={l.id} />
  if (l.page === 'recovery') return <Recovery />
  if (l.page === 'preferences')
    return (
      <Sheet title="通知偏好">
        <div className="stack">
          <DeviceNotifications />
          <div>
            {(
              [
                ['due', '到期提醒'],
                ['memory', '往年今日'],
                ['month', '月度大事记'],
                ['year', '年度大事记'],
              ] as const
            ).map(([k, name]) => (
              <Toggle
                key={k}
                label={name}
                checked={pref[k]}
                onClick={async () => {
                  if ((await field(k, !pref[k])) && !pref[k] && !enabled && isNative) void schedule(true)
                }}
              />
            ))}
          </div>
          <label>
            默认提醒时间
            <input type="time" value={pref.delivery} onChange={(e) => field('delivery', e.target.value)} />
          </label>
          {isNative ? (
            <>
              {journal.scheduleFailed ? (
                <div className="note">
                  <p role="alert">系统提醒未能更新，已保存的记录不受影响。</p>
                  <button className="soft full" onClick={() => schedule()}>重试更新提醒</button>
                </div>
              ) : !enabled && (
                <button className="primary full" onClick={() => schedule(true)}>
                  允许系统通知
                </button>
              )}
              <p className="hint">
                {journal.session && journal.pref.deviceIds && !journal.pref.deviceIds.includes(journal.session.deviceId)
                  ? '这台手机不接收通知，仍可在应用中查看提醒。'
                  : enabled
                    ? '系统通知已开启，仅提醒普通记录，锁屏隐藏内容。'
                  : '只提醒普通记录，锁屏时隐藏内容。如已拒绝通知权限，可在系统设置中开启。'}
              </p>
            </>
          ) : (
            <p className="hint">当前为网页演示，不会发送系统通知。</p>
          )}
        </div>
      </Sheet>
    )
  if (l.page === 'ai' && isNative)
    return (
      <Sheet title="本机整理">
        <div className="stack">
          <Toggle label="自动整理新记录" checked={pref.ai} onClick={() => field('ai', !pref.ai)} />
          <p>为新记录添加标签、串联事件，可在「大事记」中调整。</p>
          <p className="hint">整理在本机完成，私密记录单独处理。关闭后保留已有结果。</p>
        </div>
      </Sheet>
    )
  if (l.page === 'ai')
    return (
      <Sheet title="云端 AI">
        <div className="stack">
          <Toggle
            label="自动整理（演示）"
            checked={pref.ai}
            onClick={() => {
              if (pref.ai) {
                field('ai', false)
                notify('已关闭演示')
              } else
                ask(
                  '开启整理演示？',
                  '仅模拟新记录的标签、关联与提醒建议，不会上传内容或修改已有计划。',
                  '开启演示',
                  () => field('ai', true),
                )
            }}
          />
          <p>例如写下「给净水器换了滤芯，3 个月后再换」，保存后可查看提醒建议。</p>
          <p className="hint">网页演示未连接云端 AI，不会上传任何记录。</p>
        </div>
      </Sheet>
    )
  if (l.page === 'vault')
    return (
      <Sheet title="私密区">
        <div className="vault-center stack">
          <Fingerprint size={56} />
          <h2>解锁私密区</h2>
          <p>
            {isNative
              ? '需要验证设备身份，切到后台自动锁定。未开启私密同步时，卸载会丢失本机私密记录。'
              : '网页演示不含真实加密，刷新后清空，请勿输入真实隐私。'}
          </p>
          <button className="primary full" onClick={() => zone(true)}>
            {isNative ? '验证并打开' : '模拟解锁'}
          </button>
        </div>
      </Sheet>
    )
  return (
    <Sheet title="我的">
      <div className="stack">
        <div className="brand">
          <BookOpen />
          <h2>大世记</h2>
        </div>
        <div>
          {isNative && (
            <Row
              icon={<UserRound />}
              detail={
                journal.session
                  ? network.error
                    ? '同步失败'
                    : journal.meta?.dirty
                      ? '待同步'
                      : '已登录'
                  : '未登录'
              }
              onClick={() => push({ page: 'account' })}
            >
              账号与同步
            </Row>
          )}
          <Row icon={<LockKeyhole />} onClick={() => push({ page: 'vault' })}>
            私密区
          </Row>
          <Row
            icon={<Sparkles />}
            detail={pref.ai ? (isNative ? '已开启' : '演示已开启') : '未开启'}
            onClick={() => push({ page: 'ai' })}
          >
            {isNative ? '本机整理' : '云端 AI'}
          </Row>
          {isNative && (
            <>
              <Row
                icon={<Settings2 />}
                onClick={() => push({ page: 'providers' })}
                detail={
                  journal.providers?.items.find((i) => i.id === journal.providers?.active)?.name || '未设置'
                }
              >
                AI 服务
              </Row>
              <Row
                icon={<Cloud />}
                onClick={() => push({ page: 'cloud' })}
                detail={journal.meta?.cloud || journal.providers?.allowed ? '已开启' : '未开启'}
              >
                云端 AI
              </Row>
            </>
          )}
          <Row icon={<Bell />} onClick={() => push({ page: 'preferences' })}>
            通知偏好
          </Row>
          {isNative && (
            <Row icon={<FileDown />} onClick={() => push({ page: 'export' })}>
              导出记录
            </Row>
          )}
          <Row icon={<Moon />} detail={pref.theme} onClick={() => push({ page: 'appearance' })}>
            外观
          </Row>
          {!isNative && (
            <Row
              icon={<RotateCcw />}
              onClick={() =>
                ask('恢复初始示例？', '会清空当前记录和设置，恢复最初的示例内容。', '恢复示例', reset)
              }
            >
              恢复示例数据
            </Row>
          )}
          <Row icon={<Info />} onClick={() => push({ page: 'about' })}>
            关于大世记
          </Row>
        </div>
      </div>
    </Sheet>
  )
}

function ExportRecords() {
  const { journal, ask } = useApp()
  const { run, status, busy } = useOperation()
  const save = (privateScope: boolean) =>
    run(async () => {
      const user = journal.get().session?.userId
      if (privateScope) {
        journal.lock()
        if (!(await journal.unlock())) throw Error('导出已取消')
      }
      try {
        const current = journal.get()
        if (user !== current.session?.userId) throw Error('账号已切换，请重新选择')
        const { data } = partition(current, privateScope)
        if (!data.entries.length) throw Error('这个分区暂时没有可导出的记录')
        const records = data.entries.map(({ draftChain, draftRemind, ...e }) => e)
        const text = JSON.stringify({ format: 'daysji.entries.1', records }, null, 2)
        await native('exportRecords', { private: privateScope, text })
      } finally {
        if (privateScope) journal.lock()
      }
    })
  return (
    <Sheet title="导出记录">
      <div className="stack account">
        <h2>{journal.session?.email || '本机记录'}</h2>
        <p>导出已保存的原文、日期和分类信息（JSON 文件）。不含草稿、照片、密钥和恢复码。</p>
        <button className="primary full" disabled={busy} onClick={() => save(false)}>
          导出普通记录
        </button>
        <button
          className="soft full"
          disabled={busy}
          onClick={() =>
            ask(
              '导出全部私密记录？',
              '需要再次验证身份。任何拿到导出文件的人都能阅读内容，请妥善保管。',
              '验证并导出',
              () => void save(true),
            )
          }
        >
          单独导出私密记录
        </button>
        <p className="hint">不包含计划或完整关联，暂不支持导入还原。</p>
        {status}
      </div>
    </Sheet>
  )
}

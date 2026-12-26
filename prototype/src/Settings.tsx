import { About, type InfoPage } from './About'
import { isNative, native } from './native'
import { useOperation } from './operation'
import { partition } from './journal'
import { storageStatus } from './localStore'
import { FileDown, Moon, Bell, LockKeyhole, Sparkles, RotateCcw, Fingerprint, Info } from 'lucide-react'
import { useApp, type Layer } from './store'
import { Account, DeviceNotifications } from './Account'
import { receivesNotifications } from './reminderTargets'
import { Providers } from './AiService'
import { UserRound, Settings2 } from 'lucide-react'
import { Row, Sheet, Toggle, Segment, TimeField } from './ui'
import './settings.css'

export function Settings({ layer: l }: { layer: Layer }) {
  const { pref, field, push, zone, ask, reset, notify, enabled, schedule } = useApp()
  const { journal, network } = useApp()
  if (l.page === 'appearance')
    return (
      <Sheet title="外观">
        <div className="settings-root">
          <Segment
            items={['系统', '浅色', '深色']}
            value={pref.theme}
            onChange={(v) => void field('theme', v as typeof pref.theme)}
          />
        </div>
      </Sheet>
    )
  if (l.page === 'about') return <About section={l.id as InfoPage | undefined} />
  if (l.page === 'export') return <ExportRecords />
  if (l.page === 'account') return <Account />
  if (l.page === 'providers') return <Providers key={l.id} editId={l.id} />
  if (l.page === 'preferences')
    return (
      <Sheet title="通知偏好">
        <div className="settings-root">
          {journal.session?.deviceId && (
            <div className="settings-group">
              <DeviceNotifications />
            </div>
          )}
          <div className="settings-group">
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
          <label className="settings-field">
            默认提醒时间
            <TimeField
              label="默认提醒时间"
              value={pref.delivery}
              onChange={(time) => {
                if (!time) return notify('已保留原提醒时间')
                void field('delivery', time)
              }}
            />
          </label>
          {isNative ? (
            <>
              {journal.scheduleFailed ? (
                <div className="note settings-alert">
                  <p role="alert">系统提醒未能更新，已保存的记录不受影响。</p>
                  <button className="soft full" onClick={() => schedule()}>
                    重试更新提醒
                  </button>
                </div>
              ) : (
                !enabled && (
                  <button className="primary full" onClick={() => schedule(true)}>
                    允许系统通知
                  </button>
                )
              )}
              <p className="hint">
                {!receivesNotifications(journal)
                  ? '这台手机已关闭通知，仍可在应用内查看。'
                  : enabled
                    ? '已开启通知；仅提醒普通记录，锁屏隐藏内容。'
                    : '仅提醒普通记录，锁屏隐藏内容。如已拒绝权限，可在系统设置中开启。'}
              </p>
            </>
          ) : (
            <p className="hint">网页演示不发送系统通知。</p>
          )}
        </div>
      </Sheet>
    )
  if (l.page === 'ai' && isNative)
    return (
      <Sheet title="本机整理">
        <div className="settings-root">
          <div className="settings-group">
            <Toggle label="自动整理新记录" checked={pref.ai} onClick={() => field('ai', !pref.ai)} />
          </div>
          <p className="hint">仅在本机为新记录整理标签与关联，私密记录单独处理；关闭后保留已有结果。</p>
        </div>
      </Sheet>
    )
  if (l.page === 'ai')
    return (
      <Sheet title="AI 服务">
        <div className="settings-root">
          <div className="settings-group">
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
                    '仅在本地模拟新记录的标签、关联与提醒建议，不会上传内容。',
                    '开启演示',
                    () => field('ai', true),
                  )
              }}
            />
          </div>
          <p className="hint">仅在本地模拟整理与提醒建议，不会上传任何记录。</p>
        </div>
      </Sheet>
    )
  if (l.page === 'vault')
    return (
      <Sheet title="私密区">
        <div className="settings-vault">
          <Fingerprint size={52} aria-hidden="true" />
          <h2>解锁私密区</h2>
          <p>
            {isNative
              ? '私密记录仅保存在本机，验证设备身份后查看，切到后台自动锁定。卸载会丢失本机私密记录。'
              : '网页演示不含加密，刷新后清空，请勿输入真实隐私。'}
          </p>
          <button className="primary full" onClick={() => zone(true)}>
            {isNative ? '验证并打开' : '模拟解锁'}
          </button>
        </div>
      </Sheet>
    )
  return (
    <Sheet title="设置">
      <div className="settings-root">
        <div className="settings-group">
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
        </div>
        <div className="settings-group">
          <Row
            icon={<Sparkles />}
            detail={pref.ai ? (isNative ? '已开启' : '演示已开启') : '未开启'}
            onClick={() => push({ page: 'ai' })}
          >
            {isNative ? '本机整理' : 'AI 服务'}
          </Row>
          {isNative && (
            <Row
              icon={<Settings2 />}
              onClick={() => push({ page: 'providers' })}
              detail={journal.meta?.cloud || journal.providers?.allowed ? '已开启'
                : journal.providers?.items.length ? '已配置，未开启' : '未开启'}
            >
              AI 服务
            </Row>
          )}
          <Row icon={<Bell />} onClick={() => push({ page: 'preferences' })}>
            通知偏好
          </Row>
          <Row icon={<Moon />} detail={pref.theme} onClick={() => push({ page: 'appearance' })}>
            外观
          </Row>
        </div>
        <div className="settings-group">
          {isNative && (
            <Row icon={<FileDown />} onClick={() => push({ page: 'export' })}>
              导出记录
            </Row>
          )}
          {isNative && storageStatus().incremental && !storageStatus().obsolete && (
            <Row
              icon={<RotateCcw />}
              onClick={() => ask('写回兼容格式？', '仅在需要回退应用版本前使用。验证身份后，将本机全部账号的最新记录写回旧格式。需要额外存储空间。', '验证并转换', () => void journal.rollback())}
            >
              存储格式回退
            </Row>
          )}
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
        if (!data.entries.length) throw Error('暂无可导出的记录')
        const records = data.entries.map(({ draftChain, draftRemind, ...e }) => e)
        const text = JSON.stringify({ format: 'daysji.entries.1', records }, null, 2)
        await native('exportRecords', { private: privateScope, text })
      } finally {
        if (privateScope) journal.lock()
      }
    })
  return (
    <Sheet title="导出记录">
      <div className="settings-root account">
        <span className="settings-scope">{journal.session?.email || '本机记录'}</span>
        <p className="hint">仅导出已保存的原文、日期与分类，不含草稿、照片、计划和服务密钥。</p>
        <div className="settings-actions">
          <button className="primary full" disabled={busy} onClick={() => save(false)}>
            导出普通记录
          </button>
          <button
            className="soft full"
            disabled={busy}
            onClick={() =>
              ask(
                '导出全部私密记录？',
                '需再次验证身份。导出文件为明文，任何人获取后均可阅读，请妥善保管。',
                '验证并导出',
                () => void save(true),
              )
            }
          >
            单独导出私密记录
          </button>
        </div>
        <p className="hint">导出文件为明文，暂不支持导入还原。</p>
        {status}
      </div>
    </Sheet>
  )
}

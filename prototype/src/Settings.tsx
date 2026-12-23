import { isNative } from './native'
import { Moon, Bell, LockKeyhole, Sparkles, RotateCcw, Fingerprint, BookOpen } from 'lucide-react'
import { useApp, type Layer } from './store'
import { Row, Sheet, Toggle } from './ui'
export function Settings({ layer: l }: { layer: Layer }) {
  const { pref, field, push, zone, ask, reset, notify, enabled, schedule } = useApp()
  if (l.page === 'preferences')
    return (
      <Sheet title="通知偏好">
        <div className="stack">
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
              {!enabled && (
                <button className="primary full" onClick={() => schedule(true)}>
                  允许系统通知
                </button>
              )}
              <p className="hint">
                {enabled ? '系统通知已开启。' : '系统通知未开启。若已拒绝，请前往系统设置开启。'}
                只提醒普通记录，锁屏隐藏内容。最多安排 48 条，优先保留到期提醒，打开应用时更新。
              </p>
            </>
          ) : (
            <p className="hint">设置保存在本浏览器，不会发出系统通知。关闭提醒不影响应用内清单与回顾。</p>
          )}
        </div>
      </Sheet>
    )
  if (l.page === 'ai' && isNative)
    return (
      <Sheet title="本机整理">
        <div className="stack">
          <Toggle label="自动整理新记录" checked={pref.ai} onClick={() => field('ai', !pref.ai)} />
          <p>根据原文中的对象和动作添加标签，把同一件事的记录连起来。可在「脉络」调整归属。</p>
          <p className="hint">
            使用本机规则，不连接云端 AI。关闭后保留已有整理结果。私密区仍在本机独立整理。
          </p>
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
                  '仅在本机用关键词模拟新记录的标签、关联和周期建议。不会上传内容或修改计划。',
                  '开启演示',
                  () => field('ai', true),
                )
            }}
          />
          <p>写下「今天给净水器换了滤芯，3 个月后再换」，保存后可以查看提醒建议。</p>
          <p className="hint">本原型没有连接模型服务，历史记录与私密内容不会发送到云端。</p>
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
              ? '用设备身份验证打开。私密记录只在本机加密保存，切到后台自动锁定。卸载后无法恢复。'
              : '这里仅模拟解锁与分区，不含真实认证或加密。私密记录刷新后清空，请勿输入真实隐私。'}
          </p>
          <button className="primary full" onClick={() => zone(true)}>
            {isNative ? '验证并打开' : '模拟解锁'}
          </button>
          <small>点右上角锁形图标返回普通区</small>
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
          <Row icon={<Bell />} onClick={() => push({ page: 'preferences' })}>
            通知偏好
          </Row>
          <div className="flex dark-mode">
            <Moon size={21} />
            <Toggle label="深色模式" checked={pref.dark} onClick={() => field('dark', !pref.dark)} />
          </div>
          {!isNative && (
            <Row
              icon={<RotateCcw />}
              onClick={() =>
                ask(
                  '恢复初始示例？',
                  '会清空当前浏览器中的原型记录和偏好，恢复最初的演示内容。',
                  '恢复示例',
                  reset,
                )
              }
            >
              恢复示例数据
            </Row>
          )}
        </div>
        <p className="hint">
          {isNative
            ? '离线版 0.1.0 · 数据仅保存在这台设备，不会同步到其他设备。卸载应用将删除记录。'
            : 'Web 交互原型 · 普通记录保存在此浏览器，无跨设备同步。AI、纸页识别、私密认证与通知仅作演示。'}
        </p>
      </div>
    </Sheet>
  )
}

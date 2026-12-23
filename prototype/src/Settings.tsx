import { Moon, Bell, LockKeyhole, Sparkles, RotateCcw, Fingerprint, BookOpen } from 'lucide-react'
import { useApp, type Layer } from './store'
import { Row, Sheet, Toggle } from './ui'
export function Settings({ layer: l }: { layer: Layer }) {
  const { pref, field, push, zone, ask, reset, notify } = useApp()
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
              <Toggle key={k} label={name} checked={pref[k]} onClick={() => field(k, !pref[k])} />
            ))}
          </div>
          <label>
            默认提醒时间
            <input type="time" value={pref.delivery} onChange={(e) => field('delivery', e.target.value)} />
          </label>
          <p className="hint">设置保存在本浏览器，不会发出系统通知。关闭提醒不影响应用内清单与回顾。</p>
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
          <p>这里仅模拟解锁与分区，不含真实认证或加密。私密记录刷新后清空，请勿输入真实隐私。</p>
          <button className="primary full" onClick={() => zone(true)}>
            模拟解锁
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
            detail={pref.ai ? '演示已开启' : '未开启'}
            onClick={() => push({ page: 'ai' })}
          >
            云端 AI
          </Row>
          <Row icon={<Bell />} onClick={() => push({ page: 'preferences' })}>
            通知偏好
          </Row>
          <div className="flex dark-mode">
            <Moon size={21} />
            <Toggle label="深色模式" checked={pref.dark} onClick={() => field('dark', !pref.dark)} />
          </div>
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
        </div>
        <p className="hint">
          Web 交互原型 · 普通记录保存在此浏览器，无跨设备同步。AI、纸页识别、私密认证与通知仅作演示。
        </p>
      </div>
    </Sheet>
  )
}

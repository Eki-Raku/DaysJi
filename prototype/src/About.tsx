import { useEffect, useRef, useState } from 'react'
import { BookText, FileCheck2, Github, History, MessageSquare, ShieldCheck } from 'lucide-react'
import reactNotice from '../node_modules/react/LICENSE?raw'
import domNotice from '../node_modules/react-dom/LICENSE?raw'
import lucideNotice from '../node_modules/lucide-react/LICENSE?raw'
import { Brand } from './Brand'
import { isNative, native } from './native'
import { useApp } from './store'
import { Row, Sheet } from './ui'
import './about.css'

const topics = {
  history: '更新记录',
  privacy: '隐私政策',
  terms: '使用协议',
  licenses: '第三方许可',
  feedback: '问题反馈',
}
export type InfoPage = keyof typeof topics
const project = 'https://github.com/Eki-Raku/DaysJi'
type Page = 'issues' | 'releases' | 'repository'

function ProjectLink({ page, text }: { page: Page; text: string }) {
  const [error, setError] = useState(false)
  const url = project + (page === 'repository' ? '' : '/' + page)
  return (
    <>
      <Row
        icon={<Github />}
        onClick={() => {
          if (isNative) void native('openProject', { page }).catch(() => setError(true))
          else window.open(url, '_blank', 'noopener,noreferrer')
        }}
      >
        {text}
      </Row>
      {error && (
        <p className="about-alert" role="alert">
          浏览器未能打开，请复制地址访问。{url}
        </p>
      )}
    </>
  )
}

const check = () => native('updateCheck')
type Release = Awaited<ReturnType<typeof check>>
function AndroidUpdate() {
  const [release, setRelease] = useState<Release>()
  const [busy, setBusy] = useState<'checking' | 'installing' | 'settings' | null>(null)
  const [progress, setProgress] = useState(0)
  const [permission, setPermission] = useState(false)
  const [message, tell] = useState('')
  const pending = useRef(false)
  useEffect(() => {
    if (busy !== 'installing') return
    let live = true
    const timer = setInterval(() => {
      void native('updateProgress')
        .then(({ received, total }) => {
          if (live && total > 0) setProgress(Math.min(100, Math.floor((100 * received) / total)))
        })
        .catch(() => {})
    }, 500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [busy])

  async function perform(action: NonNullable<typeof busy>) {
    if (pending.current) return
    pending.current = true
    setBusy(action)
    tell('')
    setProgress(0)
    try {
      if (action === 'checking') {
        setPermission(false)
        setRelease(undefined)
        const result = await check()
        setRelease(result)
        if (!result.available) tell(result.unpublished ? '暂无可用的公开版本' : '已是最新版本')
      } else if (action === 'settings') {
        await native('updateSettings')
        tell('开启权限后，请再次点按下载并安装。')
      } else {
        const result = await native('updateInstall')
        setPermission(result.status === 'permission')
        if (result.status === 'permission') tell('请允许大世记安装应用，再返回这里继续。')
        else {
          setRelease(undefined)
          tell('已交给系统安装，请在系统提示中确认。')
        }
      }
    } catch (error) {
      if (action !== 'settings') {
        setRelease(undefined)
        setPermission(false)
      }
      tell(error instanceof Error ? error.message : '操作未完成，请重试')
    } finally {
      setBusy(null)
      pending.current = false
    }
  }
  return (
    <section className="version-check">
      {release?.available && (
        <div className="release-note">
          <strong>发现新版本 {release.version}</strong>
          {release.size && <small> · {(release.size / 1048576).toFixed(1)} MB</small>}
          {release.notes && <p>{release.notes}</p>}
        </div>
      )}
      <button
        className="soft"
        disabled={!!busy}
        onClick={() => void perform(release?.available ? 'installing' : 'checking')}
      >
        {busy === 'checking'
          ? '检查中…'
          : busy === 'installing'
            ? progress === 100
              ? '校验安装包…'
              : '下载中 ' + progress + '%'
            : release?.available
              ? '下载并安装'
              : '检查更新'}
      </button>
      {message && <p role="status">{message}</p>}
      {permission && (
        <button className="link" disabled={!!busy} onClick={() => void perform('settings')}>
          打开安装权限设置
        </button>
      )}
    </section>
  )
}

function Info({ section }: { section: InfoPage }) {
  const { push } = useApp()
  const body = {
    history: (
      <>
        <h2>0.1.1</h2>
        <p>
          点「＋」可手动录入或识别照片。记一条时支持按住说话。大事记新增插画与摘要，AI 设置集中在「AI 服务」。
        </p>
        <h2>0.1.0</h2>
        <p>支持本机记录、搜索、回顾与周期提醒。</p>
        <div className="about-group about-copy-group">
          <ProjectLink page="releases" text="查看发布版本" />
        </div>
      </>
    ),
    privacy: (
      <>
        <h2>记录保存在何处</h2>
        <p>
          未登录时，记录与草稿仅存于本机。开启账号同步后，普通记录和提醒会同步至云端；Google
          登录使用账号标识与邮箱。
        </p>
        <p>
          私密区需验证设备身份；开启私密同步后以密文传输，恢复密钥请单独保管。主动导出的明文文件由你自行管理。
        </p>
        <h2>相机、照片与麦克风</h2>
        <p>
          照片默认在本机识别。语音在本机转写，不保存录音。可随时在系统设置中撤销权限并继续手动输入。
        </p>
        <h2>可选的云端服务</h2>
        <p>
          自动整理只发送已授权的普通记录文字。历史记录需手动选择。可在「AI 服务」关闭。
        </p>
        <p>
          照片识别默认在本机完成。开启 AI 增强后，点发送才会将编辑后的整页照片发给所选服务。可先遮盖敏感内容，放大查看不会裁掉其他部分。
          已标为私密的条目和含有这些条目的整页不会发送。发送后无法撤回，留存时间取决于接收方。
        </p>
        <p>系统通知需授予通知权限；检查更新或打开项目链接时会连接 GitHub。</p>
        <h2>管理你的资料</h2>
        <p>除非你主动删除，同步资料会保留到账号注销。注销后立即清除在线库中的账号资料。备份最多保留 30 天，从备份恢复时会排除已注销账号。</p>
        <p>你可随时编辑、导出或删除记录，在「账号与同步」管理账号。反馈时请勿附原文、密钥或个人信息。</p>
        <div className="about-group about-copy-group">
          <Row onClick={() => push({ page: 'about', id: 'feedback' })}>问题反馈</Row>
        </div>
      </>
    ),
    terms: (
      <>
        <h2>个人记录与备份</h2>
        <p>请仅录入有权使用的资料并妥善保管设备与恢复密钥；换机或卸载前请确认重要记录已备份可恢复。</p>
        <h2>识别、整理和通知</h2>
        <p>
          文字识别、语音转写与自动整理可能有误差，请核对原文与重要日期；系统权限与省电策略可能影响通知送达。
        </p>
        <h2>第三方服务</h2>
        <p>自选 AI 渠道可能按用量计费，启用前请先确认服务方的数据处理与收费规则。</p>
      </>
    ),
    licenses: (
      <>
        <h2>界面与图标</h2>
        <div className="about-details-group">
          {(
            [
              ['React', reactNotice],
              ['React DOM', domNotice],
              ['Lucide', lucideNotice],
            ] as const
          ).map(([name, notice]) => (
            <details key={name}>
              <summary>{name}</summary>
              <pre>{notice}</pre>
            </details>
          ))}
        </div>
        <h2>系统集成</h2>
        <p>
          Android 端使用 AndroidX Core 与 Credentials（Apache License 2.0）、Google ML Kit 与 Google
          Identity；iOS 端调用系统 Vision 与 Speech 框架。各组件适用其各自许可。
        </p>
      </>
    ),
    feedback: (
      <>
        <h2>反馈前请去除个人信息</h2>
        <p>请说明机型、系统与应用版本及复现步骤，勿附私密记录、密钥或含个人信息的截图。</p>
        <div className="about-group about-copy-group">
          <ProjectLink page="issues" text="提交反馈" />
          <ProjectLink page="repository" text="查看项目主页" />
        </div>
        <small className="about-note-foot">查看项目和提交反馈需要有访问权限的 GitHub 账号。</small>
      </>
    ),
  }
  return (
    <Sheet title={topics[section]}>
      <article className="info-copy">{body[section]}</article>
    </Sheet>
  )
}

export function About({ section }: { section?: InfoPage }) {
  const { push } = useApp()
  const [info, setInfo] = useState<{ version: string; build: string; platform: string }>()
  useEffect(() => {
    if (isNative && !section)
      void native('appInfo')
        .then(setInfo)
        .catch(() => {})
  }, [section])
  if (section) return <Info section={section} />
  const icons = {
    history: History,
    privacy: ShieldCheck,
    terms: FileCheck2,
    licenses: BookText,
    feedback: MessageSquare,
  }
  const groups: InfoPage[][] = [
    ['history', 'feedback'],
    ['privacy', 'terms', 'licenses'],
  ]
  return (
    <Sheet title="关于大世记">
      <div className="about-root">
        <header className="about-title">
          <Brand />
          <small>
            版本 {info?.version || __APP_VERSION__}
            {info?.build && ' (' + info.build + ')'}
          </small>
        </header>
        {info?.platform === 'android' && <AndroidUpdate />}
        {groups.map((ids, i) => (
          <div className="about-group" key={i}>
            {ids.map((id) => {
              const Icon = icons[id]
              return (
                <Row key={id} icon={<Icon />} onClick={() => push({ page: 'about', id })}>
                  {topics[id]}
                </Row>
              )
            })}
          </div>
        ))}
        <p className="hint about-foot">卸载前请确认已导出或同步重要记录。</p>
      </div>
    </Sheet>
  )
}

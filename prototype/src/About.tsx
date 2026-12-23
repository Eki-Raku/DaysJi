import { useEffect, useRef, useState } from 'react'
import { BookText, FileCheck2, Github, History, MessageSquare, ShieldCheck } from 'lucide-react'
import reactNotice from '../node_modules/react/LICENSE?raw'
import domNotice from '../node_modules/react-dom/LICENSE?raw'
import lucideNotice from '../node_modules/lucide-react/LICENSE?raw'
import { BrandIcon } from './Brand'
import { isNative, native } from './native'
import { useApp } from './store'
import { Row, Sheet } from './ui'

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
      {error && <p role="alert">浏览器未能打开，请复制地址访问。{url}</p>}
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
        <p>「记一条」可按住说话，向上滑动取消。拍照后可逐条校对旧笔记的日期和原文。</p>
        <p>月度和年度大事记增加插画与摘要。AI 的渠道、授权和历史记录可在同一页管理。</p>
        <h2>0.1.0</h2>
        <p>支持在手机上记录、搜索、回顾和设置本机提醒。</p>
        <ProjectLink page="releases" text="前往 GitHub Releases" />
      </>
    ),
    privacy: (
      <>
        <h2>记录保存在何处</h2>
        <p>
          未登录时，记录和草稿保存在当前设备。使用账号同步后，普通记录和提醒等资料会传送到同步服务。使用
          Google 登录会用到账号标识和邮箱。
        </p>
        <p>
          查看私密区需要验证设备身份。开启私密同步后，私密内容以密文同步，恢复密钥请单独保管。主动导出的明文文件由你管理。
        </p>
        <h2>相机、照片与麦克风</h2>
        <p>
          拍照或选图用于在本机识别文字。按住说话时，系统在设备上转写中文，应用不保存录音。你可以在系统设置中撤销权限，继续手动输入。
        </p>
        <h2>可选的云端服务</h2>
        <p>
          开启云端 AI
          后，所选服务会收到普通记录中的必要文字片段。历史记录需单独选择。私密记录、照片和录音不发送给云端
          AI。可在「我的 → AI 服务」关闭后续处理。
        </p>
        <p>提醒使用系统通知权限。检查更新或打开项目链接时会连接 GitHub，对方可收到网络请求信息。</p>
        <h2>管理你的资料</h2>
        <p>你可编辑、导出或删除记录，在「账号与同步」管理账号。反馈时请勿附上原文、密钥或个人资料。</p>
        <Row onClick={() => push({ page: 'about', id: 'feedback' })}>问题反馈</Row>
      </>
    ),
    terms: (
      <>
        <h2>个人记录与备份</h2>
        <p>
          请只录入有权使用的资料，妥善保管设备和恢复密钥。更换设备或卸载前，请核实重要记录已备份并能恢复。
        </p>
        <h2>识别、整理和通知</h2>
        <p>
          文字识别、语音和自动整理可能有误。请校对原文和日期，重要期限请另行核实。设备权限和省电策略会影响通知送达。
        </p>
        <h2>第三方服务</h2>
        <p>自选 AI 渠道可能按用量收费。请先查阅服务方的数据处理方式及计费规则，再决定是否启用。</p>
      </>
    ),
    licenses: (
      <>
        <h2>界面与图标</h2>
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
        <h2>系统集成</h2>
        <p>
          AndroidX Core 与 Credentials 使用 Apache License 2.0。Android 端还使用 Google ML Kit 和 Google
          Identity。iOS 端调用系统 Vision 和 Speech 框架。
        </p>
        <p>第三方组件的许可适用于各自组件。</p>
      </>
    ),
    feedback: (
      <>
        <h2>反馈前请去除个人信息</h2>
        <p>
          请说明手机型号、系统与应用版本、操作步骤和期望结果。请勿上传私密记录、密钥或带有个人信息的截图。
        </p>
        <ProjectLink page="issues" text="前往 GitHub Issues" />
        <ProjectLink page="repository" text="查看项目主页" />
        <small>项目公开前，仅有仓库访问权限的账号可以查看。</small>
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
  return (
    <Sheet title="关于大世记">
      <header className="about-title">
        <BrandIcon />
        <h2>大世记</h2>
        <small>
          版本 {info?.version || __APP_VERSION__}
          {info?.build && ' (' + info.build + ')'}
        </small>
      </header>
      {info?.platform === 'android' && <AndroidUpdate />}
      {(Object.keys(topics) as InfoPage[]).map((id) => {
        const Icon = icons[id]
        return (
          <Row key={id} icon={<Icon />} onClick={() => push({ page: 'about', id })}>
            {topics[id]}
          </Row>
        )
      })}
      <p className="hint about-foot">卸载前请确认已导出或同步重要记录。</p>
    </Sheet>
  )
}

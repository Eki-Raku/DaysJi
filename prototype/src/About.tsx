import { useEffect, useState } from 'react'
import { BookText, FileCheck2, Github, History, MessageSquare, ShieldCheck } from 'lucide-react'
import reactNotice from '../node_modules/react/LICENSE?raw'
import domNotice from '../node_modules/react-dom/LICENSE?raw'
import lucideNotice from '../node_modules/lucide-react/LICENSE?raw'
import { Brand } from './Brand'
import { isAndroid, isNative, native } from './native'
import { useApp } from './store'
import { Row, Sheet } from './ui'
import { useNotice } from './useNotice'
import { CheckUpdates } from './Updates'
import notes from '../../releases/notes.md?raw'
import { releaseSummary } from './releaseNotes'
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
  const [error, setError] = useNotice(5000)
  const url = project + (page === 'repository' ? '' : '/' + page)
  return (
    <>
      <Row
        icon={<Github />}
        onClick={() => {
          if (isNative) void native('openProject', { page }).catch(() => setError('浏览器未能打开，请复制地址访问。'))
          else window.open(url, '_blank', 'noopener,noreferrer')
        }}
      >
        {text}
      </Row>
      {error && (
        <p className="operation-notice about-alert" role="alert">
          {error}{url}
        </p>
      )}
    </>
  )
}

function Info({ section }: { section: InfoPage }) {
  const { push } = useApp()
  const body = {
    history: (
      <>
        <h2>{__APP_VERSION__}</h2>
        <p className="release-summary">{releaseSummary(notes)}</p>
        <div className="about-group about-copy-group">
          <ProjectLink page="releases" text="在 GitHub 查看所有版本" />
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
          私密记录加密保存在本机，查看时需验证设备身份。同一台设备上的不同账号各有独立私密区。主动导出的明文文件由你自行管理。
        </p>
        <h2>相机、照片与麦克风</h2>
        <p>
          照片默认在本机识别。语音在本机转写，不保存录音。可随时在系统设置中撤销权限并继续手动输入。
        </p>
        {isAndroid && <p>选择下载离线语音包时会连接 Hugging Face。录音和转写文字不会发送给模型下载服务。</p>}
        <h2>可选的云端服务</h2>
        <p>
          自动整理只发送已授权的普通记录文字。历史记录需手动选择。可在「AI 服务」关闭。
        </p>
        <p>
          照片识别默认在本机完成。开启 AI 增强后，点发送才会将编辑后的整页照片发给所选服务。可先遮盖敏感内容，放大查看不会裁掉其他部分。
          已标为私密的条目和含有这些条目的整页不会发送。发送后无法撤回，留存时间取决于接收方。
        </p>
        <p>系统通知需授予通知权限。打开应用、手动检查更新和打开项目链接时会连接 GitHub。检查更新只查询公开版本，不发送记录或账号资料。</p>
        <h2>管理你的资料</h2>
        <p>除非你主动删除，同步资料会保留到账号注销。注销后立即清除在线库中的普通记录和整理结果。备份最多保留 30 天，从备份恢复时会排除已注销账号。</p>
        <p>你可随时编辑、导出或删除记录，在「账号与同步」管理账号。反馈时请勿附原文、密钥或个人信息。</p>
        <div className="about-group about-copy-group">
          <Row onClick={() => push({ page: 'about', id: 'feedback' })}>问题反馈</Row>
        </div>
      </>
    ),
    terms: (
      <>
        <h2>个人记录与备份</h2>
        <p>请仅录入有权使用的资料并妥善保管设备。换机或卸载前可按需导出本机记录。</p>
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
        <h2>大世记</h2>
        <p>自有代码使用 GNU GPL 第 2 版，附平台依赖例外。第三方组件遵循各自许可。</p>
        <div className="about-group about-copy-group">
          <ProjectLink page="repository" text="查看源码与许可" />
        </div>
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
          Identity。iOS 端调用系统 Vision 与 Speech 框架。各组件适用其各自许可。
        </p>
        <p>
          Android 离线语音使用 sherpa-onnx 2.0.4（Apache License 2.0）和 ONNX Runtime（MIT）。
          可选的 WenetSpeech Zipformer 中文模型使用 Apache License 2.0。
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
        <small className="about-note-foot">提交反馈需要登录 GitHub。</small>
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
        {isNative && <CheckUpdates />}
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

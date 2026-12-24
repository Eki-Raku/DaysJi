import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ArrowDownToLine, X } from 'lucide-react'
import { isIOS, isNative, native } from './native'
import './updates.css'

type Release = Awaited<ReturnType<typeof native<'updateCheck'>>> & { version: string }
type Job = 'check' | 'download' | 'install' | 'settings' | 'skip'
type Controls = { check: () => void; busy?: Job; message: string }
const UpdateContext = createContext<Controls | null>(null)

export function CheckUpdates() {
  const controls = useContext(UpdateContext)
  if (!controls) return null
  const { busy, check, message } = controls
  return (
    <section className="version-check">
      <button className="soft" onClick={check} disabled={!!busy}>
        {busy === 'check' ? '检查中…' : busy === 'download' ? '下载中…' : '检查更新'}
      </button>
      {message && <p role="status">{message}</p>}
    </section>
  )
}

// One coordinator survives sheet changes and the round trip through Android settings.
export function Updates({ idle, about, children }: { idle: boolean; about: boolean; children: ReactNode }) {
  const pending = useRef<Job | undefined>(undefined)
  const [busy, setBusy] = useState<Job>()
  const [message, tell] = useState('')
  const [release, setRelease] = useState<Release>()
  const [permission, setPermission] = useState(false)
  const [progress, setProgress] = useState(0)
  const [manual, setManual] = useState(false)
  const [foreground, setForeground] = useState(true)

  const run = useCallback(async (job: Job, task: () => Promise<void>, silent = false) => {
    if (pending.current) return
    pending.current = job
    setBusy(job)
    if (!silent) tell('')
    try {
      await task()
    } catch (e) {
      if (job === 'check') {
        // Native invalidates the previous asset as soon as a new check starts.
        setRelease(undefined)
        setManual(false)
      }
      if (!silent) tell(e instanceof Error ? e.message : '操作未完成，请重试')
    } finally {
      pending.current = undefined
      setBusy(undefined)
    }
  }, [])

  const check = useCallback(
    (automatic: boolean) =>
      run(
        'check',
        async () => {
          const result = await native('updateCheck')
          if (result.available && result.version) {
            const next = { ...result, version: result.version }
            // A manual request may reopen a skipped version. Keep it open across the
            // permission screen even if the user already skipped this version earlier.
            setRelease((prev) =>
              automatic && result.skipped && prev?.version !== next.version ? undefined : next,
            )
            if (!automatic) setManual(true)
            setPermission(false)
            tell('')
          } else {
            setRelease(undefined)
            setManual(false)
            tell(automatic ? '' : result.unpublished ? '暂无可用公开版本' : '已是最新版本')
          }
        },
        automatic,
      ),
    [run],
  )

  useEffect(() => {
    if (!isNative) return
    const resume = () => {
      setForeground(true)
      void check(true)
    }
    const pause = () => setForeground(false)
    resume()
    window.addEventListener('daysji-resume', resume)
    window.addEventListener('daysji-lock', pause)
    return () => {
      window.removeEventListener('daysji-resume', resume)
      window.removeEventListener('daysji-lock', pause)
    }
  }, [check])

  useEffect(() => {
    if (busy !== 'download') return
    let stopped = false
    const timer = window.setInterval(() => {
      void native('updateProgress')
        .then(({ received, total }) => {
          if (!stopped && total > 0) setProgress(Math.min(100, Math.floor((100 * received) / total)))
        })
        .catch(() => {})
    }, 300)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [busy])

  const close = useCallback(() => {
    setRelease(undefined)
    setManual(false)
    setPermission(false)
    tell('')
  }, [])

  function act(job: Exclude<Job, 'check'>) {
    if (!release) return
    const version = release.version
    void run(job, async () => {
      if (job === 'skip') {
        await native('updateSkip', { version })
        close()
      } else if (job === 'download') {
        setProgress(0)
        const result = await native('updateDownload', { version })
        if (result.status === 'ready') {
          setRelease((current) => current && { ...current, ready: true })
        }
      } else if (job === 'settings') {
        await native('updateSettings')
        setPermission(false)
      } else {
        const { status } = await native('updateInstall', { version })
        setPermission(status === 'permission')
        if (status === 'missing') {
          setRelease((current) => current && { ...current, ready: false })
          tell('安装包已失效，请重新下载')
        }
      }
    })
  }

  return (
    <UpdateContext.Provider value={{ check: () => void check(false), busy, message: release ? '' : message }}>
      {children}
      {release && foreground && (idle || (manual && about)) && (
        <ReleaseDialog
          key={release.version}
          {...{ release, busy, close, message, permission, progress, act }}
        />
      )}
    </UpdateContext.Provider>
  )
}

function ReleaseDialog({
  release,
  busy,
  close,
  message,
  permission,
  progress,
  act,
}: {
  release: Release
  busy?: Job
  close: () => void
  message: string
  permission: boolean
  progress: number
  act: (job: Exclude<Job, 'check'>) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  // Only the changelog belongs in the modal. Older releases may use plain text.
  const notes = release.notes?.replace(/\r\n/g, '\n').trim() || ''
  const changes =
    notes
      .split(/^## 这次更新[ \t]*$/m)[1]
      ?.split(/^## /m)[0]
      ?.trim() || notes
  const [hint, showHint] = useState(0)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector('h2')?.focus({ preventScroll: true })
    const back = (e: Event) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      close()
    }
    window.addEventListener('daysji-back', back, true)
    return () => {
      window.removeEventListener('daysji-back', back, true)
      node.close()
    }
  }, [close])
  useEffect(() => {
    if (!hint) return
    const timer = setTimeout(() => showHint(0), 2200)
    return () => clearTimeout(timer)
  }, [hint])
  const label =
    busy === 'download'
      ? progress === 100
        ? '校验安装包…'
        : '下载中 ' + progress + '%'
      : busy === 'install'
        ? '校验安装包…'
        : permission
          ? '打开安装权限设置'
          : release.ready
            ? '安装'
            : '下载'

  return (
    <dialog
      className="update-card"
      aria-labelledby="update-title"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="update-heading">
        <div>
          <h2 id="update-title" tabIndex={-1}>
            发现新版本
          </h2>
          <small>
            {release.version}
            {!isIOS && !!release.size && ' · ' + (release.size / 1048576).toFixed(1) + ' MB'}
          </small>
        </div>
        <button className="icon" aria-label="稍后再说" onClick={close}>
          <X />
        </button>
      </div>
      <div className="update-copy" tabIndex={0}>
        {changes.replace(/^#{1,6} +/gm, '').replace(/^[-*] +/gm, '• ') || '此版本未提供更新说明。'}
      </div>
      {busy === 'download' && <progress aria-label="下载进度" value={progress} max="100" />}
      {(permission || message) && (
        <p role="status">{message || '请允许大世记安装应用，返回后点「安装」。'}</p>
      )}
      {isIOS ? (
        <div className="update-ios">
          {['下载', '安装'].map((text) => (
            <button key={text} className="soft" aria-disabled="true" onClick={() => showHint((v) => v + 1)}>
              {text}
            </button>
          ))}
        </div>
      ) : (
        <button
          className="primary"
          disabled={!!busy}
          onClick={() => act(permission ? 'settings' : release.ready ? 'install' : 'download')}
        >
          {!busy && !release.ready && <ArrowDownToLine size={18} aria-hidden />}
          {label}
        </button>
      )}
      <button className="link" disabled={!!busy} onClick={() => act('skip')}>
        跳过此版本
      </button>
      {!!hint && (
        <div role="status" className="update-hint">
          iOS 端暂不支持该功能
        </div>
      )}
    </dialog>
  )
}

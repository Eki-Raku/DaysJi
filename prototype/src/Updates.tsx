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
import { ArrowDownToLine, Check, X } from 'lucide-react'
import { isIOS, isNative, native } from './native'
import { useNotice } from './useNotice'
import { releaseSummary } from './releaseNotes'
import './updates.css'

type Release = Awaited<ReturnType<typeof native<'updateCheck'>>> & { version: string }
type Job = 'check' | 'download' | 'install' | 'settings' | 'skip'
type Transfer = {
  busy?: Job
  progress: number
  permission: boolean
  ready: boolean
  act: (job: Exclude<Job, 'check'>) => void
}
type Controls = Transfer & { check: () => void; latest: boolean; message: string }
const UpdateContext = createContext<Controls | null>(null)

function TransferButton({ busy, progress, permission, ready, act }: Transfer) {
  const downloading = busy === 'download'
  const checking = busy === 'install' || (downloading && progress === 100)
  const label = checking
    ? '校验安装包…'
    : downloading
      ? '下载中 ' + progress + '%'
      : permission
        ? '打开安装权限设置'
        : ready
          ? '安装'
          : '下载'
  return (
    <button
      className="primary update-action"
      disabled={!!busy}
      data-filling={downloading || undefined}
      onClick={() => act(permission ? 'settings' : ready ? 'install' : 'download')}
    >
      {downloading && (
        <span
          className="update-water"
          aria-hidden
          style={{ transform: 'translateX(' + (progress - 100) + '%)' }}
        />
      )}
      {!busy && !ready && <ArrowDownToLine size={18} aria-hidden />}
      <span>{label}</span>
    </button>
  )
}

export function CheckUpdates() {
  const controls = useContext(UpdateContext)
  if (!controls) return null
  const { busy, check, latest, ready, message } = controls
  return (
    <section className="version-check" aria-live="polite" aria-atomic>
      {!isIOS && (ready || busy === 'download') ? (
        <TransferButton {...controls} />
      ) : (
        <button className="soft update-action" onClick={check} disabled={!!busy || latest}>
          {latest && <Check size={17} aria-hidden />}
          {latest ? '已是最新版本' : busy === 'check' ? '检查中…' : '检查更新'}
        </button>
      )}
      {message && (
        <span className="update-hint" role="status">
          {message}
        </span>
      )}
    </section>
  )
}

// The download belongs to the app, not to the dialog or a particular About sheet.
export function Updates({ idle, about, children }: { idle: boolean; about: boolean; children: ReactNode }) {
  const pending = useRef<Job | undefined>(undefined)
  const resumed = useRef(false)
  const [busy, setBusy] = useState<Job>()
  const [message, tell] = useNotice()
  const [release, setRelease] = useState<Release>()
  const [permission, setPermission] = useState(false)
  const [progress, setProgress] = useState(0)
  const [dialog, setDialog] = useState<'auto' | 'manual'>()
  const [latest, setLatest] = useState(false)
  const [foreground, setForeground] = useState(true)
  const visit = useRef(0)
  const minimized = useRef<string | undefined>(undefined)

  useLayoutEffect(() => {
    if (!about) {
      visit.current++
      setLatest(false)
      tell('')
    }
  }, [about, tell])

  const run = useCallback(
    async (job: Job, task: () => Promise<void>, silent = false) => {
      if (pending.current) return
      pending.current = job
      setBusy(job)
      if (!silent) tell('')
      try {
        await task()
      } catch (e) {
        if (job === 'check') {
          // A new native check invalidates the previous asset.
          setRelease(undefined)
          setDialog(undefined)
          setPermission(false)
        }
        if (!silent) tell(e instanceof Error ? e.message : '操作未完成，请重试')
      } finally {
        pending.current = undefined
        setBusy(undefined)
      }
    },
    [tell],
  )

  const check = useCallback(
    (automatic: boolean) =>
      run(
        'check',
        async () => {
          const current = visit.current
          const result = await native('updateCheck', { automatic })
          setPermission(false)
          if (result.available && result.version) {
            const version = result.version
            setLatest(false)
            tell('')
            setRelease({ ...result, version })
            if (!automatic && current === visit.current) {
              minimized.current = undefined
              setDialog('manual')
            } else {
              // Returning from the permission screen keeps the user's manual choice.
              setDialog(
                (prev) => prev ?? (result.skipped || minimized.current === version ? undefined : 'auto'),
              )
            }
          } else {
            setRelease(undefined)
            setDialog(undefined)
            minimized.current = undefined
            if (!automatic && current === visit.current) {
              if (result.unpublished) tell('暂无可用公开版本')
              else setLatest(true)
            }
          }
        },
        automatic,
      ),
    [run, tell],
  )

  useEffect(() => {
    if (!isNative) return
    const refresh = async () => {
      if (pending.current === 'check') {
        resumed.current = true
        return
      }
      do {
        resumed.current = false
        await check(true)
      } while (resumed.current)
    }
    const resume = () => {
      setForeground(true)
      void refresh()
    }
    const pause = () => {
      resumed.current = false
      setForeground(false)
    }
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
          if (!stopped && total > 0)
            setProgress((p) => Math.max(p, Math.min(100, Math.floor((100 * received) / total))))
        })
        .catch(() => {})
    }, 240)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [busy])

  const version = release?.version
  const selected = useRef(release)
  selected.current = release
  const close = useCallback(() => {
    if (pending.current === 'download' || selected.current?.ready)
      minimized.current = selected.current?.version
    setDialog(undefined)
    tell('')
  }, [tell])

  function act(job: Exclude<Job, 'check'>) {
    if (!version) return
    void run(job, async () => {
      if (job === 'skip') {
        await native('updateSkip', { version })
        setRelease(undefined)
        minimized.current = undefined
        setDialog(undefined)
      } else if (job === 'download') {
        setProgress(0)
        const result = await native('updateDownload', { version })
        if (result.status === 'ready') {
          setProgress(100)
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

  const showing = !!dialog && foreground && (idle || (dialog === 'manual' && about))
  const transfer = { busy, progress, permission, ready: !!release?.ready, act }
  return (
    <UpdateContext.Provider
      value={{ ...transfer, check: () => void check(false), latest, message: showing ? '' : message }}
    >
      {children}
      {release && showing && (
        <ReleaseDialog key={release.version} {...{ release, close, message, ...transfer }} />
      )}
    </UpdateContext.Provider>
  )
}

function ReleaseDialog({
  release,
  close,
  message,
  ...transfer
}: Transfer & {
  release: Release
  close: () => void
  message: string
}) {
  const { busy, act } = transfer
  const dialog = useRef<HTMLDialogElement>(null)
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
        <button className="icon" aria-label={busy === 'download' ? '后台下载' : '稍后再说'} onClick={close}>
          <X />
        </button>
      </div>
      <div className="update-copy" tabIndex={0}>
        {releaseSummary(release.notes)}
      </div>
      {message && (
        <div className="update-hint" role="status">
          {message}
        </div>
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
        <TransferButton {...transfer} />
      )}
      {busy === 'download' ? (
        <button className="link" onClick={close}>
          在后台下载
        </button>
      ) : (
        <button className="link" disabled={!!busy} onClick={() => act('skip')}>
          跳过此版本
        </button>
      )}
      {!!hint && (
        <div role="status" className="update-hint">
          iOS 端暂不支持该功能
        </div>
      )}
    </dialog>
  )
}

import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDownToLine, X } from 'lucide-react'
import { native, type VoicePackStatus } from './native'
import { canMove } from './motion'
import { focusableIn } from './ui'

type Props = {
  portalContainer: HTMLElement
  returnFocusRef: RefObject<HTMLButtonElement | null>
  onClose: (notice?: string) => void
}
type Op = 'voicePackStatus' | 'voicePackDownload' | 'voicePackCancel'

export function VoicePack({ portalContainer, returnFocusRef, onClose }: Props) {
  const title = useId()
  const desc = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const [info, setInfo] = useState<VoicePackStatus>()
  const [pending, setPending] = useState(false)
  const [closing, setClosing] = useState(false)
  const closed = useRef(false)
  const request = useRef(0)
  const poll = useRef<number | undefined>(undefined)
  const exit = useRef<number | undefined>(undefined)
  const callbacks = useRef(onClose)
  callbacks.current = onClose

  // Closing the sheet leaves an explicitly requested download running. Only
  // the cancel button stops it. Never start a recording from a download callback.
  function close(notice?: string) {
    if (closed.current) return
    closed.current = true
    request.current++
    clearTimeout(poll.current)
    setClosing(true)
    exit.current = window.setTimeout(() => callbacks.current(notice), canMove() ? 170 : 0)
  }

  async function run(op: Op) {
    if (closed.current) return
    clearTimeout(poll.current)
    const id = ++request.current
    if (op !== 'voicePackStatus') setPending(true)
    try {
      const next = await native(op)
      if (id !== request.current) return
      if (next.state === 'ready') return close('离线语音包已就绪，请重新按住说话')
      if (op === 'voicePackCancel' && next.state === 'missing') return close('已取消下载')
      setInfo(next)
      if (next.state === 'downloading') {
        poll.current = window.setTimeout(() => void run('voicePackStatus'), 300)
      }
    } catch {
      if (id === request.current) {
        // A failed bridge call has an unknown outcome. Recheck before offering a download.
        setInfo({ state: 'failed', received: 0, total: 0, error: '暂时无法读取下载状态' })
      }
    } finally {
      if (id === request.current) setPending(false)
    }
  }

  useLayoutEffect(() => {
    const target = returnFocusRef.current
    const panel = dialog.current!
    const siblings = Array.from(portalContainer.children).filter(
      (s): s is HTMLElement => s instanceof HTMLElement && !s.inert && !s.contains(panel),
    )
    siblings.forEach((s) => {
      s.inert = true
    })
    panel.focus({ preventScroll: true })
    return () => {
      siblings.forEach((s) => {
        s.inert = false
      })
      if (target?.isConnected && !document.hidden && !target.closest('[inert],[hidden]')) {
        target.focus({ preventScroll: true })
      }
    }
  }, [portalContainer, returnFocusRef])

  useEffect(() => {
    void run('voicePackStatus')
    function back(e: Event) {
      e.stopImmediatePropagation()
      e.preventDefault()
      close()
    }
    const hide = () => {
      if (document.hidden) close()
    }
    const lock = () => close()
    window.addEventListener('daysji-back', back, true)
    window.addEventListener('daysji-lock', lock)
    window.addEventListener('pagehide', lock)
    document.addEventListener('visibilitychange', hide)
    return () => {
      ++request.current
      clearTimeout(poll.current)
      clearTimeout(exit.current)
      window.removeEventListener('daysji-back', back, true)
      window.removeEventListener('daysji-lock', lock)
      window.removeEventListener('pagehide', lock)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [])

  const downloading = info?.state === 'downloading'
  const percent = info?.total ? Math.min(100, Math.floor((100 * info.received) / info.total)) : 0
  const failed = info?.state === 'failed'
  const size = info?.total ? Math.round(info.total / 1e6) + ' MB' : ''
  let description = '系统暂时无法离线识别中文。下载后只在本机转写，录音不会上传。'
  if (!info) description = '正在检查语音包…'
  else if (failed) description = info.error || '下载未完成，请重试'
  else if (downloading) description = '可以先收起，下载完成后重新按住说话。'
  return createPortal(
    <div
      className="composer-overlay"
      data-closing={closing || undefined}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        className="composer-dialog voice-pack"
        role="dialog"
        tabIndex={-1}
        ref={dialog}
        aria-modal="true"
        aria-labelledby={title}
        aria-describedby={desc}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            close()
          }
          if (e.key !== 'Tab') return
          const el = dialog.current!
          const items = focusableIn(el)
          if (e.shiftKey && (e.target === el || e.target === items[0])) {
            e.preventDefault()
            items.at(-1)?.focus()
          } else if (!e.shiftKey && e.target === items.at(-1)) {
            e.preventDefault()
            items[0]?.focus()
          }
        }}
      >
        <div className="composer-dialog-head">
          <h3 id={title}>{downloading ? '正在下载离线语音包' : '下载离线语音包？'}</h3>
          <button type="button" className="icon" aria-label="收起" onClick={() => close()}>
            <X size={20} />
          </button>
        </div>
        <div className="composer-dialog-body">
          <p id={desc} role={failed ? 'alert' : undefined}>
            {description}
          </p>
          <div className="confirm-stack">
            {downloading ? (
              <div
                className="update-action"
                data-filling
                role="progressbar"
                aria-label="语音包下载进度"
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span
                  className="update-water"
                  style={{ transform: 'translateX(' + (percent - 100) + '%)' }}
                />
                {percent === 100 ? '正在校验…' : '下载中 ' + percent + '%'}
              </div>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!info || pending || closing}
                onClick={() => void run(info?.total ? 'voicePackDownload' : 'voicePackStatus')}
              >
                <ArrowDownToLine size={18} aria-hidden />
                {failed ? '重试' : size ? '下载 · ' + size : '下载'}
              </button>
            )}
            <button
              type="button"
              className="soft"
              disabled={pending || closing}
              onClick={() => (downloading ? void run('voicePackCancel') : close())}
            >
              {downloading ? '取消下载' : '取消'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    portalContainer,
  )
}

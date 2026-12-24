import { useNotice } from './useNotice'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, Mic, X } from 'lucide-react'
import { VoicePack } from './VoicePack'
import { isAndroid, isNative, native } from './native'
import { uid } from './model'
import { reduce } from './motion'
import './voice.css'

const permissionHint = '请确认麦克风和语音识别权限后，重新按住说话'

type Props = {
  textarea: RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (value: string) => void
  onPreview?: (text: string | null, caret: number) => void
  disabled?: boolean
}
type Take = {
  session: string
  before: string
  pointer: number
  y: number
  start: number
  end: number
  started?: number
  finishing: boolean
  discard: boolean
  partial: string
  previewing: boolean
  deadline: number
  timer?: ReturnType<typeof setTimeout>
}

// Only consume level samples for the active take. Some Android recognizers never report RMS.
function Recording({
  take,
  label,
  overlay,
}: {
  take: Take
  label: string
  overlay: RefObject<HTMLDivElement | null>
}) {
  const [seconds, tick] = useState(0)
  const [wave, setWave] = useState<number[]>([])
  const { session, started, discard } = take
  useEffect(() => {
    if (started === undefined) return
    const timer = window.setInterval(() => tick(Math.floor((performance.now() - started) / 1000)), 200)
    const handle = (event: Event) => {
      if (take.finishing) return
      const sample = (event as CustomEvent).detail
      if (sample?.session !== session || !Number.isFinite(sample.level)) return
      const level = Math.min(1, Math.max(0, sample.level))
      setWave((prev) => [...prev.slice(-30), level])
    }
    window.addEventListener('daysji-voice-level', handle)
    return () => {
      clearInterval(timer)
      window.removeEventListener('daysji-voice-level', handle)
    }
  }, [session, started, take])
  const pad = (n: number) => String(n).padStart(2, '0')
  return createPortal(
    <div
      ref={overlay}
      className="recording"
      role="dialog"
      aria-label="语音录入"
      aria-modal
      data-discard={discard || undefined}
      onContextMenu={(ev) => ev.preventDefault()}
    >
      <div className="recording-wash recording-wash-base" aria-hidden />
      <div className="recording-wash recording-wash-discard" aria-hidden />
      <div className="recording-meter">
        <time role="timer" aria-label={started === undefined ? '正在准备' : '正在录音'}>
          {pad(Math.floor(seconds / 60))}:{pad(seconds % 60)}
        </time>
        <div className="recording-wave" aria-hidden>
          {Array.from({ length: 31 }, (_, i) => (
            <i key={i} style={{ height: 4 + 44 * (wave[i + wave.length - 31] ?? 0) + 'px' }} />
          ))}
        </div>
      </div>
      <div className="recording-gesture" role="status">
        <div className="recording-cancel">
          {discard ? <X size={22} /> : <ArrowUp size={20} />}
          {discard ? '松开取消' : '上滑取消'}
        </div>
        <div className="recording-mic" aria-hidden>
          <Mic size={30} />
        </div>
        <span>{discard ? '滑回继续录音' : label}</span>
      </div>
    </div>,
    document.querySelector('.app')!,
  )
}

export function VoiceInput({ textarea, value, onChange, onPreview, disabled }: Props) {
  const [phase, change] = useState<'idle' | 'waiting' | 'recording' | 'discard' | 'ending'>('idle')
  const [pack, setPack] = useState<HTMLElement | null>(null)
  const [message, tell] = useNotice()
  const take = useRef<Take | null>(null)
  const lastCaret = useRef<{ value: string; pos: number } | null>(null)
  const button = useRef<HTMLButtonElement | null>(null)
  const overlay = useRef<HTMLDivElement | null>(null)
  const exit = useRef<{ node: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null)
  const current = useRef({ textarea, value, onChange, onPreview, disabled })
  current.current = { textarea, value, onChange, onPreview, disabled }

  function clearExit() {
    if (!exit.current) return
    clearTimeout(exit.current.timer)
    exit.current.node.remove()
    exit.current = null
  }
  function leaveRecording(t: Take, animate: boolean) {
    const control = button.current
    if (control?.hasPointerCapture(t.pointer)) control.releasePointerCapture(t.pointer)
    const source = overlay.current
    if (source && !source.hasAttribute('inert')) {
      source.setAttribute('inert', '')
      source.style.pointerEvents = 'none'
      if (animate && !reduce.matches && !document.hidden && source.parentElement) {
        clearExit()
        const node = source.cloneNode(true) as HTMLElement
        // Release can interrupt either tide. A fresh clone would otherwise flash
        // the fully settled colour and meter for one frame before fading out.
        const parts = '.recording-wash, .recording-gesture > *, .recording-meter, .recording-wave i'
        const copies = node.querySelectorAll<HTMLElement>(parts)
        source.querySelectorAll<HTMLElement>(parts).forEach((part, i) => {
          const css = getComputedStyle(part)
          for (const prop of ['opacity', 'transform', 'background-color', 'color', 'box-shadow']) {
            copies[i].style.setProperty(prop, css.getPropertyValue(prop))
          }
          if (part.tagName === 'I') copies[i].style.height = css.height
        })
        node.dataset.exiting = ''
        node.setAttribute('aria-hidden', 'true')
        source.parentElement.append(node)
        exit.current = { node, timer: setTimeout(clearExit, 180) }
      }
    }
    change(t.finishing ? 'ending' : 'idle')
  }
  function showPreview(t: Take, text: string) {
    if (!text && !t.previewing) return
    t.previewing = !!text
    current.current.onPreview?.(
      text ? t.before.slice(0, t.start) + text + t.before.slice(t.end) : null,
      t.start + text.length,
    )
  }
  function finish(t: Take, text = '', animate = true) {
    if (take.current !== t) return
    clearTimeout(t.timer)
    take.current = null
    if (!t.finishing) leaveRecording(t, animate)
    else change('idle')
    t.partial = ''
    showPreview(t, '')
    tell(text)
  }
  function cancel(reason = '', animate = true) {
    const t = take.current
    if (!t) return
    finish(t, reason, animate)
    void native('voiceCancel', { session: t.session }).catch(() => {})
  }
  function canUseEditor() {
    const { textarea, disabled } = current.current
    const field = textarea.current
    const layer = field?.closest('[data-layer]')
    return (
      field?.isConnected &&
      !disabled &&
      !document.hidden &&
      (!layer || layer.getAttribute('data-layer') === 'active')
    )
  }
  function setDeadline(t: Take, duration: number, message: string) {
    clearTimeout(t.timer)
    t.deadline = performance.now() + duration
    t.timer = setTimeout(() => {
      if (take.current === t) cancel(message)
    }, duration)
  }
  function isCurrent(t: Take) {
    if (take.current !== t) return false
    if (!canUseEditor()) {
      cancel('', false)
      return false
    }
    if (performance.now() >= t.deadline) {
      cancel(t.finishing ? '未收到识别结果，请重试' : '本次录音已结束，请分段录入')
      return false
    }
    return true
  }
  useEffect(() => {
    const stop = () => {
      clearExit()
      cancel(take.current?.started !== undefined ? '' : permissionHint, false)
    }
    const onHide = () => {
      if (document.hidden) stop()
    }
    const back = (event: Event) => {
      if (!take.current) return
      if (!take.current.finishing) {
        event.preventDefault()
        event.stopPropagation()
      }
      cancel('已取消')
    }
    const onKey = (event: KeyboardEvent) => {
      if (!take.current) return
      if (event.key === 'Escape') return back(event)
      if (take.current.finishing) return
      event.preventDefault()
      event.stopPropagation()
    }
    const interrupted = ({ detail }: WindowEventMap['daysji-voice-interrupted']) => {
      const t = take.current
      if (t && detail?.session === t.session) finish(t, '语音输入已中断，请重新按住说话')
    }
    const partial = ({ detail }: WindowEventMap['daysji-voice-partial']) => {
      const t = take.current
      if (
        !t ||
        t.session !== detail?.session ||
        t.started === undefined ||
        t.finishing ||
        typeof detail.text !== 'string' ||
        detail.text === t.partial ||
        !isCurrent(t)
      )
        return
      t.partial = detail.text
      if (!t.discard) showPreview(t, t.partial)
    }
    const onReduce = () => {
      if (reduce.matches) clearExit()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('daysji-lock', stop)
    window.addEventListener('pagehide', stop)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('daysji-back', back)
    window.addEventListener('daysji-voice-interrupted', interrupted)
    window.addEventListener('daysji-voice-partial', partial)
    reduce.addEventListener('change', onReduce)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('daysji-lock', stop)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('daysji-back', back)
      window.removeEventListener('daysji-voice-interrupted', interrupted)
      window.removeEventListener('daysji-voice-partial', partial)
      reduce.removeEventListener('change', onReduce)
    }
  }, [])
  useEffect(() => {
    if (disabled) {
      clearExit()
      cancel('', false)
      setPack(null)
    }
  }, [disabled])
  // Keep the end of a long note visible while the keyboard gives way to the meter.
  const holding = phase !== 'idle' && phase !== 'ending'
  useLayoutEffect(() => {
    const field = textarea.current
    if (!field || !holding || take.current?.end !== field.value.length) return
    const follow = () => {
      field.scrollTop = field.scrollHeight
    }
    follow()
    const observer = new ResizeObserver(follow)
    observer.observe(field)
    return () => observer.disconnect()
  }, [holding, textarea])
  // The editor can stay mounted underneath a second sheet during a transition.
  useEffect(() => {
    const layer = textarea.current?.closest('[data-layer]')
    if (!layer) return
    const observer = new MutationObserver(() => {
      if (layer.getAttribute('data-layer') === 'active') return
      clearExit()
      cancel('', false)
      setPack(null)
    })
    observer.observe(layer, { attributes: true, attributeFilter: ['data-layer'] })
    return () => observer.disconnect()
  }, [textarea])

  useEffect(() => {
    const field = textarea.current
    if (!field) return
    const reset = () => {
      lastCaret.current = null
    }
    field.addEventListener('focus', reset)
    return () => field.removeEventListener('focus', reset)
  }, [textarea])
  function fail(t: Take, e: unknown, fallback: string) {
    if (take.current !== t) return
    const message = e instanceof Error ? e.message : fallback
    if (isAndroid && message === 'VOICE_PACK_REQUIRED') {
      const editor = textarea.current?.closest<HTMLElement>('.composer')
      const offer = !t.discard && canUseEditor()
      finish(t, '', false)
      if (offer && editor) setPack(editor)
    } else finish(t, message)
  }
  async function start(pointer: number, y: number) {
    if (take.current || pack || !canUseEditor()) return
    if (!isNative) return tell('请在手机应用中使用语音录入')
    clearExit()
    const field = textarea.current
    const focused = !!field && document.activeElement === field
    const remembered = !focused && lastCaret.current?.value === value ? lastCaret.current.pos : undefined
    const t: Take = {
      session: uid(),
      before: value,
      pointer,
      y,
      discard: false,
      finishing: false,
      partial: '',
      previewing: false,
      deadline: 0,
      start: remembered ?? field?.selectionStart ?? value.length,
      end: remembered ?? field?.selectionEnd ?? value.length,
    }
    take.current = t
    field?.blur()
    change('waiting')
    tell('')
    setDeadline(t, 60000, '本次录音已结束，请分段录入')
    try {
      await native('voiceStart', { session: t.session })
      if (!isCurrent(t)) return
      t.started = performance.now()
      change(t.discard ? 'discard' : 'recording')
    } catch (e) {
      fail(t, e, '语音录入暂不可用')
    }
  }
  async function release(pointer: number) {
    const t = take.current
    if (!t || t.pointer !== pointer || t.finishing || !isCurrent(t)) return
    if (t.discard || t.started === undefined) return cancel(t.discard ? '已取消' : '请在麦克风就绪后再松手')
    t.finishing = true
    setDeadline(t, 12000, '未收到识别结果，请重试')
    leaveRecording(t, true)
    try {
      const reply = await native('voiceStop', { session: t.session })
      if (!isCurrent(t)) return
      const text = reply.text.trim()
      if (!text) return finish(t, '没有听清，请重新说一次')
      const { value: latest, onChange: write } = current.current
      // Keep any keyboard edits made while waiting for recognition.
      const at = latest === t.before ? t.start : latest.length
      const next = latest.slice(0, at) + text + latest.slice(latest === t.before ? t.end : at)
      finish(t)
      lastCaret.current = { value: next, pos: at + text.length }
      write(next)
      requestAnimationFrame(() => {
        const field = textarea.current
        // Only update the DOM selection when already focused; setSelectionRange on
        // a blurred textarea can steal focus and summon the soft keyboard on iOS.
        if (!take.current && canUseEditor() && field && document.activeElement === field && field.value === next)
          field.setSelectionRange(at + text.length, at + text.length)
      })
    } catch (e) {
      fail(t, e, '未能转成文字，请重试')
    }
  }
  function interrupt(pointer: number) {
    const t = take.current
    if (!t || t.pointer !== pointer || t.finishing) return
    // The OS may take pointer capture when it shows the first permission prompt.
    cancel(t.started !== undefined ? '语音输入已中断' : permissionHint)
  }
  const label = {
    idle: '按住说话',
    waiting: '正在准备…',
    recording: '松开完成',
    ending: '正在转写…',
    discard: '松开取消',
  }[phase]
  return (
    // WKWebView can deliver the final pointerup to the recording portal instead
    // of the captured button. Both bubble to this owner before capture is lost.
    <div
      className="voice-control"
      data-phase={phase}
      data-holding={holding || undefined}
      onPointerMove={(e) => {
        const t = take.current
        if (!t || t.pointer !== e.pointerId || t.finishing || !isCurrent(t)) return
        const discard = e.clientY < t.y - 52
        if (t.discard === discard) return
        t.discard = discard
        change(t.discard ? 'discard' : t.started !== undefined ? 'recording' : 'waiting')
        showPreview(t, discard ? '' : t.partial)
      }}
      onPointerUp={(e) => void release(e.pointerId)}
      onPointerCancel={(e) => interrupt(e.pointerId)}
      onLostPointerCapture={(e) => interrupt(e.pointerId)}
    >
      <button
        ref={button}
        type="button"
        disabled={disabled}
        aria-label="按住说话"
        aria-pressed={phase === 'recording'}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || take.current || !canUseEditor()) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          void start(e.pointerId, e.clientY)
        }}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault()
            if (!e.repeat) void start(-1, 0)
          }
        }}
        onKeyUp={(e) => {
          if (e.key === ' ' || e.key === 'Enter') void release(-1)
        }}
        onBlur={() => {
          if (take.current?.pointer === -1 && !take.current.finishing) cancel()
        }}
      >
        <span className="voice-button">
          <Mic size={26} aria-hidden />
        </span>
        <span className="voice-label">{phase === 'ending' ? label : '按住说话'}</span>
      </button>
      <span role="status">{message}</span>
      {pack && (
        <VoicePack
          portalContainer={pack}
          returnFocusRef={button}
          onClose={(notice) => {
            setPack(null)
            if (notice) tell(notice)
          }}
        />
      )}
      {holding && take.current && (
        <Recording key={take.current.session} take={take.current} label={label} overlay={overlay} />
      )}
    </div>
  )
}

import { useEffect, useRef, useState, type RefObject } from 'react'
import { Mic, MicOff } from 'lucide-react'
import { isNative, native } from './native'
import { uid } from './model'
import './voice.css'

const permissionHint = '请确认麦克风和语音识别权限后，重新按住说话'

type Props = {
  textarea: RefObject<HTMLTextAreaElement | null>
  value: string
  onChange: (value: string) => void
  disabled?: boolean
}
type Take = {
  session: string
  before: string
  pointer: number
  y: number
  start: number
  end: number
  ready: boolean
  finishing: boolean
  discard: boolean
  timer?: ReturnType<typeof setTimeout>
}

export function VoiceInput({ textarea, value, onChange, disabled }: Props) {
  const [phase, change] = useState<'idle' | 'waiting' | 'recording' | 'discard' | 'ending'>('idle')
  const [message, tell] = useState('')
  const take = useRef<Take | null>(null)
  const current = useRef({ value, onChange })
  current.current = { value, onChange }
  const finish = (t: Take, text = '') => {
    if (take.current !== t) return
    clearTimeout(t.timer)
    take.current = null
    change('idle')
    tell(text)
  }
  function cancel(reason = '') {
    const t = take.current
    if (!t) return
    finish(t, reason)
    void native('voiceCancel', { session: t.session }).catch(() => {})
  }
  useEffect(() => {
    const stop = () => cancel(take.current?.ready ? '' : permissionHint)
    const onHide = () => {
      if (document.hidden) stop()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stop()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('daysji-lock', stop)
    window.addEventListener('pagehide', stop)
    window.addEventListener('keydown', onKey)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('daysji-lock', stop)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('keydown', onKey)
    }
  }, [])
  useEffect(() => {
    if (disabled) cancel()
  }, [disabled])
  // The editor can stay mounted underneath a second sheet during a transition.
  useEffect(() => {
    const layer = textarea.current?.closest('[data-layer]')
    if (!layer) return
    const observer = new MutationObserver(() => {
      if (layer.getAttribute('data-layer') !== 'active') cancel()
    })
    observer.observe(layer, { attributes: true, attributeFilter: ['data-layer'] })
    return () => observer.disconnect()
  }, [textarea])

  async function start(pointer: number, y: number) {
    if (take.current || disabled) return
    if (!isNative) return tell('请在手机应用中使用语音录入')
    const field = textarea.current
    const t: Take = {
      session: uid(),
      before: value,
      pointer,
      y,
      ready: false,
      discard: false,
      finishing: false,
      start: field?.selectionStart ?? value.length,
      end: field?.selectionEnd ?? value.length,
    }
    take.current = t
    change('waiting')
    tell('')
    t.timer = setTimeout(() => cancel('本次录音已结束，请分段录入'), 60000)
    try {
      await native('voiceStart', { session: t.session })
      if (take.current !== t) return
      t.ready = true
      change(t.discard ? 'discard' : 'recording')
    } catch (e) {
      finish(t, e instanceof Error ? e.message : '语音录入暂不可用')
    }
  }
  async function release(pointer: number) {
    const t = take.current
    if (!t || t.pointer !== pointer || t.finishing) return
    if (t.discard || !t.ready) return cancel(t.discard ? '已取消' : '请在麦克风就绪后再松手')
    change('ending')
    t.finishing = true
    clearTimeout(t.timer)
    t.timer = setTimeout(() => cancel('未收到识别结果，请重试'), 12000)
    try {
      const reply = await native('voiceStop', { session: t.session })
      if (take.current !== t) return
      const text = reply.text.trim()
      if (!text) return finish(t, '没有听清，请重新说一次')
      const { value: latest, onChange: write } = current.current
      // Keep any keyboard edits made while waiting for recognition.
      const at = latest === t.before ? t.start : latest.length
      const next = latest.slice(0, at) + text + latest.slice(latest === t.before ? t.end : at)
      write(next)
      finish(t)
      requestAnimationFrame(() => {
        if (textarea.current?.value === next)
          textarea.current.setSelectionRange(at + text.length, at + text.length)
      })
    } catch (e) {
      finish(t, e instanceof Error ? e.message : '未能转成文字，请重试')
    }
  }
  function interrupt(pointer: number) {
    const t = take.current
    if (!t || t.pointer !== pointer || t.finishing) return
    // The OS may take pointer capture when it shows the first permission prompt.
    cancel(t.ready ? '语音输入已中断' : permissionHint)
  }
  const label = {
    idle: '按住说话',
    waiting: '正在准备…',
    recording: '松开转文字',
    discard: '松开取消',
    ending: '正在转文字…',
  }[phase]
  return (
    <div className="voice-control" data-phase={phase}>
      <button
        type="button"
        disabled={disabled}
        aria-label="按住说话"
        aria-pressed={phase === 'recording'}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || take.current) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          void start(e.pointerId, e.clientY)
        }}
        onPointerMove={(e) => {
          const t = take.current
          if (!t || t.pointer !== e.pointerId || t.finishing) return
          t.discard = e.clientY < t.y - 52
          change(t.discard ? 'discard' : t.ready ? 'recording' : 'waiting')
        }}
        onPointerUp={(e) => void release(e.pointerId)}
        onPointerCancel={(e) => interrupt(e.pointerId)}
        onLostPointerCapture={(e) => interrupt(e.pointerId)}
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
          if (take.current?.pointer === -1) cancel()
        }}
      >
        {phase === 'discard' ? <MicOff size={18} /> : <Mic size={18} />}
        {label}
      </button>
      <span role="status">{phase === 'recording' ? '上滑取消' : message}</span>
    </div>
  )
}

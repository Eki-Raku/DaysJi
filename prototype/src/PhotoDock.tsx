import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ImageOff, ListChecks, ScanText } from 'lucide-react'
import { useApp } from './store'
import './photo-dock.css'

type Position = { x: number; y: number }
type Drag = Position & { id: number; width: number; height: number; start: Position }
const clamp = (value: number) => Math.max(0, Math.min(1, value))

// KMS RecognitionIndicator: one draggable edge tab above the navigation bar.
// Keep normalized coordinates across resizes. No preview or text leaves review.
export function PhotoDock({ menuOpen }: { menuOpen: boolean }) {
  const { photoTask: { task }, push, layers, leaving, vault } = useApp()
  const [dock, place] = useState<Position>({ x: 1, y: 0.82 })
  const [dragging, move] = useState<Position>()
  const drag = useRef<Drag | null>(null)
  const moved = useRef(false)
  const [folded, fold] = useState(false)
  useEffect(() => {
    fold(false)
    if (!task) return
    const timer = setTimeout(() => fold(true), 2100)
    return () => clearTimeout(timer)
  }, [task])
  const hidden = vault || !!layers.length || !!leaving || menuOpen
  const label = !task ? '' : task.status === 'ready' ? `${task.rows.length} 条待校对`
    : task.status === 'failed' ? '识别失败' : '正在识别照片'

  function begin(e: PointerEvent<HTMLButtonElement>) {
    if (!e.isPrimary || e.button !== 0) return
    const el = e.currentTarget
    const parent = el.parentElement!
    moved.current = false
    drag.current = {
      id: e.pointerId, start: dock, x: e.clientX, y: e.clientY,
      width: Math.max(1, parent.clientWidth - el.offsetWidth),
      height: Math.max(1, parent.clientHeight - el.offsetHeight),
    }
    el.setPointerCapture(e.pointerId)
  }

  function track(e: PointerEvent<HTMLButtonElement>, end = false) {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    if (end) drag.current = null
    const dx = e.clientX - d.x, dy = e.clientY - d.y
    if (!moved.current && Math.hypot(dx, dy) < 7) return
    moved.current = true
    const x = clamp(d.start.x + dx / d.width), y = clamp(d.start.y + dy / d.height)
    if (end) {
      place({ x: Math.round(x), y })
      move(undefined)
    } else move({ x, y })
  }
  const { x, y } = dragging ?? dock
  return (
    <div className="photo-dock" hidden={hidden}>
      <span className="photo-dock-live" role="status" aria-atomic="true">{label}</span>
      {task && (
        <button type="button" className="photo-tab"
          data-state={task.status} data-side={dock.x ? 'right' : 'left'}
          data-folded={folded || undefined} data-moving={!!dragging || undefined} aria-label={label}
          style={{ left: `${x * 100}%`, top: `${y * 100}%`, transform: `translate(${-x * 100}%, ${-y * 100}%)` }}
          onPointerDown={begin} onPointerMove={(e) => track(e)} onPointerUp={(e) => track(e, true)}
          onLostPointerCapture={() => { drag.current = null; move(undefined) }}
          onClick={(e) => {
            if (e.detail && moved.current) return
            push({ page: 'ocr', origin: e.currentTarget })
          }}>
          <span className="photo-tab-face" key={task.status} aria-hidden>
            {task.status === 'running' ? <span className="photo-scan-icon"><ScanText size={21} /></span>
              : task.status === 'ready' ? <ListChecks size={23} /> : <ImageOff size={21} />}
            <span className="photo-tab-hint">{task.status === 'running' ? '识别中' : task.status === 'ready' ? '待校对' : '识别失败'}</span>
            {task.status === 'ready' && <b>{task.rows.length}</b>}
          </span>
        </button>
      )}
    </div>
  )
}

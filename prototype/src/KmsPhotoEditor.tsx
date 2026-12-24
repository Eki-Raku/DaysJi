import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Eraser, Grid3X3, Hand, Maximize, Undo2, ZoomIn } from 'lucide-react'
import { PhotoMask, PhotoView, photoCanvas, photoOutputSize, type Point, type Size } from './kmsPhotoMask'
import './kms-photo.css'

type Tool = 'mosaic' | 'eraser' | 'pan'
type Photo = { source: HTMLCanvasElement; mask: PhotoMask; frame: Size; view?: PhotoView }
type Gesture = {
  pointers: Map<number, Point>
  mode: 'draw' | 'pan' | 'idle'
  last?: Point
  diameter: number
  erase: boolean
  invalidated: boolean
}

const zero = { x: 0, y: 0 }
const emptyFrame = { width: 0, height: 0 }
const difference = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })
const center = ({ width, height }: Size) => ({ x: width / 2, y: height / 2 })

function viewOf(photo: Photo) {
  return photo.view?.inFrame(photo.frame) ?? new PhotoView(photo.mask.size, photo.frame)
}

function pointerPoint(event: PointerEvent<HTMLCanvasElement>, frame: Size): Point {
  const bounds = event.currentTarget.getBoundingClientRect()
  return {
    x: ((event.clientX - bounds.left) * frame.width) / bounds.width,
    y: ((event.clientY - bounds.top) * frame.height) / bounds.height,
  }
}

function pinchGeometry(points: Point[]) {
  const focus = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), zero)
  focus.x /= points.length
  focus.y /= points.length
  const radius = points.reduce((sum, point) => sum + Math.hypot(point.x - focus.x, point.y - focus.y), 0)
  return { focus, radius }
}

// PhotoCanvas and brush controls from KnowMyShare's kms/ui/PhotoEditor.kt (8e9f257).
export function KmsPhotoEditor({
  image,
  restoredMask,
  disabled,
  onPreview,
}: {
  image: string
  restoredMask?: PhotoMask
  disabled: boolean
  onPreview: (png: string, dirty: boolean, mask?: PhotoMask) => void
}) {
  const stage = useRef<HTMLCanvasElement>(null)
  const photo = useRef<Photo | undefined>(undefined)
  const gesture = useRef<Gesture | undefined>(undefined)
  const notify = useRef(onPreview)
  const [size, setSize] = useState<Size>()
  const [tool, setTool] = useState<Tool>('mosaic')
  const [tips, setTips] = useState({ mosaic: 28, eraser: 36 })
  const [touching, setTouching] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  const [canUndo, setCanUndo] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useLayoutEffect(() => {
    notify.current = onPreview
  }, [onPreview])

  const paint = useCallback(() => {
    const canvas = stage.current
    const current = photo.current
    if (!canvas || !current) return
    const { width, height } = current.frame
    if (!width || !height) return
    const ratio = Math.min(3, window.devicePixelRatio || 1)
    const pixelsWide = Math.max(1, Math.round(width * ratio))
    const pixelsHigh = Math.max(1, Math.round(height * ratio))
    if (canvas.width !== pixelsWide) canvas.width = pixelsWide
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Preview canvas is unavailable')
    const { origin, scale } = viewOf(current)
    ctx.resetTransform()
    ctx.clearRect(0, 0, pixelsWide, pixelsHigh)
    const xRatio = pixelsWide / width
    const yRatio = pixelsHigh / height
    ctx.setTransform(scale * xRatio, 0, 0, scale * yRatio, origin.x * xRatio, origin.y * yRatio)
    current.mask.draw(ctx, current.source)
  }, [])

  const publish = useCallback(() => {
    const current = photo.current
    if (!current || gesture.current) return
    setCanUndo(current.mask.canUndo)
    let png = ''
    try {
      paint()
      png = current.mask.renderPng(current.source)
      setError('')
    } catch {
      setError('无法生成预览，请重试或重新选图')
    }
    notify.current(png, current.mask.dirty, current.mask)
  }, [paint])

  const endGesture = useCallback(
    (commit: boolean, restorePreview = true) => {
      const active = gesture.current
      if (!active) return
      gesture.current = undefined
      const canvas = stage.current
      for (const pointer of active.pointers.keys()) {
        if (canvas?.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer)
      }
      photo.current?.mask.finish(commit && active.mode === 'draw')
      setTouching(false)
      if (active.invalidated && restorePreview) publish()
    },
    [publish],
  )

  useLayoutEffect(() => {
    const canvas = stage.current
    if (!canvas) return
    endGesture(false, false)
    photo.current = undefined
    canvas.width = 1
    setSize(undefined)
    setCanUndo(false)
    setZoomed(false)
    setError('')
    notify.current('', false)

    const decoded = new Image()
    const unreadable = () => setError('无法读取图片，请重试或重新选图')
    const releaseDecoded = () => {
      decoded.onload = null
      decoded.onerror = null
      decoded.removeAttribute('src')
    }
    decoded.onload = () => {
      try {
        const size = photoOutputSize({ width: decoded.naturalWidth, height: decoded.naturalHeight })
        const source = photoCanvas(size, false)
        source.fillStyle = '#ffffff'
        source.fillRect(0, 0, size.width, size.height)
        source.drawImage(decoded, 0, 0, size.width, size.height)
        photo.current = {
          source: source.canvas,
          mask: restoredMask ?? new PhotoMask(size),
          frame: { width: canvas.clientWidth, height: canvas.clientHeight },
        }
        setSize(size)
      } catch {
        setError('无法生成预览，请重试或重新选图')
        return
      } finally {
        releaseDecoded()
      }
      publish()
    }
    decoded.onerror = unreadable
    if (image.startsWith('data:image/')) decoded.src = image
    else unreadable()
    return releaseDecoded
  }, [image, restoredMask, attempt, endGesture, publish])

  useLayoutEffect(() => {
    const canvas = stage.current
    if (!canvas) return
    const observer = new ResizeObserver(() => {
      const current = photo.current
      if (!current) return
      const frame = { width: canvas.clientWidth, height: canvas.clientHeight }
      if (frame.width === current.frame.width && frame.height === current.frame.height) return
      current.frame = frame
      if (gesture.current) endGesture(false)
      else paint()
    })
    observer.observe(canvas)
    const cancel = () => endGesture(false)
    const onHidden = () => {
      if (document.hidden) cancel()
    }
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      observer.disconnect()
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', onHidden)
    }
  }, [endGesture, paint])

  useLayoutEffect(() => {
    if (disabled) endGesture(false)
  }, [disabled, endGesture])

  function setView(current: Photo, view?: PhotoView) {
    current.view = view
    setZoomed((view?.zoom ?? 1) > 1)
    paint()
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    const current = photo.current
    if (disabled || !current || !current.frame.width || !current.frame.height || event.button !== 0) return
    const point = pointerPoint(event, current.frame)
    event.currentTarget.setPointerCapture(event.pointerId)
    const active = gesture.current
    if (active) {
      active.pointers.set(event.pointerId, point)
      // KMS cancels the whole provisional stroke when a second finger lands.
      current.mask.finish(false)
      active.mode = 'idle'
      paint()
      return
    }
    const imagePoint = viewOf(current).toImage(point)
    const inside =
      imagePoint.x >= 0 &&
      imagePoint.x < current.mask.size.width &&
      imagePoint.y >= 0 &&
      imagePoint.y < current.mask.size.height
    const mode = tool === 'pan' ? 'pan' : inside ? 'draw' : 'idle'
    const erase = tool === 'eraser'
    const diameter = erase ? tips.eraser : tips.mosaic
    gesture.current = {
      pointers: new Map([[event.pointerId, point]]),
      mode,
      last: imagePoint,
      diameter,
      erase,
      invalidated: mode === 'draw',
    }
    setTouching(true)
    if (mode === 'draw') {
      notify.current('', current.mask.dirty)
      if (current.mask.stroke(imagePoint, imagePoint, diameter, erase)) paint()
    }
  }

  function drawTo(current: Photo, active: Gesture, point: Point) {
    const next = viewOf(current).toImage(point)
    const from = active.last!
    if (
      (from.x !== next.x || from.y !== next.y) &&
      current.mask.stroke(from, next, active.diameter, active.erase)
    )
      paint()
    active.last = next
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const current = photo.current
    const active = gesture.current
    const previous = active?.pointers.get(event.pointerId)
    if (!current || !active || !previous) return
    const next = pointerPoint(event, current.frame)
    const before = Array.from(active.pointers.values())
    active.pointers.set(event.pointerId, next)
    const view = viewOf(current)
    if (before.length > 1) {
      const oldPinch = pinchGeometry(before)
      const newPinch = pinchGeometry(Array.from(active.pointers.values()))
      const factor = oldPinch.radius > 0 && newPinch.radius > 0 ? newPinch.radius / oldPinch.radius : 1
      setView(current, view.transform(oldPinch.focus, difference(newPinch.focus, oldPinch.focus), factor))
    } else if (active.mode === 'draw') {
      drawTo(current, active, next)
    } else if (active.mode === 'pan') {
      setView(current, view.transform(previous, difference(next, previous), 1))
    }
  }

  function finish(event: PointerEvent<HTMLCanvasElement>) {
    const active = gesture.current
    const current = photo.current
    if (!active?.pointers.has(event.pointerId) || !current) return
    if (active.mode === 'draw') drawTo(current, active, pointerPoint(event, current.frame))
    active.pointers.delete(event.pointerId)
    if (!active.pointers.size) endGesture(true)
  }

  const unavailable = disabled || !size || touching
  const diameter = tool === 'eraser' ? tips.eraser : tips.mosaic
  return (
    <div className="kms-photo">
      <canvas
        ref={stage}
        className="kms-photo-stage"
        width={1}
        height={1}
        style={size ? { aspectRatio: `${size.width} / ${size.height}` } : undefined}
        role="img"
        aria-label="照片预览"
        tabIndex={disabled || !zoomed ? -1 : 0}
        data-tool={disabled || !size ? undefined : tool}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={(event) => {
          if (gesture.current?.pointers.has(event.pointerId)) endGesture(false)
        }}
        onLostPointerCapture={(event) => {
          if (gesture.current?.pointers.has(event.pointerId)) endGesture(false)
        }}
        onKeyDown={(event) => {
          const current = photo.current
          if (unavailable || !current || !zoomed) return
          const shifts: Record<string, Point> = {
            ArrowLeft: { x: 40, y: 0 },
            ArrowRight: { x: -40, y: 0 },
            ArrowUp: { x: 0, y: 40 },
            ArrowDown: { x: 0, y: -40 },
          }
          const shift = shifts[event.key]
          if (!shift || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          event.preventDefault()
          setView(current, viewOf(current).transform(center(current.frame), shift, 1))
        }}
      />
      <div className="kms-photo-tools" role="group" aria-label="照片工具">
        <button
          type="button"
          disabled={unavailable}
          aria-pressed={tool === 'mosaic'}
          onClick={() => setTool('mosaic')}
        >
          <Grid3X3 size={17} aria-hidden />
          马赛克
        </button>
        <button
          type="button"
          disabled={unavailable}
          aria-pressed={tool === 'eraser'}
          onClick={() => setTool('eraser')}
        >
          <Eraser size={17} aria-hidden />
          橡皮擦
        </button>
        <button
          type="button"
          disabled={unavailable}
          aria-pressed={tool === 'pan'}
          onClick={() => {
            const current = photo.current
            if (!current) return
            setTool('pan')
            if (!zoomed) setView(current, viewOf(current).transform(center(current.frame), zero, 2))
          }}
        >
          <Hand size={17} aria-hidden />
          平移
        </button>
        <button
          type="button"
          disabled={unavailable}
          onClick={() => {
            const current = photo.current
            if (current)
              setView(current, zoomed ? undefined : viewOf(current).transform(center(current.frame), zero, 2))
          }}
        >
          {zoomed ? <Maximize size={17} aria-hidden /> : <ZoomIn size={17} aria-hidden />}
          {zoomed ? '全图' : '放大'}
        </button>
        <button
          type="button"
          disabled={unavailable || !canUndo}
          onClick={() => {
            const current = photo.current
            if (!current || gesture.current) return
            notify.current('', current.mask.dirty)
            current.mask.undo()
            publish()
          }}
        >
          <Undo2 size={17} aria-hidden />
          撤销
        </button>
      </div>
      {tool !== 'pan' && (
        <label className="kms-photo-tip">
          <span>笔宽</span>
          <input
            type="range"
            min={10}
            max={64}
            step={2}
            value={diameter}
            disabled={unavailable}
            aria-label={tool === 'eraser' ? '橡皮擦大小' : '马赛克大小'}
            onChange={(event) => setTips({ ...tips, [tool]: Number(event.target.value) })}
          />
          <span className="kms-tip-size" aria-hidden="true">
            <i style={{ width: Math.min(28, Math.max(4, diameter / 3)) }} />
          </span>
        </label>
      )}
      {error && (
        <div className="kms-photo-error">
          <span role="alert">{error}</span>
          <button
            type="button"
            disabled={disabled || touching}
            onClick={() => {
              if (photo.current) publish()
              else setAttempt((value) => value + 1)
            }}
          >
            重试
          </button>
        </div>
      )}
    </div>
  )
}

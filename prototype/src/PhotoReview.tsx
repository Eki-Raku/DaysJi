import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Calendar, Maximize2, X } from 'lucide-react'
import { isDateValid, type DatePrecision } from './ocrParse'
import type { NormalizedBox } from './ocrGeometry'

export function ReviewDrawer({
  title,
  children,
  close,
  alert = false,
  busy = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  alert?: boolean
  busy?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current!
    const before = document.activeElement
    const head = panel.closest('.sheet')?.querySelector<HTMLElement>('.sheet-top')
    if (head) head.inert = true
    const target = panel.querySelector<HTMLElement>('[data-dialog-focus]') || panel
    target.focus({ preventScroll: true })
    return () => {
      if (head) head.inert = false
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [title])
  return (
    <div
      className="ocr-exit-overlay"
      onClick={(e) => {
        if (!busy && e.target === e.currentTarget) close()
      }}
    >
      <div
        className="ocr-exit-dialog"
        ref={ref}
        tabIndex={-1}
        aria-modal="true"
        role={alert ? 'alertdialog' : 'dialog'}
        aria-label={title}
      >
        <div className="review-drawer-top">
          <h3>{title}</h3>
          {!alert && (
            <button type="button" className="icon" aria-label="收起" disabled={busy} onClick={close}>
              <X size={20} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  )
}

type DateItem = {
  date: string
  precision: DatePrecision
}

export function dateLabel(date: string, precision: DatePrecision) {
  if (precision === 'pending') return '日期待定'
  const [year, month, day] = date.split('-')
  if (!year || !month) return '选择日期'
  return year + '年' + Number(month) + '月' + (day ? Number(day) + '日' : '')
}

export function ReviewDateDrawer({
  item,
  save,
  close,
}: {
  item: DateItem
  save: (date: string, precision: DatePrecision) => void
  close: () => void
}) {
  const [precision, choose] = useState(item.precision)
  const [day, setDay] = useState(item.precision === 'day' ? item.date : '')
  const [month, setMonth] = useState(item.precision === 'pending' ? '' : item.date.slice(0, 7))
  const value = precision === 'pending' ? '待定' : precision === 'day' ? day : month
  return (
    <ReviewDrawer title="记录日期" close={close}>
      <div className="review-options" role="group" aria-label="日期精度">
        {(
          [
            ['day', '具体日期'],
            ['month', '仅年月'],
            ['pending', '待定'],
          ] as const
        ).map(([mode, label]) => (
          <button key={mode} type="button" aria-pressed={mode === precision} onClick={() => choose(mode)}>
            {label}
          </button>
        ))}
      </div>
      {precision !== 'pending' && (
        <label className="review-picker">
          <Calendar size={18} aria-hidden />
          {value ? dateLabel(value, precision) : precision === 'day' ? '选择具体日期' : '选择年月'}
          <input
            key={precision}
            aria-label={precision === 'day' ? '选择具体日期' : '选择年月'}
            type={precision === 'day' ? 'date' : 'month'}
            value={value}
            onChange={(e) => {
              const v = e.target.value
              if (precision === 'day') {
                setDay(v)
                setMonth(v.slice(0, 7))
              } else {
                setMonth(v)
                if (v !== day.slice(0, 7)) setDay('')
              }
            }}
          />
        </label>
      )}
      <button
        className="primary full"
        type="button"
        disabled={!isDateValid(value, precision)}
        onClick={() => save(value, precision)}
      >
        {precision === 'pending' ? '保留待定' : '确定'}
      </button>
    </ReviewDrawer>
  )
}

// Show a readable strip around the current lines. The full zoomable paper is
// one tap away and keeps all original coordinates for correction and cropping.
export function PaperPreview({
  image,
  box,
  open,
  loaded,
}: {
  image: string
  box: NormalizedBox | null
  open: () => void
  loaded: (width: number, height: number) => void
}) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    const img = node.querySelector('img')!
    const locate = () => {
      if (!img.naturalWidth || !node.clientWidth) return
      const { clientWidth: w, clientHeight: h } = node
      const ratio = Math.max(w / img.naturalWidth, h / img.naturalHeight)
      if (!box) {
        node.scrollTop = 0
        img.style.objectPosition = '50% 0%'
        return
      }
      const width = img.naturalWidth * ratio
      const targetX = (box.x + box.width / 2) * width - w / 2
      const x = width > w ? Math.min(100, Math.max(0, (100 * targetX) / (width - w))) : 50
      img.style.objectPosition = x + '% 0%'
      const lineHeight = box.height * img.clientHeight
      node.scrollTop = box.y * img.clientHeight - Math.max(12, (h - lineHeight) / 2)
    }
    const observer = new ResizeObserver(locate)
    observer.observe(node)
    img.addEventListener('load', locate)
    locate()
    return () => {
      observer.disconnect()
      img.removeEventListener('load', locate)
    }
  }, [image, box?.x, box?.y, box?.width, box?.height])
  return (
    <button type="button" className="paper-preview" onClick={open} aria-label="查看整页原图">
      <span className="paper-strip" ref={ref}>
        <img
          alt=""
          draggable={false}
          src={image}
          onLoad={(e) => loaded(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
        />
      </span>
      <span className="paper-link">
        <Maximize2 size={15} aria-hidden />
        原图
      </span>
    </button>
  )
}

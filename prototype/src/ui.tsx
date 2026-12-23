import {
  createContext,
  useContext,
  type CSSProperties,
  type MouseEventHandler,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react'
import Spot from './Spot'
import { X, ChevronRight, Star, Footprints, LockKeyhole, ChevronLeft, Inbox } from 'lucide-react'
import { useApp, dayName } from './store'
import { bindEdgeSwipe } from './edgeSwipe'
import type { Entry } from './types'
export const SheetDepth = createContext(0)

export function useKeyboardInset(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const sync = () => {
      const el = ref.current
      if (!el) return
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)))
      el.style.setProperty('--kb-inset', inset > 0 ? `${inset}px` : '0px')
    }
    sync()
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    return () => {
      vv.removeEventListener('resize', sync)
      vv.removeEventListener('scroll', sync)
    }
  }, [ref])
}

export function Sheet({
  title,
  children,
  right,
  onClose,
  detail = false,
}: {
  detail?: boolean
  title: string
  children: ReactNode
  right?: ReactNode
  onClose?: () => void
}) {
  const { pop, layers, vault, leaving, finishSwipe } = useApp()
  const ref = useRef<HTMLDivElement>(null)
  const close = onClose || pop
  const depth = useContext(SheetDepth)
  const back = detail || depth > 0
  const layer = depth === layers.length - 1 ? layers[depth] : undefined
  // Android WebView will hide the active dialog from TalkBack if its background
  // sibling still claims modal focus during the push animation.
  const modal = !detail && !!layer
  useLayoutEffect(() => {
    const sheet = ref.current
    if (!detail || !layer || leaving || !sheet?.closest('[data-layer=active]')) return
    return bindEdgeSwipe(sheet, layer, vault, () => finishSwipe(layer))
  }, [detail, layer, leaving, vault, finishSwipe])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const prev = document.activeElement
    const target = el.querySelector<HTMLElement>('[data-focus]') || el
    target.focus({ preventScroll: true })
    return () => {
      queueMicrotask(() => {
        if (
          (document.activeElement === document.body || el.contains(document.activeElement)) &&
          prev instanceof HTMLElement &&
          prev.isConnected &&
          !prev.closest('[hidden], [inert]')
        )
          prev.focus({ preventScroll: true })
      })
    }
  }, [])
  // When an in-place action removes the focused row, keyboard focus can fall back to body.
  useLayoutEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        event.target === document.body &&
        ref.current &&
        !ref.current.closest('[hidden], [inert]')
      ) {
        event.preventDefault()
        close()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [close])
  return (
    <div
      className={detail ? 'shade detail-page' : 'shade'}
      onClick={(e) => {
        if (!detail && e.currentTarget === e.target) close()
      }}
    >
      <div
        className="sheet"
        role={detail ? 'region' : 'dialog'}
        aria-modal={modal || undefined}
        aria-label={title}
        tabIndex={-1}
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            close()
          }
          if (e.key === 'Tab') {
            const list = ref.current?.querySelectorAll<HTMLElement>(
              'button:enabled,input:enabled,select:enabled,textarea:enabled',
            )
            if (!list?.length) return
            const a = list[0],
              b = list[list.length - 1]
            if (e.shiftKey && (e.target === a || e.target === ref.current)) {
              e.preventDefault()
              b.focus()
            } else if (!e.shiftKey && e.target === b) {
              e.preventDefault()
              a.focus()
            }
          }
        }}
      >
        <div className="sheet-top">
          <button className="icon" onClick={close} aria-label={back ? '返回' : '关闭'}>
            {back ? <ChevronLeft /> : <X />}
          </button>
          <h2>{title}</h2>
          <div>{right}</div>
        </div>
        <div className="sheet-scroll">{children}</div>
      </div>
    </div>
  )
}
export function Row({
  children,
  onClick,
  detail,
  icon,
  danger = false,
}: {
  children: ReactNode
  onClick: MouseEventHandler<HTMLButtonElement>
  detail?: ReactNode
  icon?: ReactNode
  danger?: boolean
}) {
  return (
    <button onClick={onClick} className={'row ' + (danger ? 'danger' : '')}>
      {icon}
      <span>{children}</span>
      {detail && <small>{detail}</small>}
      <ChevronRight size={18} />
    </button>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="empty">
      <Inbox size={30} />
      {children}
    </div>
  )
}
export function Toggle({
  checked,
  onClick,
  label,
}: {
  checked: boolean
  onClick: () => void
  label: string
}) {
  return (
    <button className="row" role="switch" aria-checked={checked} onClick={onClick}>
      <span>{label}</span>
      <b className="switch" />
    </button>
  )
}
export function Segment({
  items,
  value,
  onChange,
}: {
  items: string[]
  value: string
  onChange: (v: string) => void
}) {
  return (
    <div
      className="segment"
      style={{ '--column': items.indexOf(value), '--columns': items.length } as CSSProperties}
    >
      {items.map((i) => (
        <button key={i} aria-pressed={value === i} onClick={() => onChange(i)}>
          {i}
        </button>
      ))}
    </div>
  )
}
export function Feed({ items, short = false }: { items: Entry[]; short?: boolean }) {
  const { push, vault } = useApp()
  return (
    <div className="feed">
      {items.map((e) => (
        <button
          className="node"
          data-entry={e.id}
          key={e.id}
          onClick={(event) => push({ page: 'entry', id: e.id, origin: event.currentTarget })}
        >
          <span className="time">
            {!short && dayName(e.date) + '  '}
            {e.time}
            {e.important && <Star size={14} fill="currentColor" />}
            {vault && <LockKeyhole size={13} />}
          </span>
          <span className="node-copy">
            {e.icon && <Spot name={e.icon} />}
            {e.text}
          </span>
          {!!e.tags.length && (
            <span className="tags">
              {e.tags.map((t) => (
                <span key={t} className="tag">
                  {t === '运动' && <Footprints size={14} />}
                  {t}
                </span>
              ))}
            </span>
          )}
        </button>
      ))}
    </div>
  )
}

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

export function StripEdges({ strip, start, end }: {
  strip: React.RefObject<HTMLDivElement | null>; start: string; end: string
}) {
  return (
    <div className="strip-edges">
      <button onClick={() => strip.current?.scrollTo({ left: 0 })} aria-label={'显示' + start}>
        <ChevronLeft aria-hidden size={16} />{start}
      </button>
      <span>左右滑动查看</span>
      <button onClick={() => strip.current?.scrollTo({ left: strip.current.scrollWidth })} aria-label={'显示' + end}>
        {end}<ChevronRight aria-hidden size={16} />
      </button>
    </div>
  )
}

// In split view a week can be wider than the window. Only scroll the date strip.
export function useDayStrip(ref: React.RefObject<HTMLDivElement | null>, page: string) {
  useLayoutEffect(() => {
    const strip = ref.current
    if (!strip) return
    const edges = () => {
      const overflow = strip.scrollWidth - strip.clientWidth
      strip.toggleAttribute('data-scroll-start', overflow > 1 && strip.scrollLeft > 1)
      strip.toggleAttribute('data-scroll-end', overflow - strip.scrollLeft > 1)
    }
    const reveal = () => {
      if (!strip.clientWidth || strip.clientWidth >= 7 * 48) return edges()
      const index = Array.from(strip.querySelectorAll('button')).findIndex(
        (node) => node.getAttribute('aria-pressed') === 'true',
      )
      // Align to an edge so the dates at both ends are never half hidden together.
      strip.scrollLeft = index >= 0 && index % 7 < 3 ? 0 : 7 * 48 - strip.clientWidth
      edges()
    }
    reveal()
    strip.addEventListener('scroll', edges, { passive: true })
    const resize = new ResizeObserver(reveal)
    resize.observe(strip)
    return () => {
      resize.disconnect()
      strip.removeEventListener('scroll', edges)
    }
  }, [ref, page])
}

export function useKeyboardInset(ref: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const sync = () => {
      const el = ref.current
      if (!el) return
      // WKWebView can pan the document AND shrink innerHeight for one keyboard.
      // Size the editor to the visible area, then offset only the part below it.
      if (el.matches('.native .sheet:has(.composer)')) {
        const layout = document.documentElement.clientHeight
        const covered = Math.max(0, Math.round(layout - vv.height))
        if (covered > 0 && vv.scale === 1) {
          el.style.setProperty('--editor-viewport', `${vv.height}px`)
          el.style.setProperty('--editor-bottom', `${Math.max(0, covered - vv.offsetTop)}px`)
          el.style.setProperty('--kb-inset', '0px')
          return
        }
        el.style.removeProperty('--editor-viewport')
        el.style.removeProperty('--editor-bottom')
      }
      const inset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)))
      el.style.setProperty('--kb-inset', inset > 0 ? `${inset}px` : '0px')
    }
    sync()
    window.addEventListener('resize', sync)
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    return () => {
      window.removeEventListener('resize', sync)
      vv.removeEventListener('resize', sync)
      vv.removeEventListener('scroll', sync)
    }
  }, [ref])
}

export function focusableIn(root: HTMLElement) {
  return Array.from(
    root.querySelectorAll<HTMLElement>('button,input,select,textarea,summary,a[href],[tabindex]'),
  ).filter(
    (item) =>
      item.tabIndex >= 0 &&
      !item.matches(':disabled') &&
      !item.closest('[inert],[hidden]') &&
      item.getClientRects().length > 0,
  )
}

// WKWebView sizes and aligns the native shadow value independently. Keep the
// system picker and render its value in an ordinary, correctly sized label.
export function TimeField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (next: string) => void
}) {
  return (
    <span className="time-field">
      <span aria-hidden="true">{value || '选择时间'}</span>
      <input
        type="time"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </span>
  )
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
  useKeyboardInset(ref)
  const close = onClose || pop
  const backdropStart = useRef<{ x: number; y: number } | null>(null)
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
      onPointerDown={(event) => {
        backdropStart.current =
          event.target === event.currentTarget ? { x: event.clientX, y: event.clientY } : null
      }}
      onClick={(event) => {
        // The moving sheet may pass under a finger during a drag. Dismiss only a backdrop tap.
        const start = backdropStart.current
        backdropStart.current = null
        if (
          !detail &&
          event.currentTarget === event.target &&
          start &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) < 10
        )
          close()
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
            const list = ref.current && focusableIn(ref.current)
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
export function PrivateMark() {
  return <LockKeyhole className="private-mark" size={14} role="img" aria-label="私密" />
}
export function Row({
  children,
  onClick,
  detail,
  icon,
  privateItem,
  danger = false,
}: {
  children: ReactNode
  onClick: MouseEventHandler<HTMLButtonElement>
  detail?: ReactNode
  icon?: ReactNode
  privateItem?: boolean
  danger?: boolean
}) {
  return (
    <button onClick={onClick} data-private-item={privateItem || undefined} className={'row ' + (danger ? 'danger' : '')}>
      {icon}
      <span>{children}{privateItem && <PrivateMark />}</span>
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
  const { push } = useApp()
  return (
    <div className="feed">
      {items.map((e) => (
        <button
          className="node"
          data-entry={e.id}
          data-private-item={e.private || undefined}
          key={e.id}
          onClick={(event) => push({ page: 'entry', id: e.id, origin: event.currentTarget })}
        >
          <span className="time">
            {!short && dayName(e.date) + '  '}
            {e.time}
            {e.important && <Star size={14} fill="currentColor" role="img" aria-label="重要" />}
            {e.private && <PrivateMark />}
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

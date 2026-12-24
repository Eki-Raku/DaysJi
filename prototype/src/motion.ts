import { useLayoutEffect, useRef } from 'react'
import type { Layer, Tab } from './store'

export const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
const spatial = 'cubic-bezier(.2,0,0,1)'
const settle = 'cubic-bezier(.18,.85,.24,1)'
const active = new Set<Animation>()
const decorations = new Set<Element>()
export const isDetail = (l: Layer) => ['entry', 'plan', 'chain', 'digest'].includes(l.page)
export const canMove = () => !reduce.matches && !document.hidden && !!Element.prototype.animate

// Interruptible presentation only. Navigation, focus and writes never wait for an animation.
function play(el: Element, frames: Keyframe[], duration: number, delay = 0, easing = spatial) {
  const animation = el.animate(frames, { duration, delay, easing, fill: 'backwards' })
  active.add(animation)
  animation.onfinish = animation.oncancel = () => active.delete(animation)
  return animation
}

function finishMotion() {
  bridge?.dispose()
  active.forEach((a) => a.cancel())
  active.clear()
  decorations.forEach((el) => el.remove())
  decorations.clear()
  document.querySelectorAll('main.leaving-tab').forEach((page) => page.classList.remove('leaving-tab'))
}

// Two short pages share one scrim. Never keep an OCR image or a private draft
// around for an exit animation. The unlock prompt itself contains no records.
export function bridgesSheets(parent?: Layer, child?: Layer) {
  return (
    !!parent &&
    !!child &&
    !isDetail(parent) &&
    !isDetail(child) &&
    parent.page !== 'ocr' &&
    child.page !== 'ocr' &&
    !document.querySelector('[data-private-draft], [data-private-target]')
  )
}

type Bridge = {
  child: HTMLElement
  track: Animation
  position: (layer: HTMLElement) => number | undefined
  dispose: () => void
}
let bridge: Bridge | undefined

function bridgeSheets(parent: HTMLElement, child: HTMLElement, back: boolean, onDone?: () => void) {
  // While pushing, the old sheet is an inert, normally hidden React ancestor.
  // On pop both original elements still exist, so no view snapshots are needed.
  const from = parent.querySelector<HTMLElement>(':scope > .shade > .sheet')
  const to = child.querySelector<HTMLElement>(':scope > .shade > .sheet')
  // Capture each live drawer before disposing the previous pair. A quick pop
  // followed by a different push reuses just the parent, at its in-flight offset.
  const fromStart = bridge?.position(parent) ?? (back ? 1 : 0)
  const toStart = bridge?.position(child) ?? (back ? 0 : 1)
  const fromEnd = back ? 0 : 1
  const toEnd = 1 - fromEnd
  const travel = Math.max(Math.abs(fromStart - fromEnd), Math.abs(toStart - toEnd))
  finishMotion()
  if (!from || !to || travel < 0.001) {
    onDone?.()
    return
  }
  parent.classList.add('bridge-base')
  child.classList.add('bridge-next')
  const timing: KeyframeAnimationOptions = {
    duration: (back ? 280 : 310) * travel,
    easing: 'cubic-bezier(.28,.04,.2,1)',
    fill: 'both',
  }
  const frame = (offset: number) => ({ transform: 'translate3d(0,' + offset * 100 + '%,0)' })
  const base = from.animate([frame(fromStart), frame(fromEnd)], timing)
  const track = to.animate([frame(toStart), frame(toEnd)], timing)
  const offset = (animation: Animation, a: number, b: number) =>
    a + (b - a) * (animation.effect?.getComputedTiming().progress ?? 0)
  const position = (layer: HTMLElement) => {
    if (layer === parent) return offset(base, fromStart, fromEnd)
    if (layer === child) return offset(track, toStart, toEnd)
  }
  const dispose = () => {
    if (bridge?.track !== track) return
    bridge = undefined
    parent.classList.remove('bridge-base')
    child.classList.remove('bridge-next')
    base.cancel()
    track.cancel()
    onDone?.()
  }
  bridge = { child, track, position, dispose }
  track.addEventListener('finish', dispose)
  track.addEventListener('cancel', dispose)
}

function decoration(root: HTMLElement, rect: DOMRect, cls: string) {
  const box = root.getBoundingClientRect()
  const el = document.createElement('div')
  el.setAttribute('aria-hidden', 'true')
  el.className = 'motion-art ' + cls
  Object.assign(el.style, {
    left: rect.x - box.x + 'px',
    top: rect.y - box.y + 'px',
    width: rect.width + 'px',
    height: rect.height + 'px',
  })
  root.append(el)
  decorations.add(el)
  return el
}

function removeAfter(el: Element, animation: Animation) {
  const dispose = () => {
    el.remove()
    decorations.delete(el)
  }
  animation.addEventListener('finish', dispose)
  animation.addEventListener('cancel', dispose)
}

// The page, its card surface and its contents share a single progress value.
// The real title and icon move at uniform scale; no text or page snapshots.
const openTime = 460
const openings = new WeakMap<HTMLElement, Animation>()

function bounds(rect: DOMRect, page: DOMRect, radius: number) {
  return (
    'inset(' +
    [rect.top - page.top, page.right - rect.right, page.bottom - rect.bottom, rect.left - page.left]
      .map((n) => Math.max(n, 0) + 'px')
      .join(' ') +
    ' round ' +
    radius +
    'px)'
  )
}

function place(from: DOMRect, to: DOMRect, scale: number, scaleY = scale) {
  const dx = from.left - to.left + (from.width - to.width) / 2
  const dy = from.top - to.top + (from.height - to.height) / 2
  return 'translate(' + dx + 'px, ' + dy + 'px) scale(' + scale + ', ' + scaleY + ')'
}

// Measure glyphs instead of a stretched flex item. Align the first line of wrapped titles.
function firstLine(el: Element) {
  const range = document.createRange()
  range.selectNodeContents(el)
  return range.getClientRects()[0] || el.getBoundingClientRect()
}

function pageTransition(
  sheet: HTMLElement,
  layer: Layer,
  back: boolean,
  progress = 1,
  interactive?: Animation[],
) {
  const origin = layer.origin
  const hero = sheet.querySelector<HTMLElement>('.receipt, .chain-lead')
  const scroll = sheet.querySelector<HTMLElement>('.sheet-scroll')!
  const page = sheet.getBoundingClientRect()
  const start = origin?.getBoundingClientRect()
  const duration = back ? 350 : openTime
  const easing = back && progress === 1 ? 'cubic-bezier(.61,.01,.76,1)' : 'cubic-bezier(.36,.04,.23,1)'
  function track(el: Element, frames: Keyframe[]) {
    if (interactive) {
      // Paused, linear tracks let the pointer visit any frame in either direction.
      const a = el.animate(frames, { duration: 1000, fill: 'both' })
      a.pause()
      a.currentTime = 1000
      interactive.push(a)
      return a
    }
    const a = play(el, frames, duration, 0, easing)
    if (back) {
      a.effect?.updateTiming({ direction: 'reverse', fill: 'both' })
      a.currentTime = (1 - progress) * duration
    }
    return a
  }
  const fallback = () => {
    if (interactive) return track(sheet, [{ translate: '100% 0' }, { translate: '0 0' }])
    const frames = [
      { opacity: 0, translate: '22px 0' },
      { opacity: 1, translate: '0 0' },
    ]
    const animation = play(sheet, back ? frames.reverse() : frames, back ? 170 : 230)
    if (back) animation.effect?.updateTiming({ fill: 'both' })
    return animation
  }
  if (
    !origin ||
    !start?.width ||
    !hero ||
    (!interactive && scroll.scrollTop > 6) ||
    start.bottom <= page.top ||
    start.top >= page.bottom ||
    start.height > page.height
  )
    return fallback()

  const surface = hero.querySelector<HTMLElement>('.hero-color')!
  const end = surface.getBoundingClientRect()
  const row = origin.matches('.rec,.node,.excerpt,.row')
  const radius = row ? 16 : parseFloat(getComputedStyle(origin).borderTopLeftRadius)
  const scaleX = start.width / end.width
  const scaleY = start.height / end.height
  const paper = getComputedStyle(sheet).backgroundColor
  const sourceColor = row ? paper : getComputedStyle(origin).backgroundColor

  const sourceIcon = origin.querySelector('.spot, .clock, .lucide-book-open')
  const icon = hero.querySelector('.spot, .lucide-book-open')
  const moves: [Element, Keyframe[]][] = []
  if (icon && sourceIcon) {
    const a = sourceIcon.getBoundingClientRect()
    const b = icon.getBoundingClientRect()
    const sourceSize = sourceIcon.querySelector('i')?.offsetHeight || a.width
    const targetSize = icon.querySelector('i')?.offsetHeight || b.width
    moves.push([
      icon,
      [
        { transform: place(a, b, sourceSize / targetSize), opacity: 1 },
        { transform: 'none', opacity: 1 },
      ],
    ])
  }
  // When the object starts at the left of a row, lift it above the
  // baseline before it crosses the title, then settle into the header.
  if (icon && origin.matches('.rec')) {
    moves.push([
      icon,
      [
        { translate: '0 0' },
        { translate: '-8px -13px', offset: 0.13 },
        { translate: '-13px -23px', offset: 0.34 },
        { translate: '0 0' },
      ],
    ])
    moves.push([
      icon,
      [
        { backgroundColor: getComputedStyle(sourceIcon!).backgroundColor },
        { backgroundColor: 'transparent', offset: 0.55 },
        { backgroundColor: 'transparent' },
      ],
    ])
  }
  function textMove(from: string, to: string) {
    const dest = hero!.querySelector(to)
    if (!dest) return
    const source = origin!.querySelector(from)
    if (!source) {
      moves.push([dest, [{ opacity: 0 }, { opacity: 0, offset: 0.55 }, { opacity: 1 }]])
      return
    }
    const a = firstLine(source)
    const b = firstLine(dest)
    const ratio = parseFloat(getComputedStyle(source).fontSize) / parseFloat(getComputedStyle(dest).fontSize)
    const frame = dest.getBoundingClientRect()
    const pivot = b.left - frame.left + 'px ' + (b.top - frame.top + b.height / 2) + 'px'
    const dx = a.left - b.left
    const dy = a.top - b.top + (a.height - b.height) / 2
    const same = source.textContent?.trim() === dest.textContent?.trim()
    moves.push([
      dest,
      [
        {
          transformOrigin: pivot,
          transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + ratio + ')',
          opacity: same ? 1 : 0.12,
        },
        { transformOrigin: pivot, transform: 'none', opacity: 1 },
      ],
    ])
  }
  textMove(
    '.feature strong,.rec strong,.summary strong,.chain-content strong,h2,.node-copy,.excerpt p,.row > span',
    'h2',
  )
  textMove('.feature > span:first-child', '.hero-label')
  textMove(
    '.feature small,.rec small,.chain-content small,.digest-card small,.summary small,.tag',
    '.hero-tags, .chain-lead small',
  )
  if (icon && !sourceIcon)
    moves.push([
      icon,
      [
        { opacity: 0, scale: '.65' },
        { opacity: 1, scale: '1' },
      ],
    ])

  // At every point the title, illustration, lower edge and page aperture
  // interpolate from the same source, including off-centre cards and list rows.
  const full = 'inset(0px 0px 0px 0px round 0px)'
  const steps = Array.from({ length: 9 }, (_, i) => i / 8)
  // A drag can stop on any frame. Close the blank margins around the hero
  // faster than the hero travels, keeping the visible body on opaque paper.
  const main = track(
    sheet,
    interactive
      ? steps.map((t) => {
          const arc = t * (1 - t)
          const top = Math.max(0, end.top - page.top) * arc
          const bottom = Math.min(page.height * 0.7, page.bottom - end.bottom) * arc
          const rect = new DOMRect(
            start.x + (page.x - start.x) * t,
            start.y + (page.y - start.y) * t + top,
            start.width + (page.width - start.width) * t,
            start.height + (page.height - start.height) * t - top - bottom,
          )
          return { clipPath: bounds(rect, page, radius * (1 - t) + 54 * arc) }
        })
      : [{ clipPath: bounds(start, page, radius) }, { clipPath: full, offset: 0.93 }, { clipPath: full }],
  )
  // The parent remains visible outside the expanding page. Suppress only
  // the tapped item while its contents travel to avoid a second copy.
  const hidden = [{ opacity: 0 }, { opacity: 0 }]
  if (interactive) {
    track(origin, [{ opacity: 1 }, { opacity: 0, offset: 0.075 }, { opacity: 0 }])
    track(sheet, [{ opacity: 0 }, { opacity: 1, offset: 0.075 }, { opacity: 1 }])
    // Bring the header back into view early, without changing scrollTop.
    const offset = scroll.scrollTop
    if (offset > 0) {
      track(
        hero.parentElement!,
        steps.map((t) => ({ translate: '0 ' + offset * (t - t ** 4) + 'px' })),
      )
    }
    // Follow the hand even when the destination is a left-aligned list row.
    // Return to the exact measured card bounds at the end of the drag.
    const bias = Math.max(0, 0.18 - ((start.left - page.left) / page.width) * 0.3)
    track(
      sheet,
      steps.map((t) => ({
        transformOrigin: 'right center',
        scale: String(1 - bias * 4 * t * (1 - t)),
      })),
    )
  } else play(origin, hidden, duration * progress)
  track(sheet, [
    { backgroundColor: 'transparent' },
    { backgroundColor: paper, offset: interactive ? 0.22 : 0.62 },
    { backgroundColor: paper },
  ])
  // Soften the receding page only after the card has visibly lifted.
  // This also clears the narrow strips of the old toolbar at the edges.
  if (!interactive)
    track(sheet.parentElement!, [
      { backgroundColor: 'transparent' },
      { backgroundColor: 'transparent', offset: 0.39 },
      { backgroundColor: paper, offset: 0.88 },
      { backgroundColor: paper },
    ])
  track(surface, [
    {
      transform: place(start, end, scaleX, scaleY),
      backgroundColor: sourceColor,
      borderRadius: radius / scaleX + 'px / ' + radius / scaleY + 'px',
    },
    {
      transform: 'none',
      backgroundColor: getComputedStyle(surface).backgroundColor,
      borderRadius: getComputedStyle(surface).borderRadius,
    },
  ])
  for (const [el, frames] of moves) track(el, frames)
  track(sheet.querySelector('.sheet-top')!, [{ opacity: 0 }, { opacity: 0, offset: 0.83 }, { opacity: 1 }])
  const delta = start.bottom - end.bottom
  // The body follows the lower edge instead of entering as a second sheet.
  const body = hero.nextElementSibling
  if (body) {
    track(body, [
      {
        transformOrigin: '0 0',
        transform: 'translate(' + (start.left - end.left) + 'px,' + delta + 'px) scale(' + scaleX + ')',
      },
      { transformOrigin: '0 0', transform: 'none' },
    ])
    track(body, [
      { opacity: 0 },
      { opacity: 0, offset: interactive ? 0.21 : 0.58 },
      { opacity: 1, offset: interactive ? 0.62 : 0.95 },
      { opacity: 1 },
    ])
  }
  return main
}

export function returnPreview(sheet: HTMLElement, layer: Layer) {
  if (!canMove()) return
  const opening = openings.get(sheet)
  const initial = opening?.effect?.getComputedTiming().progress ?? 1
  finishMotion()
  const tracks: Animation[] = []
  pageTransition(sheet, layer, true, 1, tracks)
  return {
    progress: 1 - initial,
    seek: (value: number) => {
      for (const track of tracks) track.currentTime = (1 - value) * 1000
    },
    dispose: () => tracks.forEach((track) => track.cancel()),
  }
}

function enter(sheet: HTMLElement, layer: Layer, nested: boolean) {
  const origin = layer.origin
  if (sheet.parentElement!.classList.contains('detail-page')) {
    openings.set(sheet, pageTransition(sheet, layer, false))
    const icon = sheet.querySelector('.receipt .spot,.chain-lead .spot')
    const beat = origin ? openTime - 20 : 160
    if (icon) {
      const pose = icon.matches('.alarm, .art-bell')
        ? [0, -12, 10, -6, 4, 0]
        : icon.matches('.boat')
          ? [0, -7, 4, 0]
          : icon.matches('.camera, .art-memory')
            ? [0, 4, 0]
            : icon.matches('.cup')
              ? [0, -8, 2, 0]
              : [0, 3, 0]
      play(
        icon,
        pose.map((v, i) => ({ rotate: v + 'deg', scale: i === 1 ? '1.055' : '1' })),
        icon.matches('.boat') ? 500 : 310,
        beat,
        'ease-in-out',
      )
    }
    const chain = layer.page === 'chain'
    if (chain || layer.page === 'digest') {
      const items = sheet.querySelectorAll(chain ? '.node' : '.excerpt')
      Array.from(items)
        .slice(0, 5)
        .forEach((item, i) => {
          play(
            item,
            [
              { opacity: 0, transform: chain ? 'translateY(-8px)' : 'translateY(10px) rotate(-1deg)' },
              { opacity: 1, transform: 'none' },
            ],
            210,
            155 + i * 36,
          )
        })
    }
    return
  }
  const capture = layer.page === 'write' && origin?.matches('.add')
  const duration = capture ? 320 : nested ? 220 : 280
  const start = capture ? 'translateY(-20px) scale(.90)' : 'translateY(100%)'
  play(sheet.parentElement!, [{ opacity: 0 }, { opacity: 1 }], 100, 0, 'ease-out')
  for (const content of sheet.children) {
    play(content, [{ opacity: 0 }, { opacity: 1 }], 125, capture ? 193 : 85, 'ease-out')
  }
  play(
    sheet,
    [
      { transform: start, transformOrigin: '50% 100%' },
      { transform: 'none', transformOrigin: '50% 100%' },
    ],
    duration,
  )
  if (capture && origin) {
    const h = sheet.offsetHeight
    const w = sheet.offsetWidth
    play(
      sheet,
      [
        { clipPath: 'inset(' + (h - 58) + 'px ' + (w / 2 - 24) + 'px 10px round 32px)' },
        { clipPath: 'inset(0px 0px 0px round 24px 24px 0px 0px)' },
      ],
      240,
    )
    play(origin.querySelector('svg')!, [{ rotate: '0deg' }, { rotate: '45deg', scale: '.72' }], 160)
  }
}

// Read the outgoing geometry while the real sheet is still in place. The React
// layer is removed synchronously even if the animation is interrupted.
export function returnFromSheet(layer: Layer | undefined, vault: boolean) {
  finishMotion()
  if (!layer || vault || !canMove() || layer.page === 'ocr' || layer.page === 'vault') return
  const root = document.querySelector<HTMLElement>('.app')!
  const sheet = root.querySelector<HTMLElement>('[data-layer=active] > .shade > .sheet')
  if (!sheet) return
  if (sheet.querySelector('[data-private-draft], [data-private-target]')) return
  const base = decoration(root, sheet.getBoundingClientRect(), 'motion-paper')
  const close = layer.origin?.matches('.add') ? 'translateY(75%) scale(.68)' : 'translateY(100%)'
  removeAfter(base, play(base, [{ opacity: 0.86 }, { opacity: 0, transform: close }], 180, 0, 'ease-out'))
}

export function useNavigationMotion(
  tab: Tab,
  layers: Layer[],
  vault: boolean,
  leaving: Layer | undefined,
  setLeaving: React.Dispatch<React.SetStateAction<Layer | undefined>>,
) {
  const root = useRef<HTMLDivElement>(null)
  const prev = useRef({ tab, layers, vault })
  useLayoutEffect(() => {
    const stop = () => {
      if (!canMove()) finishMotion()
    }
    window.addEventListener('daysji-lock', finishMotion)
    document.addEventListener('visibilitychange', stop)
    reduce.addEventListener('change', stop)
    return () => {
      finishMotion()
      window.removeEventListener('daysji-lock', finishMotion)
      document.removeEventListener('visibilitychange', stop)
      reduce.removeEventListener('change', stop)
    }
  }, [])
  useLayoutEffect(() => {
    const old = prev.current
    prev.current = { tab, layers, vault }
    const app = root.current!
    if (old.vault !== vault || vault || !canMove()) {
      finishMotion()
      if (leaving) setLeaving(undefined)
      return
    }
    const current = app.querySelector<HTMLElement>(':scope > [data-layer=active]')
    const entering = layers.at(-1)
    if (bridge && !app.contains(bridge.child) && (!entering || old.layers.includes(entering))) bridge.dispose()
    if (leaving) {
      const dispose = () => setLeaving((old) => (old === leaving ? undefined : old))
      if (!isDetail(leaving)) {
        const exiting = app.querySelector<HTMLElement>(':scope > [data-layer=leaving]')
        if (current && exiting && bridgesSheets(layers.at(-1), leaving))
          bridgeSheets(current, exiting, true, dispose)
        else {
          finishMotion()
          dispose()
        }
        return
      }
      const sheet = app.querySelector<HTMLElement>('[data-layer=leaving] .sheet')
      const opening = sheet && openings.get(sheet)
      const progress =
        opening?.playState === 'running' && opening.effect?.getTiming().duration === openTime
          ? Math.min(1, Number(opening.currentTime) / openTime)
          : 1
      finishMotion()
      if (!sheet) return setLeaving(undefined)
      const close = pageTransition(sheet, leaving, true, progress)
      close.addEventListener('finish', dispose)
      close.addEventListener('cancel', dispose)
      return
    }
    const layer = layers.at(-1)
    if (layer && !old.layers.includes(layer)) {
      const parent = current?.previousElementSibling
      if (
        current &&
        parent instanceof HTMLElement &&
        parent.dataset.layer === 'parent' &&
        old.layers.at(-1) === layers.at(-2) &&
        bridgesSheets(layers.at(-2), layer)
      ) {
        bridgeSheets(parent, current, false)
        return
      }
      finishMotion()
      if (layer.page === 'vault') return
      const sheet = app.querySelector<HTMLElement>('[data-layer=active] > .shade > .sheet')
      if (sheet) enter(sheet, layer, layers.length>1 && !isDetail(layers[layers.length-2]))
    } else if (old.tab !== tab) {
      finishMotion()
      const main = app.querySelector<HTMLElement>('main:not([hidden])')!
      // Keep the outgoing page inert and out of layout while its ink fades.
      const outgoing = app.querySelector<HTMLElement>('main[data-tab="' + old.tab + '"]')
      if (outgoing) {
        outgoing.style.setProperty('--main-top', main.offsetTop + 'px')
        outgoing.classList.add('leaving-tab')
        const out = play(outgoing, [{ opacity: 1 }, { opacity: 0 }], 85, 0, 'ease-out')
        const cleanup = () => outgoing.classList.remove('leaving-tab')
        out.addEventListener('finish', cleanup)
        out.addEventListener('cancel', cleanup)
      }
      play(
        main,
        [
          { opacity: 0, scale: '.985' },
          { opacity: 1, scale: '1' },
        ],
        215,
        75,
      )
      play(app.querySelector('.top > :first-child')!, [{ opacity: 0 }, { opacity: 1 }], 145, 40)
      const icon = app.querySelector('.tabbar [aria-current] svg')!
      play(icon, [{ scale: '.84' }, { scale: '1.12' }, { scale: '1' }], 265, 0, 'ease-in-out')
    } else if (
      layer &&
      old.layers.length > layers.length &&
      !isDetail(old.layers.at(-1)!) &&
      layer.page !== 'ocr'
    ) {
      const previousSheet = app.querySelector<HTMLElement>('[data-layer=active] > .shade > .sheet')
      if (previousSheet && !previousSheet.closest('.detail-page'))
        play(previousSheet, [{ translate: '0 32px' }, { translate: '0 0' }], 210)
    } else if (!layer && old.layers.at(-1)?.page === 'complete' && app.querySelector('.success-mark')) {
      const card = app.querySelector('main:not([hidden]) .duo .focus-card:only-child')
      if (card) {
        play(
          card,
          [{ clipPath: 'inset(0 0 0 51% round 23px)' }, { clipPath: 'inset(0 0 0 0 round 23px)' }],
          320,
        )
        const x = (card.clientWidth + 12) / 2
        for (const item of card.querySelectorAll('.feature > strong, .feature > small, .mini')) {
          play(item, [{ translate: x + 'px 0' }, { translate: '0 0' }], 320)
        }
      }
    }
  }, [tab, layers, vault, leaving, setLeaving])
  return root
}

// Keep labels and controls in place. Only the content belonging to the new selection moves.
export function useChangeMotion<T extends HTMLElement>(value: string, selector: string, distance = 16) {
  const ref = useRef<T>(null)
  const previous = useRef(value)
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = value
    if (before === value || !canMove() || !ref.current?.offsetWidth) return
    const dx = value > before ? distance : -distance
    const items =
      selector === ':scope' ? [ref.current] : Array.from(ref.current.querySelectorAll(selector)).slice(0, 6)
    const animations = items.map((el, i) =>
      play(
        el,
        [
          { opacity: 0.12, transform: 'translateX(' + dx + 'px)' },
          { opacity: 1, transform: 'none' },
        ],
        220,
        Math.min(i, 3) * 15,
        settle,
      ),
    )
    return () => animations.forEach((a) => a.cancel())
  }, [value, selector, distance])
  return ref
}

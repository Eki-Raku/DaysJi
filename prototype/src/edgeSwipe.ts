import { reduce, returnPreview } from './motion'
import type { Layer } from './store'

const edge = 32
const slop = 7
const reverseDistance = 20

// Listen on the stationary page wrapper. Its sheet is clipped and moves away
// from the finger, and the parent page must stay inert until the final frame.
export function bindEdgeSwipe(sheet: HTMLElement, layer: Layer, vault: boolean, commit: () => void) {
  const page = sheet.parentElement!
  const events = new AbortController()
  const options = { signal: events.signal, capture: true }
  let down: PointerEvent | undefined
  let dragging = false
  let reversing = false
  let extreme = 0
  let width = 0
  let samples: PointerEvent[] = []
  let preview: ReturnType<typeof returnPreview>
  let progress = 0
  let frame = 0

  function reset() {
    cancelAnimationFrame(frame)
    if (down && page.hasPointerCapture(down.pointerId)) page.releasePointerCapture(down.pointerId)
    preview?.dispose()
    preview = undefined
    down = undefined
    samples = []
    dragging = false
    delete page.dataset.dragging
    delete page.dataset.preview
  }

  function start(e: PointerEvent) {
    if (down) return reset() // A second finger yields to pinch-zoom.
    if (dragging || !e.isPrimary || e.button !== 0 || !page.contains(e.target as Node)) return
    const bounds = page.getBoundingClientRect()
    if (e.clientX < bounds.left || e.clientX > bounds.left + edge) return
    down = e
    width = bounds.right - e.clientX
    samples = [e]
    reversing = false
    extreme = 0
  }

  function update(e: PointerEvent, origin: PointerEvent) {
    const dx = e.clientX - origin.clientX
    // Keep the last deliberate direction even when the user pauses before release.
    if (reversing ? dx >= extreme + reverseDistance : dx <= extreme - reverseDistance) {
      reversing = !reversing
      extreme = dx
    }
    extreme = reversing ? Math.min(extreme, dx) : Math.max(extreme, dx)
    samples.push(e)
    while (samples.length > 1 && e.timeStamp - samples[0].timeStamp > 100) samples.shift()
    const distance = Math.min(1, Math.max(0, dx / width))
    const initial = preview?.progress ?? 0
    progress = initial + (1 - initial) * distance
    preview?.seek(progress)
    return distance
  }

  function move(e: PointerEvent) {
    if (down?.pointerId !== e.pointerId) return
    if (!dragging) {
      const dx = e.clientX - down.clientX
      const dy = Math.abs(e.clientY - down.clientY)
      if (Math.max(Math.abs(dx), dy) < slop) return
      if (dx < slop || dx < dy * 1.3) return reset()
      page.setPointerCapture(e.pointerId)
      page.dataset.dragging = ''
      dragging = true
      if (!vault) preview = returnPreview(sheet, layer)
      if (preview) page.dataset.preview = ''
    }
    update(e, down)
  }

  function settle(back: boolean) {
    const end = back ? 1 : 0
    const done = back ? commit : reset
    if (!preview || progress === end) return done()
    const startTime = performance.now()
    const duration = 105 + 175 * Math.abs(end - progress)
    function tick(now: number) {
      const t = Math.min(1, Math.max(0, (now - startTime) / duration))
      preview?.seek(end + (progress - end) * (1 - t) ** 3)
      if (t < 1) frame = requestAnimationFrame(tick)
      else done()
    }
    frame = requestAnimationFrame(tick)
  }

  function end(e: PointerEvent) {
    if (down?.pointerId !== e.pointerId) return
    if (!dragging) return reset()
    const origin = down
    down = undefined
    if (e.type !== 'pointerup') return settle(false)
    // Use recent velocity only, so a short flick and a slow, held drag differ.
    const distance = update(e, origin)
    const first = samples[0]
    const velocity = (e.clientX - first.clientX) / Math.max(1, e.timeStamp - first.timeStamp)
    settle(!reversing && (distance >= 0.5 || (distance >= 0.15 && velocity >= 0.65)))
  }

  window.addEventListener('pointerdown', start, options)
  window.addEventListener('pointermove', move, options)
  window.addEventListener('pointerup', end, options)
  window.addEventListener('pointercancel', end, options)
  page.addEventListener(
    'lostpointercapture',
    (e) => {
      if (e.target === page) end(e)
    },
    options,
  )
  page.addEventListener(
    'selectstart',
    (e) => {
      if (down) e.preventDefault()
    },
    options,
  )
  window.addEventListener('blur', reset, { signal: events.signal })
  window.addEventListener('resize', reset, { signal: events.signal })
  document.addEventListener('visibilitychange', reset, options)
  reduce.addEventListener('change', reset, options)
  return () => {
    events.abort()
    reset()
  }
}

import { useEffect, useRef } from 'react'
import lightPencil from '../../mobile/icon.svg?raw'
import darkPencil from '../../mobile/icon-dark.svg?raw'
import lettering from '../../mobile/wordmark-zh.svg?raw'
import { useApp } from './store'

// Read the bundled artwork once. Only the pencil and the single green dot
// move. The strokes stay anchored, including when the user taps repeatedly.
const master = (source: string) => new DOMParser().parseFromString(source, 'image/svg+xml')
function pencilMaster(source: string) {
  const svg = master(source)
  return {
    viewBox: svg.documentElement.getAttribute('viewBox')!,
    background: svg.querySelector('rect')!.getAttribute('fill')!,
    transform: svg.querySelector('g')!.getAttribute('transform')!,
    faces: [...svg.querySelectorAll('path, polygon')].map((shape, i) => {
      const fill = shape.getAttribute('fill')!
      return shape.localName === 'polygon'
        ? <polygon key={i} points={shape.getAttribute('points')!} fill={fill} />
        : <path key={i} d={shape.getAttribute('d')!} fill={fill} />
    }),
  }
}
const light = pencilMaster(lightPencil)
const dark = pencilMaster(darkPencil.replace('#262320', '#322E2A'))
const wordmark = master(lettering)
const strokes = [...wordmark.querySelectorAll('path')].map((p, i) => <path key={i} d={p.getAttribute('d')!} />)
const circle = wordmark.querySelector('circle')!
const dotX = Number(circle.getAttribute('cx'))
const radius = Number(circle.getAttribute('r'))
const baseline = Number(circle.getAttribute('cy')) + radius
const timing = { duration: 900 }
const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
const ACCEL = 'cubic-bezier(0.55, 0, 1, 0.45)'
const DECEL = 'cubic-bezier(0.22, 0.61, 0.36, 1)'
const SETTLE = 'cubic-bezier(0.22, 1, 0.36, 1)'

// Origin is the dot's bottom edge (y=285). The speech radical's top bar sits at
// y=345 (60 SVG units lower), so ty=60 kisses the bar flush on every landing.
const DOT_REST = 'translate(0px, 0px) scale(1, 1)'
const PENCIL_REST = 'translate(0px, 0px) rotate(0deg)'

const DOT_FRAMES: Keyframe[] = [
  { offset: 0, transform: DOT_REST, easing: ACCEL },
  { offset: 0.072, transform: 'translate(0px, 60px) scale(1.24, 0.79)', easing: DECEL },
  { offset: 0.125, transform: 'translate(0px, -48px) scale(0.85, 1.18)', easing: DECEL },
  { offset: 0.255, transform: 'translate(0px, -335px) scale(1.03, 0.97)', easing: ACCEL },
  { offset: 0.405, transform: 'translate(0px, -28px) scale(0.87, 1.15)', easing: ACCEL },
  { offset: 0.46, transform: 'translate(0px, 60px) scale(1.28, 0.76)', easing: DECEL },
  { offset: 0.53, transform: 'translate(0px, -8px) scale(0.91, 1.1)', easing: DECEL },
  { offset: 0.605, transform: 'translate(0px, -78px) scale(1.02, 0.98)', easing: ACCEL },
  { offset: 0.705, transform: 'translate(0px, 56px) scale(1.15, 0.87)', easing: SETTLE },
  { offset: 0.815, transform: 'translate(0px, -20px) scale(0.98, 1.02)', easing: SETTLE },
  { offset: 0.915, transform: 'translate(0px, 4px) scale(1.01, 0.99)', easing: SETTLE },
  { offset: 1, transform: DOT_REST },
]

// Pencil echoes slightly behind the dot's launch and landing impulses.
const PENCIL_FRAMES: Keyframe[] = [
  { offset: 0, transform: PENCIL_REST, easing: ACCEL },
  { offset: 0.08, transform: 'translate(0px, 18px) rotate(-4.5deg)', easing: DECEL },
  { offset: 0.155, transform: 'translate(0px, -16px) rotate(6deg)', easing: DECEL },
  { offset: 0.285, transform: 'translate(0px, -30px) rotate(7.8deg)', easing: ACCEL },
  { offset: 0.425, transform: 'translate(0px, -9px) rotate(2deg)', easing: ACCEL },
  { offset: 0.485, transform: 'translate(0px, 14px) rotate(-4deg)', easing: DECEL },
  { offset: 0.625, transform: 'translate(0px, -12px) rotate(3deg)', easing: ACCEL },
  { offset: 0.735, transform: 'translate(0px, 6px) rotate(-1.8deg)', easing: SETTLE },
  { offset: 0.845, transform: 'translate(0px, -3px) rotate(0.9deg)', easing: SETTLE },
  { offset: 0.935, transform: 'translate(0px, 1px) rotate(-0.3deg)', easing: SETTLE },
  { offset: 1, transform: PENCIL_REST },
]

function play(part: SVGGElement, frames: Keyframe[]) {
  const running = part.getAnimations()
  if (running.length) {
    const start = getComputedStyle(part).transform
    running.forEach((animation) => animation.cancel())
    frames = [{ ...frames[0], transform: start }, ...frames.slice(1)]
  }
  part.animate(frames, timing)
}

export function Brand({ home = false }: { home?: boolean }) {
  const { journal } = useApp()
  const icon = journal.dark ? dark : light
  const Heading = home ? 'h1' : 'h2'
  const dot = useRef<SVGGElement>(null)
  const pencil = useRef<SVGGElement>(null)

  useEffect(() => {
    const parts = [dot.current, pencil.current]
    const stop = () => parts.forEach((part) => part?.getAnimations().forEach((a) => a.cancel()))
    reduce.addEventListener('change', stop)
    window.addEventListener('daysji-lock', stop)
    document.addEventListener('visibilitychange', stop)
    return () => {
      reduce.removeEventListener('change', stop)
      window.removeEventListener('daysji-lock', stop)
      document.removeEventListener('visibilitychange', stop)
      stop()
    }
  }, [])

  function replay() {
    if (reduce.matches || document.hidden || !dot.current || !pencil.current) return
    play(dot.current, DOT_FRAMES)
    play(pencil.current, PENCIL_FRAMES)
  }

  return (
    <Heading className="wordmark">
      <button type="button" className="brand-trigger" aria-label="大世记" onClick={replay}>
        <svg className="brand-icon" viewBox={icon.viewBox} aria-hidden>
          <rect width="512" height="512" fill={icon.background} />
          <g transform={icon.transform}>
            <g transform="translate(256 270)">
              <g ref={pencil} className="brand-pencil">
                <g transform="translate(-256 -270)">{icon.faces}</g>
              </g>
            </g>
          </g>
        </svg>
        <svg className="brand-name" viewBox={wordmark.documentElement.getAttribute('viewBox')!} aria-hidden>
          <g fill={journal.dark ? '#FAF7F2' : '#2A2521'}>{strokes}</g>
          <g transform={`translate(${dotX} ${baseline})`}>
            <g ref={dot} className="brand-dot">
              <circle cy={-radius} r={radius} fill={journal.dark ? '#72967A' : '#5A7D63'} />
            </g>
          </g>
        </svg>
      </button>
    </Heading>
  )
}

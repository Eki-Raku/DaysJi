import { useId, type ReactNode } from 'react'
import { Camera, ChevronRight, Image as ImageIcon, Lock, Plus } from 'lucide-react'
import './photo-start.css'

export interface PhotoStartProps {
  scanning: 'camera' | 'photos' | null | undefined
  busy: boolean
  canResume: boolean
  reading: boolean
  scan: (source: 'camera' | 'photos') => void
  resume: () => void
  manual: () => void
  notices: ReactNode
  enhanced: boolean
  enhance: ReactNode
}

function ScanPageArt() {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const beamGradId = `ps-beam-${uid}`
  const beamClipId = `ps-clip-${uid}`

  return (
    <span className="ps-art-wrap" aria-hidden="true">
      <svg
        className="ps-art-svg"
        viewBox="0 0 220 144"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <linearGradient id={beamGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--ps-beam-glow)" stopOpacity="0" />
            <stop offset="100%" stopColor="var(--ps-beam-glow)" stopOpacity="1" />
          </linearGradient>
          <clipPath id={beamClipId}>
            <rect x="26" y="14" width="168" height="116" rx="6" />
          </clipPath>
        </defs>

        {/* Soft desk contact shadow */}
        <ellipse cx="111" cy="127" rx="64" ry="7.5" fill="var(--ps-desk-shadow)" />

        {/* Optical viewfinder corners */}
        <g className="ps-art-frame">
          <path
            d="M24 30V18Q24 12 30 12H42M178 12H190Q196 12 196 18V30M196 114V126Q196 132 190 132H178M42 132H30Q24 132 24 126V114"
            stroke="var(--ps-frame)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M17 72H22M198 72H203"
            stroke="var(--ps-frame)"
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.55"
          />
        </g>

        {/* Stacked archival notebook pages */}
        <g className="ps-art-paper">
          <rect
            x="58"
            y="24"
            width="102"
            height="98"
            rx="8"
            fill="var(--ps-sheet-base)"
            opacity="0.2"
            transform="rotate(-5 110 74)"
          />
          <rect
            x="61"
            y="21"
            width="100"
            height="99"
            rx="7"
            fill="var(--ps-sheet-back)"
            transform="rotate(-2.4 110 74)"
          />

          <g transform="rotate(1.4 110 72)">
            {/* Front stationery page with curled bottom-right corner */}
            <path
              d="M69 18H155Q162 18 162 25V103L145 120H69Q62 120 62 113V25Q62 18 69 18Z"
              fill="var(--ps-sheet-front)"
            />
            {/* Quiet page header strip */}
            <path
              d="M69 18H155Q162 18 162 25V34H62V25Q62 18 69 18Z"
              fill="var(--ps-sheet-head)"
            />
            {/* Red archival bookmark ribbon */}
            <path d="M139 15H148V33L143.5 29L139 33Z" fill="var(--ps-ribbon)" />

            {/* Header date anchor */}
            <circle cx="75" cy="26" r="2.8" fill="var(--ps-ochre)" />
            <path
              d="M83 26H108"
              stroke="var(--ps-ink-strong)"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path
              d="M115 26H126"
              stroke="var(--ps-ink-soft)"
              strokeWidth="2.3"
              strokeLinecap="round"
            />

            {/* Margin & ruled lines */}
            <path d="M76 34V120" stroke="var(--ps-margin-rule)" strokeWidth="1.2" opacity="0.72" />
            <path
              d="M66 48H157M66 64H157M66 80H157M66 96H157M66 110H143"
              stroke="var(--ps-rule-line)"
              strokeWidth="1"
            />

            {/* Captured text region soft wash */}
            <rect
              className="ps-art-highlight"
              x="79"
              y="53"
              width="75"
              height="31"
              rx="4"
              fill="var(--ps-beam-glow)"
              opacity="0.52"
            />

            {/* Handwritten note strokes */}
            <circle cx="70" cy="43" r="2.1" fill="var(--ps-ochre)" />
            <path
              d="M82 43H133"
              stroke="var(--ps-ink-strong)"
              strokeWidth="2.9"
              strokeLinecap="round"
            />
            <path
              d="M82 59H146"
              stroke="var(--ps-ink-line)"
              strokeWidth="2.7"
              strokeLinecap="round"
            />

            <circle cx="70" cy="75" r="2.1" fill="var(--ps-beam-line)" />
            <path
              d="M82 75H127"
              stroke="var(--ps-ink-strong)"
              strokeWidth="2.9"
              strokeLinecap="round"
            />
            <path
              d="M82 91H141"
              stroke="var(--ps-ink-line)"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <path
              d="M82 105H118"
              stroke="var(--ps-ink-soft)"
              strokeWidth="2.4"
              strokeLinecap="round"
            />

            {/* Folded bottom-right corner */}
            <path d="M145 120L162 103Q162 120 154 120Z" fill="var(--ps-fold-under)" />
            <path d="M145 120V109Q145 103 151 103H162Z" fill="var(--ps-fold-top)" />
          </g>
        </g>

        {/* Scanning beam (sweeps once on enter and settles calmly) */}
        <g clipPath={`url(#${beamClipId})`}>
          <g className="ps-art-beam">
            <rect x="44" y="61" width="132" height="22" rx="3" fill={`url(#${beamGradId})`} />
            <path
              d="M38 83H182"
              stroke="var(--ps-beam-line)"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
            <circle cx="38" cy="83" r="2.2" fill="var(--ps-beam-line)" />
            <circle cx="182" cy="83" r="2.2" fill="var(--ps-beam-line)" />
          </g>
        </g>

        {/* Subtle one-shot recognition glints */}
        <path
          className="ps-art-glint ps-art-glint--a"
          d="M170 34L172.2 40.2L178.4 42.4L172.2 44.6L170 50.8L167.8 44.6L161.6 42.4L167.8 40.2Z"
          fill="var(--ps-sparkle)"
        />
        <path
          className="ps-art-glint ps-art-glint--b"
          d="M178 51L179.4 54.8L183.2 56.2L179.4 57.6L178 61.4L176.6 57.6L172.8 56.2L176.6 54.8Z"
          fill="var(--ps-sparkle)"
        />
      </svg>
    </span>
  )
}

export default function PhotoStart({
  scanning,
  busy,
  canResume,
  reading,
  scan,
  resume,
  manual,
  notices,
  enhance,
  enhanced,
}: PhotoStartProps) {
  const disabled = Boolean(scanning) || reading || busy
  const progress = enhanced ? '正在打开照片…' : '正在识别…'

  return (
    <section className="ocr-capture-stage photo-start" aria-label="获取纸质笔记">
      <div className="ps-notices">{notices}</div>

      <div className="ps-capture">
        <button
          type="button"
          className="ps-viewfinder"
          data-active={scanning === 'camera' ? '1' : undefined}
          aria-busy={scanning === 'camera' || undefined}
          disabled={disabled}
          onClick={() => scan('camera')}
        >
          <ScanPageArt />
          <span className="ps-camera-pill">
            <Camera size={18} aria-hidden="true" />
            <span>{scanning === 'camera' ? progress : '拍照识别'}</span>
          </span>
        </button>

        <button
          type="button"
          className="ps-photos-btn"
          data-active={scanning === 'photos' ? '1' : undefined}
          aria-busy={scanning === 'photos' || undefined}
          disabled={disabled}
          onClick={() => scan('photos')}
        >
          <ImageIcon size={18} aria-hidden="true" />
          <span>{scanning === 'photos' ? progress : '从相册选择'}</span>
        </button>
      </div>

      <div className="ps-enhance">{enhance}</div>

      <div className="ps-more">
        {canResume && (
          <button
            type="button"
            className="ps-resume-btn"
            data-active={reading ? '1' : undefined}
            aria-busy={reading || undefined}
            disabled={disabled}
            onClick={() => resume()}
          >
            <span className="ps-resume-badge" aria-hidden="true">
              <Lock size={15} aria-hidden="true" />
            </span>
            <span className="ps-resume-label">{reading ? '读取中…' : '继续上次校对'}</span>
            <ChevronRight size={17} className="ps-resume-chevron" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          className="ps-manual-btn"
          disabled={disabled}
          onClick={() => manual()}
        >
          <Plus size={15} aria-hidden="true" />
          <span>改用手动录入</span>
        </button>
      </div>
    </section>
  )
}

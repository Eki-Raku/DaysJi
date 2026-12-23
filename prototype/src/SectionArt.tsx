import { today } from './model'

type Subject = 'calendar' | 'bell' | 'film' | 'archive' | 'issue' | 'memory'
const inks = [
  ['#93719c', '#e09188', '#f5c5bb', '#674e64'],
  ['#36775e', '#7fb555', '#ffe8a4', '#19493e'],
  ['#22639d', '#65b6b7', '#bfe7ea', '#173763'],
  ['#ae4626', '#e98738', '#ffda85', '#763521'],
  ['#4969ad', '#8aaade', '#cbe0f8', '#233a67'],
]

function palette(name: Subject, seed: string) {
  if (name === 'issue') {
    const month = Number(seed.slice(5, 7))
    return seed.length === 4
      ? Number(seed) % inks.length
      : ([4, 4, 1, 0, 1, 2, 1, 2, 3, 0, 3, 4][month - 1] ?? 0)
  }
  return Array.from(seed).reduce((n, c) => n + c.charCodeAt(0), 0) % inks.length
}

// Each section has its own object. A period keeps its palette through the shared-element transition.
export function SectionArt({ name, seed = today }: { name: Subject; seed?: string }) {
  const tone = palette(name, seed)
  const [base, mid, light, ink] = inks[tone]
  const scene = name === 'issue' ? Number(seed.slice(-2)) % 3 : 0
  return (
    <span className={'spot section-art art-' + name} aria-hidden="true">
      <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
        {name === 'calendar' ? (
          <g transform="rotate(9 50 50)">
            <rect x="13" y="23" width="76" height="67" rx="10" fill="#163969" />
            <rect x="13" y="18" width="76" height="66" rx="9" fill="#d4cfb8" />
            <rect x="11" y="15" width="76" height="64" rx="9" fill="#fff6e1" />
            <path d="M11 24Q11 15 20 15H78Q87 15 87 24V35H11Z" fill="#255b9c" />
            {[28, 69].map((x) => (
              <g key={x}>
                <circle cx={x} cy="24" r="5" fill="#122f55" />
                <path d={'M' + x + ' 23V12'} stroke="#ffbe5b" strokeWidth="5" strokeLinecap="round" />
              </g>
            ))}
            <path d="M71 79L87 63Q87 79 78 79Z" fill="#e1d6b7" />
            <path d="M71 79V68Q71 63 76 63H87Z" fill="#ffbc62" />
            <text
              x="47"
              y="68"
              fill="#13345b"
              fontFamily="system-ui,sans-serif"
              fontWeight="800"
              fontSize="33"
              textAnchor="middle"
            >
              {Number(seed.slice(-2))}
            </text>
            <path d="M16 84H70" stroke="#fffcdb" strokeWidth="1.4" />
          </g>
        ) : name === 'bell' ? (
          <g transform="rotate(15 50 50)">
            <circle cx="49" cy="18" r="9" stroke="#664023" strokeWidth="6" />
            <path d="M22 46C22 9 76 9 76 46Q76 61 87 69L82 77H16L11 69Q22 61 22 46" fill="#ee8724" />
            <path d="M22 46C22 19 53 14 61 26Q60 52 69 66H15Q22 57 22 46" fill="#ffc640" />
            <path d="M32 47Q32 35 42 32" stroke="#fff0b3" strokeWidth="6" strokeLinecap="round" />
            <ellipse cx="49" cy="73" rx="38" ry="10" fill="#b34c19" />
            <ellipse cx="49" cy="75" rx="32" ry="6" fill="#633619" />
            <path d="M38 75H60A11 11 0 0 1 38 75" fill="#ffb638" />
            <path d="M13 67L85 67" stroke="#ffd560" strokeWidth="5" strokeLinecap="round" />
            <path d="M80 16L83 24L91 27L83 30L80 38L77 30L69 27L77 24Z" fill="#fff4bc" />
          </g>
        ) : name === 'archive' ? (
          <g transform="rotate(-8 50 50)">
            <path d="M9 26Q9 19 16 19H40L50 29H82Q89 29 89 36V83H9Z" fill={ink} />
            <g transform="rotate(16 48 50)">
              <rect x="25" y="12" width="53" height="61" rx="3" fill="#fff3da" />
              <path d="M34 24H66M34 32H53" stroke={mid} strokeWidth="4" />
              <path d="M60 12H70V34L65 29L60 34Z" fill="#dd4936" />
            </g>
            <path d="M12 46H95L89 81Q88 86 81 86H15Q9 86 9 80Z" fill={base} />
            <path d="M12 46H95L92 64L10 74Z" fill={mid} />
            <rect x="28" y="52" width="37" height="14" rx="3" fill="#fff7e3" />
            <path d="M35 59H58" stroke={ink} strokeWidth="3" />
          </g>
        ) : (
          <g transform={name === 'issue' ? 'rotate(6 50 50)' : 'rotate(-10 50 50)'}>
            {name === 'issue' ? (
              <>
                <rect x="13" y="6" width="74" height="88" rx="6" fill={ink} />
                <path d="M19 82H87V91H19A4.5 4.5 0 0 1 19 82Z" fill="#f2dec2" />
                <path d="M21 86H87" stroke="#c7ac90" />
                <path d="M58 83H68V98L63 94L58 98Z" fill="#df4b33" />
                <rect x="13" y="6" width="76" height="76" rx="5" fill={base} />
                <path d="M22 7V82" stroke={ink} strokeWidth="3" />
              </>
            ) : (
              <>
                <rect x="9" y="17" width="81" height="69" rx="4" fill={ink} transform="rotate(21 50 50)" />
                <rect
                  x="5"
                  y="15"
                  width="88"
                  height="71"
                  rx="4"
                  fill={name === 'film' ? '#243450' : '#fff6df'}
                />
                {name === 'film' &&
                  [12, 25, 38, 51, 64, 77].map((x) => (
                    <path key={x} d={'M' + x + ' 22h7m-7 56h7'} stroke="#ffefc8" strokeWidth="4" />
                  ))}
              </>
            )}
            <g
              transform={
                name === 'issue' ? 'translate(29 15) scale(.72 1.06)' : 'translate(10 28) scale(1 .76)'
              }
            >
              <rect width="78" height="58" fill={light} />
              <circle
                cx={tone % 2 === 0 ? 55 : 22}
                cy="16"
                r="10"
                fill={tone === 4 ? '#fffbee' : '#ff9045'}
              />
              {scene === 1 ? (
                <>
                  <path d="M0 35Q25 24 43 33Q69 22 78 27V58H0Z" fill={mid} />
                  <path d="M0 38Q18 32 39 44Q62 35 78 36V58H0Z" fill={base} />
                  <path d="M0 54Q26 45 78 51V58H0Z" fill={ink} />
                  <path d="M21 51V19M19 34L13 30M21 27L27 21" stroke={ink} strokeWidth="3" />
                  <path d="M7 30Q2 21 12 16Q22 1 31 14Q44 22 31 29Q22 36 7 30" fill={base} />
                  <circle cx="21" cy="17" r="6" fill={mid} />
                </>
              ) : scene === 2 ? (
                <>
                  <path d="M0 32L28 26L50 32L78 27V58H0Z" fill={mid} />
                  <path d="M0 40Q17 34 40 40T78 39V58H0Z" fill={base} />
                  <path d="M0 48Q18 54 38 49Q59 43 78 53V58H0Z" fill={ink} />
                  <path d="M37 9V33H18Z M41 14V33H56Z" fill="#fff9e9" />
                  <path d="M12 35H60L52 43H23Z" fill={ink} />
                  <path d="M10 47H32M48 50H63" stroke="#fff5dc" strokeWidth="2" />
                </>
              ) : (
                <>
                  <path d="M0 36L27 15L47 35L61 25L78 36V58H0Z" fill={mid} />
                  {tone === 4 && <path d="M16 24L27 15L39 27L27 23L24 26L22 23Z" fill="#fff" />}
                  <path d="M0 39Q26 33 45 43Q60 33 78 32V58H0Z" fill={base} />
                  <path d="M0 41Q27 42 44 51Q67 44 78 45V58H0Z" fill={ink} />
                  <path d="M17 58Q15 51 39 47T30 37Q61 44 45 49T42 58Z" fill="#fff1ca" />
                  <path d="M17 12L21 15L26 10M34 7L37 9L41 6" stroke={ink} strokeWidth="1.5" />
                </>
              )}
            </g>
          </g>
        )}
      </svg>
    </span>
  )
}

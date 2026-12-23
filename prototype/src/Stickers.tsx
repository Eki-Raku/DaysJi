// The original nine sprite positions remain stable for old entries.
const drawings = {
  cake: (
    <>
      <path d="M32 4Q22 16 32 16Q42 16 32 4" fill="#ff9e23" />
      <rect x="29" y="17" width="6" height="14" fill="#ce3552" />
      <rect x="6" y="26" width="52" height="28" rx="6" fill="#bc4d25" />
      <path d="M6 43H58V49H6Z" fill="#ffe4a4" />
      <path
        d="M6 37V28C6 19 58 19 58 28V39Q50 44 48 36Q42 30 39 38Q33 46 27 35Q22 31 18 39Q11 46 6 37"
        fill="#ffb1bc"
      />
      <circle cx="17" cy="23" r="5" fill="#db363b" />
      <circle cx="47" cy="23" r="5" fill="#db363b" />
      <path d="M2 54H62L56 59H8Z" fill="#337aba" />
    </>
  ),
  case: (
    <g transform="rotate(8 32 32)">
      <rect x="22" y="10" width="20" height="14" rx="4" fill="none" stroke="#643526" strokeWidth="5" />
      <rect x="4" y="19" width="56" height="38" rx="8" fill="#b33a14" />
      <rect x="4" y="17" width="56" height="35" rx="7" fill="#fa8c26" />
      <path d="M14 17H20V57H14ZM44 17H50V57H44Z" fill="#723226" />
      <rect x="39" y="26" width="17" height="12" rx="2" fill="#ffedbf" transform="rotate(-23 48 32)" />
      <path d="M27 35L32 27L37 35L32 43Z" fill="#006761" />
    </g>
  ),
  mountain: (
    <>
      <circle cx="19" cy="18" r="12" fill="#ffb32c" />
      <path d="M2 55L23 19L46 55Z" fill="#16836b" />
      <path d="M14 55L40 8L63 55Z" fill="#1b589d" />
      <path d="M40 8V55H63Z" fill="#163262" />
      <path d="M28 30L40 8L52 32L42 26L36 32L34 27Z" fill="#fffae1" />
      <path d="M4 55Q16 40 33 51Q48 43 62 55Z" fill="#81ac34" />
    </>
  ),
  flower: (
    <>
      <path d="M32 28V58" stroke="#2a7541" strokeWidth="5" />
      <path d="M32 56Q15 56 10 39Q28 39 32 56" fill="#228543" />
      <path d="M32 56Q48 56 54 39Q31 39 32 56" fill="#76b33c" />
      {[0, 72, 144, 216, 288].map((a) => (
        <ellipse
          key={a}
          cx="32"
          cy="14"
          rx="10"
          ry="13"
          fill={a % 144 ? '#d63341' : '#fa6547'}
          transform={'rotate(' + a + ' 32 23)'}
        />
      ))}
      <circle cx="32" cy="23" r="9" fill="#ffbc32" />
    </>
  ),
  music: (
    <g transform="rotate(-11 32 32)">
      <path d="M14 34V27C14 3 51 4 51 27V34" stroke="#223973" strokeWidth="9" fill="none" />
      <path d="M14 30V27C14 3 51 4 51 27V30" stroke="#4d81ef" strokeWidth="5" fill="none" />
      {[0, 1].map((i) => (
        <g key={i} transform={i ? 'translate(64 0) scale(-1 1)' : ''}>
          <rect x="3" y="28" width="19" height="24" rx="8" fill="#1356c2" />
          <rect x="13" y="26" width="11" height="29" rx="5" fill="#102855" />
          <path d="M6 34V40" stroke="#86ccff" strokeWidth="3" strokeLinecap="round" />
        </g>
      ))}
    </g>
  ),
  gift: (
    <>
      <path
        d="M32 22Q6 19 16 8Q22 2 32 22Q48 -1 51 12Q53 21 32 22Z"
        fill="none"
        stroke="#e34024"
        strokeWidth="6"
      />
      <rect x="9" y="23" width="46" height="34" rx="4" fill="#e58611" />
      <path d="M9 36H55V53H9Z" fill="#ffba1b" />
      <rect x="5" y="20" width="54" height="12" rx="3" fill="#ffcd38" />
      <path d="M26 20H38V57H26Z" fill="#d53528" />
      <path d="M26 20H34V33H26Z" fill="#fc623b" />
    </>
  ),
  car: (
    <>
      <path
        d="M11 32L19 15H45L54 32"
        fill="#c9e4ee"
        stroke="#007767"
        strokeWidth="6"
        strokeLinejoin="round"
      />
      <path d="M22 18H29L19 29H16ZM31 18H35L25 29H21Z" fill="white" />
      {[9, 45].map((x) => (
        <rect key={x} x={x} y="41" width="10" height="16" rx="3" fill="#172f42" />
      ))}
      <rect x="4" y="29" width="56" height="21" rx="8" fill="#008265" />
      <path d="M4 42H60V46Q60 51 54 51H10Q4 51 4 46Z" fill="#075248" />
      <circle cx="14" cy="37" r="5" fill="#ffe583" />
      <circle cx="50" cy="37" r="5" fill="#ffe583" />
      <rect x="25" y="43" width="14" height="5" rx="1" fill="#ffefca" />
    </>
  ),
  meal: (
    <>
      <path d="M31 33L57 4M25 30L46 4" stroke="#8b381e" strokeWidth="4" strokeLinecap="round" />
      <path d="M10 32Q13 15 34 21Q53 16 55 32" fill="#fff1cc" stroke="#e6d1a1" strokeWidth="2" />
      <path d="M6 31H58Q55 54 32 54Q8 54 6 31" fill="#2355a0" />
      <path d="M6 31H43Q42 48 30 53Q8 52 6 31" fill="#337ee6" />
      <path d="M22 52H42V57H22ZM7 34H57V38H7Z" fill="#15345a" />
      <circle cx="28" cy="26" r="6" fill="#fb5941" />
    </>
  ),
  heart: (
    <g transform="rotate(-9 32 32)">
      <path d="M32 57L10 36C-10 13 16 0 32 18C51 0 72 17 55 35Z" fill="#ce2345" />
      <path d="M32 57L10 36C-10 13 16 0 32 18Q49 3 56 16Q24 21 32 57" fill="#fa5052" />
      <path d="M12 25Q12 18 19 18" stroke="#ffcfaf" strokeWidth="4" strokeLinecap="round" />
      <path d="M45 20L47 26L54 28L47 30L45 37L43 30L37 28L43 26Z" fill="#fff2cc" />
    </g>
  ),
}

type StickerName = keyof typeof drawings
export function isSticker(name: string): name is StickerName {
  return Object.prototype.hasOwnProperty.call(drawings, name)
}
export function Sticker({ name }: { name: StickerName }) {
  return (
    <svg className="entry-sticker" viewBox="0 0 64 64" aria-hidden="true">
      {drawings[name]}
    </svg>
  )
}

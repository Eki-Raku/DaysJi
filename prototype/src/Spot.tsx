import type { Entry } from './types'
const motifs = ['journal', 'alarm', 'camera', 'shoe', 'cup', 'books', 'house', 'boat', 'plant'] as const
type Motif = (typeof motifs)[number]
export function kind(e: Entry): Motif {
  const t = e.tags.join('') + e.text
  if (/跑步|慢跑|运动|骑行/.test(t)) return 'shoe'
  if (/读书|书|阅读/.test(t)) return 'books'
  if (/厨房|净水器|房|住房/.test(t)) return 'house'
  if (/茶|咖啡|汤|做饭|陶艺/.test(t)) return 'cup'
  if (/船|儿|海|家庭|成长/.test(t)) return 'boat'
  if (/种植|树|花草/.test(t)) return 'plant'
  if (/旅|拍|摄影/.test(t)) return 'camera'
  return 'journal'
}
export default function Spot({ name }: { name: Motif }) {
  const i = motifs.indexOf(name)
  return (
    <span aria-hidden className={'spot ' + name}>
      <i style={{ backgroundPosition: (i % 3) * 50 + '% ' + Math.floor(i / 3) * 50 + '%' }} />
    </span>
  )
}

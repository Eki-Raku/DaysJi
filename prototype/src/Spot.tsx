import { Sticker, isSticker } from './Stickers'
import { motifs, motifLabels, autoKind, kind, isMotif, type Motif } from './composerLogic'

export { motifs, motifLabels, autoKind, kind, isMotif }
export type { Motif }

export default function Spot({ name, className }: { name: Motif; className?: string }) {
  const i = motifs.indexOf(name)
  const index = i >= 0 ? i : 0
  return (
    <span aria-hidden className={`spot ${name}${className ? ' ' + className : ''}`}>
      {isSticker(name) ? (
        <Sticker name={name} />
      ) : (
        <i style={{ backgroundPosition: (index % 3) * 50 + '% ' + Math.floor(index / 3) * 50 + '%' }} />
      )}
    </span>
  )
}

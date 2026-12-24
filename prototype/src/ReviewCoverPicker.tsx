import { Check, PencilLine, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { SectionArt } from './SectionArt'
import Spot, { motifLabels, motifs, type Motif } from './Spot'
import { canMove, reduce } from './motion'
import { isNative } from './native'
import { reviewCoverId } from './replica'
import { reviewCover, reviewCoverIcon, saveReviewCover } from './reviewRules'
import { useApp } from './store'
import type { ReviewCover } from './types'
import { focusableIn } from './ui'
import './review-cover.css'

type Target = Pick<ReviewCover, 'kind' | 'target'>

export function ReviewCoverArt({ kind, target, icon }: Target & { icon?: Motif }) {
  return icon ? <Spot name={icon} /> : <SectionArt name={kind === 'period' ? 'issue' : 'archive'} seed={target} />
}

export function EditableReviewCover({ kind, target }: Target) {
  const { journal, update, privateScope: vault, notify } = useApp()
  const cover = reviewCover(journal.data, kind, target, vault)
  const icon = reviewCoverIcon(cover)
  const [detail, setDetail] = useState<HTMLElement>()
  const trigger = useRef<HTMLButtonElement>(null)

  return (
    <>
      <button
        className="review-cover-trigger"
        type="button"
        ref={trigger}
        aria-label="更换封面图标"
        aria-description={icon ? motifLabels[icon] : '自动'}
        aria-haspopup="dialog"
        aria-expanded={!!detail}
        onClick={(event) => setDetail(event.currentTarget.closest<HTMLElement>('.detail-page') ?? undefined)}
      >
        <ReviewCoverArt kind={kind} target={target} icon={icon} />
        <PencilLine className="review-cover-pencil" size={19} aria-hidden="true" />
      </button>
      {detail && (
        <Picker
          kind={kind}
          target={target}
          icon={icon}
          detail={detail}
          trigger={trigger.current!}
          onClose={() => setDetail(undefined)}
          onSave={async (next, expected) => {
            const owner = journal.get().session?.userId
            const id = cover?.id ?? await reviewCoverId(kind, target)
            if (owner !== journal.get().session?.userId || (vault && isNative && !journal.isUnlocked())) return false
            const saved = await update((data) =>
              saveReviewCover(data, { id, kind, target, icon: next, ...(vault ? { private: true } : {}) }, expected),
            )
            if (saved) notify('已保存封面图标')
            return saved
          }}
          onError={() => notify('封面图标保存失败，请重试')}
        />
      )}
    </>
  )
}

function Picker({
  kind, target, icon, detail, trigger, onClose, onSave, onError,
}: Target & {
  icon?: Motif
  detail: HTMLElement
  trigger: HTMLButtonElement
  onClose: () => void
  onSave: (next: Motif | null, expected: Motif | null) => Promise<boolean>
  onError: () => void
}) {
  const [original] = useState(icon ?? null)
  const [chosen, choose] = useState(original)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const exit = useRef<Animation>(null)
  const form = useRef<HTMLFormElement>(null)
  const title = useId()
  const changed = chosen !== original

  useLayoutEffect(() => {
    detail.inert = true
    form.current?.querySelector<HTMLInputElement>('input:checked')?.focus()
    return () => {
      exit.current?.cancel()
      detail.inert = false
      if (trigger.isConnected && !trigger.closest('[inert], [hidden]')) trigger.focus({ preventScroll: true })
    }
  }, [detail, trigger])

  function dismiss() {
    if (exit.current) return
    const dialog = form.current
    if (!dialog || !canMove()) {
      onClose()
      return
    }
    const from = getComputedStyle(dialog)
    exit.current = dialog.animate(
      [{ translate: from.translate, opacity: from.opacity }, { translate: '0 24px', opacity: 0 }],
      { duration: 180, easing: 'cubic-bezier(0.3, 0, 1, 1)', fill: 'forwards' },
    )
    exit.current.onfinish = onClose
  }

  function close() {
    if (!saving.current) dismiss()
  }

  useLayoutEffect(() => {
    const back = (event: Event) => {
      event.preventDefault()
      close()
    }
    const motion = () => {
      if (reduce.matches) exit.current?.finish()
    }
    window.addEventListener('daysji-back', back)
    reduce.addEventListener('change', motion)
    return () => {
      window.removeEventListener('daysji-back', back)
      reduce.removeEventListener('change', motion)
    }
  })

  async function submit() {
    if (saving.current || exit.current || !changed) return
    saving.current = true
    setBusy(true)
    try {
      if (await onSave(chosen, original)) dismiss()
    } catch {
      onError()
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const option = (value: Motif | null) => (
    <label key={value ?? 'auto'} className={value ? 'motif-tile' : 'motif-auto'}>
      <input
        type="radio"
        name={title}
        checked={value === chosen}
        onChange={() => {
          if (!saving.current && !exit.current) choose(value)
        }}
      />
      <ReviewCoverArt kind={kind} target={target} icon={value ?? undefined} />
      {value ? (
        <span className="motif-tile-label">{motifLabels[value]}</span>
      ) : (
        <span className="motif-auto-copy"><strong>自动</strong></span>
      )}
      {value === chosen && <span className="motif-check" aria-hidden="true"><Check size={14} /></span>}
    </label>
  )

  return createPortal(
    <div className="composer-overlay review-cover-overlay" onClick={(event) => {
      if (event.target === event.currentTarget) close()
    }}>
      <form
        className="composer-dialog"
        ref={form}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
          if (event.key === 'Tab' && form.current) {
            event.stopPropagation()
            const items = focusableIn(form.current)
            const edge = event.shiftKey ? items[0] : items.at(-1)
            if (event.target === edge) {
              event.preventDefault()
              const opposite = event.shiftKey ? items.at(-1) : items[0]
              opposite?.focus()
            }
          }
        }}
      >
        <div className="composer-dialog-head">
          <h3 id={title}>选择封面图标</h3>
          <button className="icon" type="button" aria-label="关闭图标选择" aria-disabled={busy} onClick={close}>
            <X size={20} />
          </button>
        </div>
        <div className="composer-dialog-body motif-picker-stack" role="radiogroup" aria-label="封面图标" aria-busy={busy}>
          {option(null)}
          <div className="motif-grid">{motifs.map(option)}</div>
        </div>
        <div className="review-cover-actions actions">
          <button className="soft" type="button" aria-disabled={busy} onClick={close}>取消</button>
          <button className="primary" type="submit" aria-disabled={busy || !changed}>
            {busy ? '保存中…' : '保存图标'}
          </button>
        </div>
      </form>
    </div>,
    detail.parentElement!,
  )
}

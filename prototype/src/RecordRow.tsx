import type { ComponentPropsWithoutRef } from 'react'
import { PrivateMark } from './ui'
import Spot, { kind } from './Spot'
import type { Entry } from './types'

type Props = Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'className'> & {
  entry: Entry
  stamp?: string
}

export const displayTags = (entry: Entry) =>
  entry.tags.length || entry.object.trim() ? entry.tags : ['未分类']

// Photo review and Today deliberately share the same record, illustration and typography.
export function RecordRow({ entry, stamp = entry.date, ...props }: Props) {
  return (
    <button type="button" className="rec" data-private-item={entry.private || undefined} {...props}>
      <Spot name={kind(entry)} />
      <span className="rec-text">
        <strong>{entry.title || entry.text.replace(/。$/, '') || entry.text || '补写正文'}</strong>
        <small>{displayTags(entry).join(' · ') || entry.object}</small>
      </span>
      <span className="stamp">{entry.private && <PrivateMark />}{stamp}</span>
    </button>
  )
}

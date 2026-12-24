import type { Data, Entry } from './types'
import { canonical, isReviewCoverRow, keyOf, readReviewCovers, reviewCoverRows, type Row } from './replica'

export type Decision = 'local' | 'remote' | 'both' | 'merge'
export type Review = { key: string; local?: Row; remote?: Row; similar?: boolean }
export type Decisions = Record<string, Decision>

function words(entry: Entry) {
  return (entry.text || '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '')
}

export function importReview(local: Row[], remote: Row[]): Review[] {
  const byKey = new Map(remote.map((row) => [keyOf(row), row]))
  const byDate = new Map<string, Row[]>()
  for (const row of remote) {
    if (row.kind !== 'entry' || row.deleted || !row.value) continue
    const date = (row.value as Entry).date
    byDate.set(date, [...(byDate.get(date) || []), row])
  }
  return local.flatMap((row): Review[] => {
    const key = keyOf(row)
    const same = byKey.get(key)
    if (same) return canonical(row.value) === canonical(same.value) ? [] : [{ key, local: row, remote: same }]
    if (row.kind !== 'entry' || !row.value) return []
    const entry = row.value as Entry
    const a = words(entry)
    const similar = (byDate.get(entry.date) || []).find((rival) => {
      const b = words(rival.value as Entry)
      return a && b && (a === b || (Math.min(a.length, b.length) >= 6 &&
        Math.min(a.length, b.length) / Math.max(a.length, b.length) >= 0.75 &&
        (a.includes(b) || b.includes(a))))
    })
    return similar ? [{ key, local: row, remote: similar, similar: true }] : []
  })
}

function mergeEntries(remote: Entry, local: Entry): Entry {
  return {
    ...remote,
    ...local,
    id: remote.id,
    source: local.source || remote.source,
    text: local.text === remote.text ? local.text : [remote.text, local.text].join('\n\n'),
    tags: [...new Set([...remote.tags, ...local.tags])],
    important: remote.important || local.important,
    periods: { ...remote.periods, ...local.periods },
  }
}

// Rewrite links originating in the imported source when its entry takes a new ID.
export function mergeImport(local: Row[], remote: Row[], reviews: Review[], decisions: Decisions) {
  if (reviews.some(({ key }) => !decisions[key])) throw Error('请逐项确认不同版本')
  const right = new Map(remote.map((row) => [keyOf(row), row]))
  const review = new Map(reviews.map((item) => [item.key, item]))
  const remapped = new Map<string, string>()
  for (const row of local) {
    const match = review.get(keyOf(row))
    if (!match?.remote) continue
    const choice = decisions[match.key]
    if (row.kind === 'entry') {
      if (choice === 'remote' || choice === 'merge') remapped.set(row.id, match.remote.id)
      if ((choice === 'both' && !match.similar) || match.remote.deleted)
        remapped.set(row.id, crypto.randomUUID())
    }
  }
  for (const row of local) {
    const key = keyOf(row)
    const match = review.get(key)
    const choice = decisions[key]
    if (choice === 'remote' || (right.has(key) && !match)) continue
    const other = match?.remote
    // A period or chain has a single cover slot. Never discard either side silently.
    if (isReviewCoverRow(row) && (choice === 'both' || choice === 'merge'))
      throw Error('请为同一封面选择本机或云端版本')
    let id = row.kind === 'entry' ? remapped.get(row.id) || row.id : row.id
    if (row.kind !== 'entry' && !isReviewCoverRow(row) && ((choice === 'both' && !match?.similar) || other?.deleted))
      id = crypto.randomUUID()
    const value = { ...row.value } as { id: string; source?: string; completed?: string[]; ids?: string[] }
    const link = (ref: string) => remapped.get(ref) || ref
    value.id = id
    if (value.source) value.source = link(value.source)
    if (value.completed) value.completed = [...new Set(value.completed.map(link))]
    if (value.ids) value.ids = [...new Set(value.ids.map(link))]
    const merged = choice === 'merge' && other?.value && row.kind === 'entry'
      ? mergeEntries(other.value as Entry, value as Entry)
      : value
    right.set(keyOf({ kind: row.kind, id }), { ...row, id, value: merged })
  }
  return [...right.values()]
}

export function bookRows(data: Data): Row[] {
  const rows = (['entries', 'plans', 'chains'] as const).flatMap<Row>((part) =>
    data[part].map((value) => ({
      kind: part === 'entries' ? 'entry' : part === 'plans' ? 'plan' : 'chain',
      id: value.id, value, version: 0, deleted: false,
    })),
  )
  return [...rows, ...reviewCoverRows(data.reviewCovers)]
}

export function rowsBook(rows: Row[]): Data {
  const live = rows.filter((r) => !r.deleted && r.value)
  return {
    entries: live.filter((r) => r.kind === 'entry').map((r) => r.value as Data['entries'][number]),
    plans: live.filter((r) => r.kind === 'plan').map((r) => r.value as Data['plans'][number]),
    chains: live.filter((r) => r.kind === 'chain' && !isReviewCoverRow(r)).map((r) => r.value as Data['chains'][number]),
    ...readReviewCovers(live),
  }
}

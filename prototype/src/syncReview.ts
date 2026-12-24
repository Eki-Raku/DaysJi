import { today } from './model.ts'
import { isFutureEntryDate, isUnoccurredText } from './composerLogic.ts'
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

export function mergeEntries(remote: Entry, local: Entry): Entry {
  const separator = '\n\n'
  const containsOriginal = (text: string, original: string) =>
    (separator + text + separator).includes(separator + original + separator)
  const text = containsOriginal(remote.text, local.text) ? remote.text
    : containsOriginal(local.text, remote.text) ? local.text
    : [remote.text, local.text].join(separator)
  const periods = { ...remote.periods }
  for (const [period, fields] of Object.entries(local.periods || {}))
    periods[period] = {
      ...periods[period], ...fields,
      selected: fields.selected ?? periods[period]?.selected,
      title: fields.title?.trim() || periods[period]?.title,
    }
  return {
    ...remote,
    ...local,
    id: remote.id,
    title: local.title?.trim() || remote.title,
    time: local.time || remote.time,
    object: local.object.trim() || remote.object,
    action: local.action.trim() || remote.action,
    icon: local.icon ?? remote.icon,
    pending: isFutureEntryDate(local.date, today) || isUnoccurredText(text),
    source: local.source && local.source !== remote.id ? local.source : remote.source,
    text,
    tags: [...new Set([...remote.tags, ...local.tags])],
    important: remote.important || local.important,
    periods,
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
  // Resolve direct choices before accumulating contributions to the same target.
  const merging = (row: Row) => decisions[keyOf(row)] === 'merge'
  const ordered = [...local.filter((row) => !merging(row)), ...local.filter(merging).sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0)]
  for (const row of ordered) {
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
    const target = keyOf({ kind: row.kind, id })
    const current = right.get(target)
    const merged = choice === 'merge' && current?.value && row.kind === 'entry'
      ? mergeEntries(current.value as Entry, value as Entry)
      : value
    right.set(target, { ...row, id, value: merged })
  }
  return [...right.values()]
}

// Use the same order as the write path, including several near-duplicates
// merging into a single record. Only the last selection shows the final text.
export function mergedPreviews(reviews: Review[], choices: Decisions) {
  const picked = reviews.filter(({ key, local }) => local?.kind === 'entry' &&
    (choices[key] === 'merge' || choices[key] === 'local'))
  const last = new Map<string, string>()
  for (const { key, remote } of picked)
    if (choices[key] === 'merge' && remote) last.set(remote.id, key)
  const previews = new Map<string, string>()
  if (!last.size) return previews
  const rows = mergeImport(picked.map((r) => r.local!), picked.flatMap((r) => r.remote ? [r.remote] : []), picked, choices)
  for (const row of rows) {
    const key = last.get(row.id)
    if (key && row.value) previews.set(key, (row.value as Entry).text)
  }
  return previews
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

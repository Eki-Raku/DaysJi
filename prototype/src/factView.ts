import { evidenceFor } from './insights'
import type { Journal } from './journal'

// Keep the original record as the only writable object. A provider's uncertainty
// may suppress automatic conclusions, but it must never become a saved field.
export function factView<T extends Journal>(journal: T): T {
  if (!journal.meta?.results?.length && !journal.providers?.results?.length) return journal
  const blocked = new Set<string>()
  for (const [id, result] of evidenceFor(journal)) {
    if (result.state === 'pending' || result.state === 'negative') blocked.add(id)
  }
  if (!blocked.size) return journal
  const entries = journal.data.entries.map((e) =>
    !e.private && !e.ignored && blocked.has(e.id)
      ? Object.defineProperty({ ...e }, 'factBlocked', { value: true })
      : e,
  )
  return { ...journal, data: { ...journal.data, entries } }
}

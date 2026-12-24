import { isFactEntry } from './planRules.ts'
import type { Chain, Data, Entry } from './types'
import type { Digest } from './replica'
import type { Journal } from './journal'

function backedBy(item: Digest, entry: Entry) {
  const evidence = item.evidence
  return (
    item.status === 'ready' && !!evidence?.trim() && !evidence.includes('█') && entry.text.includes(evidence) &&
    [
      item.summary, item.object, item.action, item.eventTime?.text,
      ...(item.tags || []), ...(item.people || []), ...(item.places || []), ...(item.objects || []),
    ].every((word) => !word || evidence.includes(word))
  )
}

export function suggestionsFor(s: Journal, id: string) {
  const entry = s.data.entries.find((e) => e.id === id && !e.private && !e.ignored)
  if (!entry) return []
  return ([
    ['account', s.meta?.results],
    ['personal', s.providers?.results],
  ] as const).flatMap(([source, items]) => {
    const item = items?.find((result) => result.id === id)
    return item && (item.status !== 'ready' || backedBy(item, entry)) ? [{ source, item }] : []
  })
}

export function evidenceFor(s: Journal) {
  const results = new Map<string, Digest>()
  const entries = new Map(s.data.entries.filter((e) => !e.private && !e.ignored).map((e) => [e.id, e]))
  for (const item of [...(s.meta?.results || []), ...(s.providers?.results || [])]) {
    const source = entries.get(item.id)
    if (!source || !backedBy(item, source)) continue
    const previous = results.get(item.id)?.state
    if (previous === 'negative' || (previous === 'pending' && item.state !== 'negative')) continue
    results.set(item.id, item)
  }
  return results
}

// Generated links have no separate stored copy. A manual change materializes
// only the affected chain so clearing suggestions cannot undo a user's edit.
export function derivedChains(s: Journal, evidence = evidenceFor(s)): Chain[] {
  const grouped = new Map<string, Entry[]>()
  for (const e of s.data.entries) {
    const info = evidence.get(e.id)
    if (!info || info.state !== 'fact' || e.hidden || !isFactEntry(e) || e.date.length !== 10) continue
    const key = e.object.trim() || info.object || info.objects?.[0] || info.people?.[0] || ''
    if (key.length < 2 || key.length > 80 || !info.evidence!.includes(key)) continue
    const items = grouped.get(key) || []
    items.push(e)
    grouped.set(key, items)
  }
  const result: Chain[] = []
  for (const [key, items] of grouped) {
    if (items.length < 2) continue
    const id = 'ai:' + key
    const ids = items
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
      .map((e) => e.id)
    if (
      s.data.chains.some(
        (c) => !c.private && (c.id === id || c.name === key || ids.every((item) => c.ids.includes(item))),
      )
    )
      continue
    result.push({ id, ids, name: key })
  }
  return result
}
export function revise(s: Journal, fn: (d: Data) => Data): Data {
  const transient = derivedChains(s)
  if (!transient.length) return fn(s.data)
  const changed = fn({ ...s.data, chains: [...s.data.chains, ...transient] })
  const stored = changed.chains.filter(
    (c) =>
      !transient.some(
        (t) =>
          c.id === t.id &&
          c.name === t.name &&
          !c.hidden &&
          !c.manual &&
          !c.frozen &&
          c.ids.length === t.ids.length &&
          c.ids.every((id, i) => id === t.ids[i]),
      ),
  )
  for (const t of transient)
    if (!changed.chains.some((c) => c.id === t.id)) stored.push({ ...t, ids: [], hidden: true, frozen: true })
  return { ...changed, chains: stored }
}

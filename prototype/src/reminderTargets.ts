import { candidateSchedule, planReminderEligible, planTime, reviewEntries, reviewSelection, reviewTime } from './offlineRules'
import { isIsoDay } from './planRules'
import { fingerprint } from './replica'
import type { Journal } from './journal'
import type { Entry, Plan } from './types'

const receiver = (s: Journal) =>
  !s.session || !s.pref.deviceIds || s.pref.deviceIds.includes(s.session.deviceId)

function identifier(s: Journal, at: number, contents: unknown) {
  return fingerprint([
    'daysji-reminder-v2',
    s.session?.userId ?? null,
    s.session?.deviceId ?? null,
    s.pref.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    at,
    contents,
  ])
}

function eligiblePlans(s: Journal) {
  const conflicts = s.meta?.conflicts || []
  const blocked = new Set(conflicts.filter((r) => r.kind === 'plan').map((r) => r.id))
  const blockedEntries = new Set(conflicts.filter((r) => r.kind === 'entry').map((r) => r.id))
  const privateEntries = new Set(s.data.entries.filter((entry) => entry.private).map((entry) => entry.id))
  return s.data.plans.filter(
    (p) =>
      planReminderEligible(p, privateEntries) &&
      !blocked.has(p.id) &&
      !(p.source && blockedEntries.has(p.source)) &&
      !p.completed?.some((id) => blockedEntries.has(id)),
  )
}

function entryVersion(s: Journal, entry: Entry) {
  // The ordinary scheduling snapshot strips partition-specific references and draft fields.
  const { source, draftRemind, draftChain, ...content } = entry
  return [s.meta?.versions?.['entry/' + entry.id]?.version ?? null, content]
}

async function planIdentifier(s: Journal, p: Plan, at: number, entries: Map<string, Entry>) {
  const source = p.source ? entries.get(p.source) : undefined
  const completed = p.completed?.flatMap((id) => {
    const entry = entries.get(id)
    return entry ? [entry] : []
  })
  return 'p' + await identifier(s, at, [
    'plan',
    s.meta?.versions?.['plan/' + p.id]?.version ?? null,
    { ...p, source: source?.id, completed: completed?.map((entry) => entry.id) },
    source ? entryVersion(s, source) : null,
    completed?.map((entry) => entryVersion(s, entry)) ?? null,
  ])
}

async function reviewIdentifier(s: Journal, day: string, at: number, selection: ReturnType<typeof reviewSelection>) {
  const { memories, periods } = selection
  const hash = await identifier(s, at, [
    'review',
    day,
    memories.map((entry) => entryVersion(s, entry)),
    periods.map(({ period, rows }) => [period, rows.map(({ entry, reason }) => [entryVersion(s, entry), reason])]),
  ])
  return 'r' + day.replaceAll('-', '') + hash
}

const ordinaryEntries = (s: Journal) =>
  new Map(s.data.entries.filter((entry) => !entry.private).map((entry) => [entry.id, entry]))

export async function notificationSchedule(s: Journal, now: Date) {
  if (!receiver(s)) return { items: [], waiting: [] }
  const plans = eligiblePlans(s)
  const byRoute = new Map(plans.map((p) => ['plan/' + p.id, p]))
  const entries = ordinaryEntries(s)
  const { items, waiting } = candidateSchedule({ ...s.data, plans }, s.pref, now)
  const forReview = [...items, ...waiting].some(({ route }) => route.startsWith('review/'))
    ? reviewEntries(s.data.entries, s.pref, now)
    : []
  const opaque = async ({ route, at }: { route: string; at: number }) => {
    const plan = byRoute.get(route)
    if (plan) return { id: await planIdentifier(s, plan, at, entries), at }
    const day = route.slice('review/'.length)
    return { id: await reviewIdentifier(s, day, at, reviewSelection(forReview, s.pref, day)), at }
  }
  const [selected, standby] = await Promise.all([Promise.all(items.map(opaque)), Promise.all(waiting.map(opaque))])
  return { items: selected, waiting: standby }
}

export async function upcoming(s: Journal, now: Date) {
  return (await notificationSchedule(s, now)).items
}
export function review(s: Journal, date: string) {
  const { periods, memories } = reviewSelection(s.data.entries, s.pref, date)
  return { periods: periods.map(({ period }) => period), memories }
}

export async function destination(s: Journal, id: string) {
  if (!receiver(s)) return
  if (/^p[a-f0-9]{64}$/.test(id) && s.pref.due) {
    const entries = ordinaryEntries(s)
    for (const p of eligiblePlans(s)) {
      const at = planTime(p, s.pref.delivery, s.pref.timeZone)
      if (Number.isFinite(at) && (await planIdentifier(s, p, at, entries)) === id) {
        return { page: 'plan' as const, id: p.id }
      }
    }
  } else if (/^r\d{8}[a-f0-9]{64}$/.test(id)) {
    const day = id.slice(1, 5) + '-' + id.slice(5, 7) + '-' + id.slice(7, 9)
    if (!isIsoDay(day)) return
    const selection = reviewSelection(s.data.entries, s.pref, day)
    const { periods, memories } = selection
    const at = reviewTime(day, s.pref)
    if (!(periods.length || memories.length) || !Number.isFinite(at)) return
    if ((await reviewIdentifier(s, day, at, selection)) !== id) return
    if (periods.length === 1 && !memories.length) return { page: 'digest' as const, date: periods[0].period }
    return { page: 'notifications' as const, date: day }
  }
}

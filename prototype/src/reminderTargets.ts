import { candidateSchedule, planReminderClock, planReminderEligible, planTime, reviewEntries, reviewSelection, reviewTime } from './offlineRules'
import { isIsoDay } from './planRules'
import { fingerprint, type Profile } from './replica'
import type { Journal } from './journal'
import type { NativeReminder } from './native'
import type { Entry, Plan } from './types'

export const receivesNotifications = (s: Journal) =>
  !s.session || !s.pref.deviceIds || s.pref.deviceIds.includes(s.session.deviceId)

export function activeReminderDevices(items: Profile['devices'] | undefined, currentId: string) {
  // A valid /me response always includes the session that requested it.
  if (!Array.isArray(items) || !items.every((item) => typeof item?.id === 'string') ||
      !items.some(({ id }) => id === currentId)) return
  return new Set(items.map(({ id }) => id))
}

function localSchedule(s: Journal) {
  return !s.session && !s.pref.timeZone
}

// Encode the calendar fields as UTC milliseconds so both hosts can interpret them in the device zone.
function localAt(day: string, clock: string) {
  return Date.parse(day + 'T' + clock + ':00Z')
}

function identifier(s: Journal, at: number, contents: unknown, wall?: number) {
  return fingerprint([
    'daysji-reminder-v2',
    s.session?.userId ?? null,
    s.session?.deviceId ?? null,
    localSchedule(s) ? null : s.pref.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    wall === undefined ? at : ['local', wall],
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

async function planReminder(s: Journal, p: Plan, at: number, entries: Map<string, Entry>): Promise<NativeReminder> {
  const clock = localSchedule(s) && !p.snooze ? planReminderClock(p, s.pref.delivery) : undefined
  const wall = clock ? localAt(clock.day, clock.time) : undefined
  const source = p.source ? entries.get(p.source) : undefined
  const completed = p.completed?.flatMap((id) => {
    const entry = entries.get(id)
    return entry ? [entry] : []
  })
  const hash = await identifier(s, at, [
    'plan',
    s.meta?.versions?.['plan/' + p.id]?.version ?? null,
    { ...p, source: source?.id, completed: completed?.map((entry) => entry.id) },
    source ? entryVersion(s, source) : null,
    completed?.map((entry) => entryVersion(s, entry)) ?? null,
  ], wall)
  return { id: 'p' + hash, at, ...(wall === undefined ? {} : { localAt: wall }) }
}

async function reviewReminder(
  s: Journal,
  day: string,
  at: number,
  selection: ReturnType<typeof reviewSelection>,
): Promise<NativeReminder> {
  const { memories, periods } = selection
  const wall = localSchedule(s) ? localAt(day, s.pref.delivery) : undefined
  const hash = await identifier(s, at, [
    'review',
    day,
    memories.map((entry) => entryVersion(s, entry)),
    periods.map(({ period, rows }) => [period, rows.map(({ entry, reason }) => [entryVersion(s, entry), reason])]),
  ], wall)
  return { id: 'r' + day.replaceAll('-', '') + hash, at, ...(wall === undefined ? {} : { localAt: wall }) }
}

const ordinaryEntries = (s: Journal) =>
  new Map(s.data.entries.filter((entry) => !entry.private).map((entry) => [entry.id, entry]))

export async function notificationSchedule(s: Journal, now: Date) {
  if (!receivesNotifications(s)) return { items: [], waiting: [] }
  const plans = eligiblePlans(s)
  const byRoute = new Map(plans.map((p) => ['plan/' + p.id, p]))
  const entries = ordinaryEntries(s)
  const { items, waiting, delivered } = candidateSchedule({ ...s.data, plans }, s.pref, now)
  const forReview = [...items, ...waiting, ...delivered].some(({ route }) => route.startsWith('review/'))
    ? reviewEntries(s.data.entries, s.pref, now)
    : []
  const opaque = ({ route, at }: { route: string; at: number }) => {
    const plan = byRoute.get(route)
    if (plan) return planReminder(s, plan, at, entries)
    const day = route.slice('review/'.length)
    return reviewReminder(s, day, at, reviewSelection(forReview, s.pref, day))
  }
  const [selected, standby] = await Promise.all([Promise.all(items.map(opaque)), Promise.all(waiting.map(opaque))])
  const keepDelivered = await Promise.all(delivered.map(async (row) => (await opaque(row)).id))
  return { items: selected, waiting: standby, ...(keepDelivered.length ? { keepDelivered } : {}) }
}

export async function upcoming(s: Journal, now: Date) {
  return (await notificationSchedule(s, now)).items
}
export function review(s: Journal, date: string) {
  const { periods, memories } = reviewSelection(s.data.entries, s.pref, date)
  return { periods: periods.map(({ period }) => period), memories }
}

export async function destination(s: Journal, id: string) {
  if (!receivesNotifications(s)) return
  if (/^p[a-f0-9]{64}$/.test(id) && s.pref.due) {
    const entries = ordinaryEntries(s)
    for (const p of eligiblePlans(s)) {
      const at = planTime(p, s.pref.delivery, s.pref.timeZone)
      if (Number.isFinite(at) && (await planReminder(s, p, at, entries)).id === id) {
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
    if ((await reviewReminder(s, day, at, selection)).id !== id) return
    if (periods.length === 1 && !memories.length) return { page: 'digest' as const, date: periods[0].period }
    return { page: 'notifications' as const, date: day }
  }
}

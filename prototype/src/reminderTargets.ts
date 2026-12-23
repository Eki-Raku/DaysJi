import { digestRows, reviewable } from './reviewRules'
import { candidates, planTime } from './offlineRules'
import { fingerprint } from './replica'
import { add } from './model'
import type { Journal } from './journal'
const receiver = (s: Journal) =>
  !s.session || !s.pref.deviceIds || s.pref.deviceIds.includes(s.session.deviceId)
async function identifier(s: Journal, route: string, at: number) {
  const hash = await fingerprint([s.session?.userId || 'local', route, at])
  return route.startsWith('plan/') ? 'p' + hash : 'r' + route.slice(-10).replaceAll('-', '') + hash
}
function eligiblePlans(s: Journal) {
  const blocked = new Set(s.meta?.conflicts.filter((r) => r.kind === 'plan').map((r) => r.id))
  return s.data.plans.filter(
    (p) =>
      !blocked.has(p.id) &&
      !p.completed?.some((id) => s.meta?.conflicts.some((r) => r.kind === 'entry' && r.id === id)),
  )
}
export async function upcoming(s: Journal, now: Date) {
  if (!receiver(s)) return []
  return Promise.all(
    candidates({ ...s.data, plans: eligiblePlans(s) }, s.pref, now).map(async ({ route, at }) => ({
      id: await identifier(s, route, at),
      at,
    })),
  )
}
export function review(s: Journal, date: string) {
  const { memory, month, year } = s.pref
  const entries = s.data.entries
    .filter((e) => reviewable(e, date, false) && e.date < date)
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))
  const memories = memory
    ? entries.filter((e) => e.date.length === 10 && e.date.slice(4) === date.slice(4))
    : []
  const previous = add(date, -1)
  const periods = [
    month && date.endsWith('-01') ? previous.slice(0, 7) : '',
    year && date.endsWith('-01-01') ? previous.slice(0, 4) : '',
  ].filter((p) => p && digestRows(entries, p, date, s.pref.omitted, false).some((r) => r.selected))
  return { periods, memories }
}
export async function destination(s: Journal, id: string) {
  if (!receiver(s)) return
  if (id[0] === 'p' && s.pref.due) {
    const eligible = eligiblePlans(s).filter((p) => !p.done && !p.private)
    const index = (
      await Promise.all(
        eligible.map((p) => identifier(s, 'plan/' + p.id, planTime(p, s.pref.delivery, s.pref.timeZone))),
      )
    ).indexOf(id)
    if (index !== -1) return { page: 'plan' as const, id: eligible[index].id }
  } else if (/^r\d{8}[a-f0-9]{64}$/.test(id)) {
    const day = id.slice(1, 5) + '-' + id.slice(5, 7) + '-' + id.slice(7, 9)
    const { periods, memories } = review(s, day)
    if (!(periods.length || memories.length)) return
    const item = candidates(
      { entries: s.data.entries, plans: [], chains: [] },
      s.pref,
      new Date(Date.parse(day + 'T00:00Z') - 86400000),
    ).find((r) => r.route === 'review/' + day)
    if (!item || (await identifier(s, item.route, item.at)) !== id) return
    if (periods.length === 1 && !memories.length) return { page: 'digest' as const, date: periods[0] }
    return { page: 'notifications' as const, date: day }
  }
}

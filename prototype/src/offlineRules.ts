import { digestRows, reviewable } from './reviewRules'
import { add, zonedTime } from './model'
import { factClauses, inferAction, isFactEntry } from './planRules'
import type { Data, Entry, Plan } from './types'

export type ReminderPrefs = {
  timeZone?: string
  due: boolean
  memory: boolean
  month: boolean
  year: boolean
  delivery: string
  omitted: string[]
}

const reminderLimit = 48
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/

function localDay(date: Date): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0'))
    .join('-')
}

function isDay(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date
}

function localTime(day: string, clock: string, zone?: string): number {
  if (!isDay(day) || !clockPattern.test(clock)) return NaN
  if (zone) {
    const wanted = Date.parse(day + 'T' + clock + ':00Z')
    let at = wanted
    for (let i = 0; i < 3; i++) {
      const delta = wanted - Date.parse(zonedTime(new Date(at), zone) + ':00Z')
      if (!delta) return at
      at += delta
    }
    return NaN
  }
  const result = new Date(`${day}T${clock}:00`)
  return localDay(result) === day ? +result : NaN
}

export function planTime(plan: Plan, delivery: string, timeZone?: string): number {
  if (!isDay(plan.due)) return NaN
  if (plan.snooze) {
    // 旧版「1 小时后」只存月日，无法区分今年的新提醒与上一年的过期提醒。
    const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2}(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(
      plan.snooze,
    )
    if (!match || !isDay(match[1]) || !clockPattern.test(match[2])) return NaN
    const [, day, clock, seconds = ':00', zone = ''] = match
    const time = new Date(`${day}T${clock}${seconds}${zone}`)
    return zone ? +time : localTime(day, clock, timeZone) + (seconds ? Number(seconds.slice(1)) * 1000 : 0)
  }
  const clock = planReminderClock(plan, delivery)
  return clock ? localTime(clock.day, clock.time, timeZone) : NaN
}

export function planReminderClock(plan: Plan, delivery: string) {
  const advance = plan.advance ?? 0
  if (!Number.isInteger(advance) || advance < 0 || advance > 365) return
  return { day: add(plan.due, -advance), time: plan.clock || delivery }
}

export function reviewTime(day: string, pref: ReminderPrefs): number {
  return localTime(day, pref.delivery, pref.timeZone)
}

export function planReminderEligible(plan: Plan, privateEntries: ReadonlySet<string>): boolean {
  return !plan.done && !plan.private && !(plan.source && privateEntries.has(plan.source)) &&
    !plan.completed?.some((id) => privateEntries.has(id))
}

export function reviewEntries(entries: Entry[], pref: ReminderPrefs, now: Date) {
  const today = zonedTime(now, pref.timeZone).slice(0, 10)
  return entries.filter(
    (entry) =>
      reviewable(entry, today, false) &&
      (entry.date < today ||
        (entry.date === today && !(localTime(entry.date, entry.time, pref.timeZone) > +now))),
  )
}

export function reviewSelection(entries: Entry[], pref: ReminderPrefs, day: string) {
  // Scheduling asks about many days. Read the text only for the matching
  // anniversary or digest period, and keep each day's original sort order.
  const memories = pref.memory
    ? entries.filter((entry) =>
        entry.date < day && entry.date.slice(4) === day.slice(4) &&
        isDay(entry.date) && reviewable(entry, day, false),
      ).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))
    : []
  const previous = add(day, -1)
  const periods = [
    pref.month && day.endsWith('-01') ? previous.slice(0, 7) : '',
    pref.year && day.endsWith('-01-01') ? previous.slice(0, 4) : '',
  ].filter(Boolean).flatMap((period) => {
    const rows = digestRows(entries, period, day, pref.omitted, false).filter((row) => row.selected)
    return rows.length ? [{ period, rows }] : []
  })
  return { memories, periods }
}

function nextAnniversary(
  date: string,
  currentYear: number,
  after: number,
  clock: string,
  zone?: string,
): string | undefined {
  const recordedYear = Number(date.slice(0, 4))
  for (let year = Math.max(currentYear, recordedYear + 1); year <= Math.min(9999, currentYear + 8); year++) {
    // 2 月 29 日只能在实际存在的同日出现，跨世纪时可能相隔八年。
    const day = String(year).padStart(4, '0') + date.slice(4)
    if (localTime(day, clock, zone) > after) return day
  }
}

type Candidate = { route: string; at: number }

const earliest = (a: Candidate, b: Candidate) => a.at - b.at

function candidateQueue(data: Data, pref: ReminderPrefs, now: Date, delivered: Candidate[]): Candidate[] {
  const after = +now
  if (!Number.isFinite(after)) return []

  const today = zonedTime(now, pref.timeZone).slice(0, 10)
  const due = new Map<string, number>()
  if (pref.due) {
    const privateEntries = new Set(data.entries.filter((entry) => entry.private).map((entry) => entry.id))
    for (const plan of data.plans) {
      if (!planReminderEligible(plan, privateEntries)) continue
      const at = planTime(plan, pref.delivery, pref.timeZone)
      if (at > after) due.set(plan.id, at)
      else if (at > after - 26 * 3600000 && zonedTime(new Date(at), pref.timeZone).startsWith(today))
        delivered.push({ route: 'plan/' + plan.id, at })
    }
  }
  const queue = [...due]
    .map(([id, at]) => ({ route: 'plan/' + id, at }))
    .sort(earliest)

  if (clockPattern.test(pref.delivery) && (pref.memory || pref.month || pref.year)) {
    const entries = reviewEntries(data.entries, pref, now)
    const at = reviewTime(today, pref)
    if (at <= after) {
      const { memories, periods } = reviewSelection(entries, pref, today)
      if (memories.length || periods.length) delivered.push({ route: 'review/' + today, at })
    }
    const reviewDays = new Set<string>()
    if (pref.memory) {
      for (const entry of entries) {
        if (!isDay(entry.date)) continue
        const day = nextAnniversary(
          entry.date,
          Number(today.slice(0, 4)),
          after,
          pref.delivery,
          pref.timeZone,
        )
        if (day) reviewDays.add(day)
      }
    }

    if (pref.month || pref.year) {
      const addDigest = (period: string, day: string) => {
        if (!(localTime(day, pref.delivery, pref.timeZone) > after)) return
        if (digestRows(entries, period, today, pref.omitted, false).some((r) => r.selected)) {
          reviewDays.add(day)
        }
      }
      const monthStart = today.slice(0, 7) + '-01'
      if (pref.month) {
        addDigest(add(monthStart, -1, '个月').slice(0, 7), monthStart)
        addDigest(monthStart.slice(0, 7), add(monthStart, 1, '个月'))
      }
      const yearStart = today.slice(0, 4) + '-01-01'
      if (pref.year) {
        addDigest(add(yearStart, -1, '年').slice(0, 4), yearStart)
        addDigest(yearStart.slice(0, 4), add(yearStart, 1, '年'))
      }
    }

    const review = [...reviewDays]
      .map((day) => ({ route: 'review/' + day, at: localTime(day, pref.delivery, pref.timeZone) }))
      .sort(earliest)
    queue.push(...review)
  }

  return queue
}

export function candidateSchedule(data: Data, pref: ReminderPrefs, now: Date) {
  // Keep still-valid deliveries separate from the 48 future slots. Opening one
  // notification must not cancel its siblings or cause them to be sent again.
  const delivered: Candidate[] = []
  const queue = candidateQueue(data, pref, now, delivered)
  return { delivered, items: queue.slice(0, reminderLimit).sort(earliest), waiting: queue.slice(reminderLimit) }
}

export function candidates(data: Data, pref: ReminderPrefs, now: Date) {
  return candidateSchedule(data, pref, now).items
}

// Version-one entries lack a stable notification id. Keep the lightweight
// scheduling view for the existing business-rule tests.
export function reminders(data: Data, pref: ReminderPrefs, now: Date) {
  return candidates(data, pref, now).map(({ at }, i) => ({ id: (i + 1).toString(36), at }))
}

const purifier = /净水器|滤[芯心]/
const housing = /房子|看房|买房|新房|住房|新家|搬家|搬进|入住|装修|安家|签约/
const family = /(?:^|[，。！？；\s]|带|陪|和|跟|我的|我们的)女儿/
const prospective = /打算|计划(?:要|去|下|换|搬|签)|可能|或许|准备(?:去|要|签|买|搬|装|换)|拟于/
const negated =
  /(?:没(?:有|能)?|尚?未|不(?:会|想|再)?)(?:去|给|签|买|看房|搬|装|修|换|完成|确定)|不是|还没|取消(?:了)?(?:签约|看房|搬家|安装|换芯)/
const anotherOwner =
  /(?:爸妈|父母|妈妈|爸爸|家人|朋友|同事|邻居|房东|亲戚|别人|对方|他|她)(?:的|家|在|买|租|那套)|(?:帮|替)[^，。！？；\n]{0,12}(?:修|换|装|买|搬|租)|(?:给|为)(?:朋友|同事|邻居|爸妈|父母|小\p{Script=Han}|老\p{Script=Han})|(?:小\p{Script=Han}|老\p{Script=Han})的(?:厨房)?(?:净水器|房子)/u
const genericObjects = new Set([
  '净水器',
  '厨房净水器',
  '滤芯',
  '房子',
  '那套房子',
  '家',
  '新家',
  '新房',
  '自行车',
  '咖啡馆',
  '跑步',
  '慢跑',
])

function canAssociate(text: string): boolean {
  const withoutOwnHome = text.replace(/(?:我家|我们家|咱家|自家|新家)的/g, '')
  return (
    !prospective.test(text) &&
    !negated.test(text) &&
    !anotherOwner.test(text) &&
    !/家的(?:厨房)?(?:净水器|房子)/.test(withoutOwnHome)
  )
}

function statedGroups(text: string): string[] | undefined {
  const subjects = new Map<string, string[]>()
  const parts = text.split(
    /[，。！？；、,.!?;\n]|去看(?:了)?|看了|签下(?:了)?|签了|买下(?:了)?|搬进(?:了)?|搬到(?:了)?|入住(?:了)?|今天|昨天|刚刚|(?:走|来到|到了|在)/,
  )
  for (const part of parts) {
    const phrase = part.trim()
    const place =
      /^(?:(?:给|为|又|已经|终于|我们?的|自家)\s*)*([\p{Script=Han}A-Za-z\d]{1,12}?(?:大道|路|街|巷|弄|小区)(?:\d+号)?)/u.exec(
        phrase,
      )
    if (!place) continue
    const subject = phrase.slice(place[0].length).replace(/^(?:那套|这套|的)/, '')
    const home = place[1] + '的家'
    const homeDevice =
      /^(?:新家|新房|房子|家)的?(厨房)?(装好了|装了|安装好了|安装了)?(厨房净水器|净水器)/.exec(subject)
    const device = /^(厨房净水器|净水器)/.exec(subject)
    if (homeDevice || device) {
      const name = homeDevice ? (homeDevice[1] ? '厨房净水器' : homeDevice[3]) : device?.[1]
      const object = place[1] + name
      subjects.set(object, homeDevice?.[2] ? [object, home] : subjects.get(object) || [object])
    } else if (/^(?:房子|新家|新房|家|装修)/.test(subject)) {
      subjects.set(home, [home])
    }
  }
  if (subjects.size > 1) return undefined
  return [...subjects.values()][0] || []
}

function chainName(group: string): string {
  return group.endsWith('的家') ? group.slice(0, -2) + '安家' : group
}

// 签名没有隐私状态。私密编辑应传空候选，普通编辑也只从普通记录复用字段。
export function inferFields(text: string, items: Entry[]): { object: string; tags: string[]; action: string } {
  const action = inferAction(text)
  const facts = factClauses(text).join('，')
  const tags = new Set<string>()
  if (purifier.test(text)) ['维护', '净水器'].forEach((tag) => tags.add(tag))
  if (housing.test(text)) tags.add('住房')
  if (family.test(text)) ['家庭', '成长'].forEach((tag) => tags.add(tag))
  if (/跑步|慢跑/.test(text)) tags.add('运动')
  if (/旅行|旅游|看海/.test(text)) tags.add('旅行')
  if (!facts || !canAssociate(facts)) return { object: '', tags: [...tags], action }

  const stated = statedGroups(facts)
  if (!stated || stated.length) return { object: stated?.[0] ?? '', tags: [...tags], action }

  const matches = items.filter((item) => {
    const object = item.object.trim()
    return (
      !item.private &&
      !item.hidden &&
      isFactEntry(item) &&
      canAssociate(item.text) &&
      object &&
      !genericObjects.has(object) &&
      (object !== '女儿' || family.test(text)) &&
      facts.includes(object)
    )
  })
  const objects = new Set(matches.map((item) => item.object.trim()))
  const object = objects.size === 1 ? [...objects][0] : objects.size === 0 && family.test(text) ? '女儿' : ''
  if (object) {
    for (const item of matches) item.tags.forEach((tag) => tags.add(tag))
  }
  return { object, tags: [...tags], action }
}

function entryGroups(entry: Entry): string[] {
  const facts = factClauses(entry.text).join('，')
  if (!facts || !isFactEntry(entry) || !isDay(entry.date) || !canAssociate(facts)) return []
  const stated = statedGroups(facts)
  if (!stated) return []
  const object = entry.object.trim() || stated[0] || (family.test(entry.text) ? '女儿' : '')
  if (!object || genericObjects.has(object)) return []
  // 明确填写的对象优先，安装原文与对象一致时也可延续房屋的链。
  if (stated.includes(object)) return stated
  return [object]
}

const offlineChainPrefix = 'offline:'

// Generated names, IDs and cover targets may all contain a place or a person's name.
// Keep explicit empty chains and manual exclusions, but never an orphaned automatic topic.
export function pruneEmptyTopics(data: Data): Data {
  const scope = new Map(data.entries.map((e) => [e.id, !!e.private]))
  const removed = new Set(data.chains.filter((c) =>
    c.id.startsWith(offlineChainPrefix) && !c.manual && !c.frozen &&
    !c.ids.some((id) => scope.get(id) === !!c.private),
  ).map((c) => c.id))
  if (!removed.size) return data
  return {
    ...data,
    chains: data.chains.filter((c) => !removed.has(c.id)),
    reviewCovers: data.reviewCovers?.filter((c) => c.kind !== 'chain' || !removed.has(c.target)),
  }
}

// 在新记录插入后调用。新链只选一个既有节点，后续只追加本次新节点。
export function organize(data: Data, entry: Entry): Data {
  const saved = data.entries.find((candidate) => candidate.id === entry.id)
  if (!saved || saved.hidden) return data
  const groups = entryGroups(saved)
  if (!groups.length) return data

  const isPrivate = !!saved.private
  const related = data.entries.filter((candidate) => !!candidate.private === isPrivate)
  const evidence = new Map(related.map((candidate) => [candidate.id, entryGroups(candidate)]))
  const chains = [...data.chains]
  let changed = false
  for (const group of groups) {
    const id = offlineChainPrefix + (isPrivate ? '1:' : '0:') + group
    const name = chainName(group)
    const index = chains.findIndex((chain) => chain.id === id)
    const chain = chains[index]
    const otherChain = chains.some(
      (candidate) =>
        !!candidate.private === isPrivate &&
        candidate.id !== id &&
        (!candidate.id.startsWith(offlineChainPrefix) || candidate.hidden) &&
        (candidate.name === group ||
          candidate.name === name ||
          (candidate.ids.length > 0 &&
            candidate.ids.every((member) => evidence.get(member)?.includes(group)))),
    )
    if (otherChain) continue
    if (chain) {
      if (
        chain.frozen ||
        chain.manual ||
        chain.hidden ||
        !!chain.private !== isPrivate ||
        chain.ids.includes(saved.id) ||
        !chain.ids.length ||
        chain.ids.some((member) => !evidence.get(member)?.includes(group))
      )
        continue
      chains[index] = { ...chain, ids: [...chain.ids, saved.id] }
    } else {
      const peer = related.find(
        (candidate) =>
          candidate.id !== saved.id && !candidate.hidden && evidence.get(candidate.id)?.includes(group),
      )
      if (!peer) continue
      chains.push({ id, name, ids: [peer.id, saved.id], private: isPrivate })
    }
    changed = true
  }
  return changed ? { ...data, chains } : data
}

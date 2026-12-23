import { add, diff, nextDue } from './model'
import type { Entry, Plan, Unit } from './types'

export type RescheduleScope = 'current' | 'rule'

const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const nonFactPattern =
  /没(?:有|能)?(?:换|修|完成|做|办|签|还|上油|保养|弄完|搞定)|尚未|还没|未完成|已取消|取消了(?:计划|提醒|换芯|保养|维修|预约|签约|看房|搬家|安装)?|打算|准备(?:去|要|换|修|做|办|签|买|搬|装|还|保养)|计划(?:要|去|下|换|修|做|办|签|买|搬|装)|拟于|可能会?|或许|也许|(?:明天|下周|下个月|改天|下次)再(?:换|修|做|办|签|买|还|弄)/

export function isIsoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value
}

export function isValidClock(value: string): boolean {
  return clockPattern.test(value)
}

export function splitObjects(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[、，,]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  )
}

export function matchesObject(planObject: string, entryObject: string): boolean {
  const target = splitObjects(planObject)
  if (!target.length) return true
  const actual = splitObjects(entryObject)
  if (!actual.length) return false
  return target.some((item) => actual.includes(item))
}

export function isFactEntry(entry: Pick<Entry, 'text' | 'pending'>): boolean {
  if (entry.pending) return false
  return !nonFactPattern.test(entry.text)
}

export function isCompletionCandidate(plan: Plan, entry: Entry, actualDate: string): boolean {
  if (!isIsoDay(actualDate) || entry.date !== actualDate) return false
  if (!!entry.private !== !!plan.private) return false
  if (plan.completed?.includes(entry.id)) return false
  if (!isFactEntry(entry)) return false
  if (plan.object.trim() && entry.object.trim() && !matchesObject(plan.object, entry.object)) return false
  if (plan.action.trim() && entry.action.trim() && entry.action.trim() !== plan.action.trim()) return false
  return true
}

export function getCompletionCandidates(plan: Plan, entries: Entry[], actualDate: string): Entry[] {
  return entries.filter((entry) => isCompletionCandidate(plan, entry, actualDate))
}

export function isBeforeLatestCompletion(plan: Plan, entries: Entry[], actualDate: string): boolean {
  if (plan.mode !== '滚动' || !isIsoDay(actualDate)) return false
  return entries.some(
    (item) =>
      !!item.private === !!plan.private &&
      !!plan.completed?.includes(item.id) &&
      isIsoDay(item.date) &&
      item.date > actualDate,
  )
}

export function planIntervalEntries(plan: Plan, entries: Entry[]): Entry[] {
  const completedIds = new Set(plan.completed || [])
  const wantObject = plan.object.trim()
  const wantAction = plan.action.trim()
  const seen = new Set<string>()
  const result: Entry[] = []

  for (const entry of entries) {
    if (seen.has(entry.id)) continue
    const inCompleted = completedIds.has(entry.id)
    const isSource = !!plan.source && entry.id === plan.source
    if (!inCompleted && !isSource) continue
    if (!!entry.private !== !!plan.private) continue
    if (!isIsoDay(entry.date)) continue
    if (!isFactEntry(entry)) continue

    if (isSource && !inCompleted) {
      if (wantObject && !matchesObject(wantObject, entry.object)) continue
      if (wantAction && entry.action.trim() !== wantAction) continue
    } else {
      if (wantObject && entry.object.trim() && !matchesObject(wantObject, entry.object)) continue
      if (wantAction && entry.action.trim() && entry.action.trim() !== wantAction) continue
    }

    seen.add(entry.id)
    result.push(entry)
  }

  return result.sort(
    (a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || b.id.localeCompare(a.id),
  )
}

export function getPlanInterval(plan: Plan, entries: Entry[]) {
  const records = planIntervalEntries(plan, entries)
  const days = records.length >= 2 ? diff(records[0].date, records[1].date) : null
  const label =
    plan.mode !== '一次' && days !== null ? `设定 ${plan.n} ${plan.unit} · 上次间隔 ${days} 天` : ''
  return {
    records,
    count: records.length,
    days,
    latest: records[0],
    previous: records[1],
    label,
  }
}

export function previewCompletionInterval(plan: Plan, entries: Entry[], actualDate: string): string {
  if (plan.mode === '一次' || !isIsoDay(actualDate)) return ''
  const records = planIntervalEntries(plan, entries)
  const previous = records.find((item) => item.date <= actualDate)
  if (!previous) return ''
  return `设定 ${plan.n} ${plan.unit} · 本次间隔 ${diff(actualDate, previous.date)} 天`
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
])

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

export function sha256HexFallback(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((word) => word.toString(16).padStart(8, '0')).join('')
}

export async function completionRecordId(planId: string, periodDue: string): Promise<string> {
  const bytes = new TextEncoder().encode(`daysji-completion-v1\0${planId}\0${periodDue}`)
  const subtle = globalThis.crypto?.subtle
  if (subtle?.digest) {
    const digest = await subtle.digest('SHA-256', bytes)
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  return sha256HexFallback(bytes)
}

export function buildCompletionEntry(plan: Plan, actualDate: string, id: string): Entry {
  return {
    id,
    date: actualDate,
    time: plan.clock && isValidClock(plan.clock) ? plan.clock : '09:00',
    text: `完成了「${plan.title}」。`,
    tags: ['完成'],
    object: plan.object,
    action: plan.action,
    private: !!plan.private,
  }
}

export function validatePlanForm(input: {
  title: string
  mode: Plan['mode']
  anchor: string
  nText: string
  unit: Unit
  due: string
  advanceText: string
  clock: string
  keepAnchor?: boolean
}) {
  const errors: Partial<Record<'title' | 'anchor' | 'n' | 'due' | 'advance' | 'clock', string>> = {}
  const recur = input.mode !== '一次'
  if (!input.title.trim()) errors.title = '请填写计划名称'

  const nRaw = input.nText.trim()
  const n = recur ? (/^\d+$/.test(nRaw) ? Number(nRaw) : NaN) : 1
  if (recur && !input.keepAnchor && (!Number.isInteger(n) || n < 1 || n > 999)) {
    errors.n = '间隔须为 1–999 的正整数'
  }

  if (recur && !input.keepAnchor && !isIsoDay(input.anchor)) {
    errors.anchor = '请选择有效的起算日期'
  }

  if (!isIsoDay(input.due)) {
    errors.due = '请选择有效的到期日'
  }

  const advRaw = input.advanceText.trim()
  const advance = /^\d+$/.test(advRaw) ? Number(advRaw) : NaN
  if (!Number.isInteger(advance) || advance < 0 || advance > 365) {
    errors.advance = '提前天数须为 0–365 的非负整数'
  }

  if (!isValidClock(input.clock)) {
    errors.clock = '请选择有效的提醒时间'
  }

  return {
    ok: Object.keys(errors).length === 0,
    n: Number.isInteger(n) && n >= 1 ? n : 1,
    advance: Number.isInteger(advance) ? advance : 0,
    errors,
  }
}

export function buildSavedPlan(input: {
  existing?: Plan
  scope: RescheduleScope
  title: string
  object: string
  action: string
  mode: Plan['mode']
  n: number
  unit: Unit
  anchor: string
  due: string
  advance: number
  clock: string
  source?: string
  isPrivate: boolean
  newId: string
}): Plan {
  const keepFixedRule =
    !!input.existing && input.scope === 'current' && input.existing.mode === '固定' && input.mode === '固定'
  const recur = input.mode !== '一次'

  return {
    ...input.existing,
    id: input.existing?.id || input.newId,
    title: input.title.trim(),
    object: input.object.trim(),
    action: input.action.trim(),
    mode: keepFixedRule ? input.existing!.mode : input.mode,
    n: keepFixedRule ? input.existing!.n : recur ? input.n : input.existing?.n || 1,
    unit: keepFixedRule ? input.existing!.unit : input.unit,
    anchor: keepFixedRule ? input.existing!.anchor : recur ? input.anchor : input.due,
    due: input.due,
    advance: input.advance,
    clock: input.clock,
    source: input.existing?.source || input.source,
    private: input.existing ? input.existing.private : input.isPrivate,
    snooze: undefined,
  }
}

export function previewNextDue(plan: Plan): string {
  if (plan.mode === '一次' || !isIsoDay(plan.due) || !isIsoDay(plan.anchor)) return ''
  if (!Number.isInteger(plan.n) || plan.n <= 0) return ''
  return nextDue(plan, plan.due)
}

export function isReminderPast(due: string, advance: number, clock: string, now: Date = new Date()): boolean {
  if (!isIsoDay(due) || !Number.isInteger(advance) || advance < 0 || advance > 365 || !isValidClock(clock)) {
    return false
  }
  const day = add(due, -advance)
  const local = new Date(`${day}T${clock}:00`)
  return Number.isFinite(local.getTime()) && local.getTime() < now.getTime()
}

export function getTodaySections(input: { date: string; today: string; entries: Entry[]; plans: Plan[] }) {
  const { date, today, entries, plans } = input
  const records = entries.filter((entry) => entry.date === date)
  const memories = entries
    .filter(
      (entry) =>
        !entry.hidden &&
        isFactEntry(entry) &&
        entry.date.length === 10 &&
        entry.date < date &&
        entry.date.slice(4) === date.slice(4),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time))
  const due = plans.filter((plan) => !plan.done && plan.due === date)
  const late = date === today ? plans.filter((plan) => !plan.done && plan.due < today) : []
  const isEmpty = !records.length && !memories.length && !due.length && !late.length
  const recent = isEmpty ? entries.slice(0, 1) : []
  return { records, memories, due, late, recent, isEmpty }
}

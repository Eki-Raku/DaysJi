import { add, diff, nextDue, planOccurrence, zonedTime } from './model.ts'
import type { Data, Entry, Plan, Unit } from './types'

export type RescheduleScope = 'current' | 'rule'

const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const negativeOutcome =
  /(?:没(?:有|能|法)?|尚?未(?:能)?|无法|不能|不会|不想|不再)(?:(?:如期|按时|及时|顺利|按原计划)\s*)?(?:(?:给|帮|替|为|把)[^，。；]{0,16})?(?:换|更换|修|完成|进行|做|办|签|还|上油|保养|弄完|搞定|去看|看房|入住|装|搬|交付|成功)|尚未|还没|取消(?:了|计划|提醒|换芯|保养|维修|预约|签约|看房|搬家|安装)|(?:换芯|签约|搬家|安装)(?:已|被)?取消|失败|延期|推迟|告吹|泡汤|爽约|落空|未果|不成功|没(?:成|办成|谈成)\s*了?$/
const intention =
  /打算|拟于|计划[于在]|试图|可能|或许|也许|(?:准备|预备|计划|需要|想要?|该|等待|待|决定)(?:着|要|去|下|换|更换|修|做|办|签|买|搬|装|还|保养)|(?:预约|提醒)(?:了)?.{0,12}(?:换芯|换滤芯|修漏水|签约|搬家|安装)/
const futureAction =
  /(?:明天|后天|下周|下个?月|明年|改天|以后|下次|过\s*[\d一二两三四五六七八九十]+\s*(?:天|周|月|年)|[\d一二两三四五六七八九十]+\s*(?:天|周|个?月|年)后).*?(?:换|修|做|办|签|买|还|搬|装|保养|弄)/
const failedFollowup = /^(?:结果|后来|最后|仍然|还是|可惜|尝试后)*(?:(?:没(?:有|能)?|未(?:能)?|无法)(?:(?:如期|按时|及时|顺利)\s*)?(?:成功|换成|修好|装好|完成|进行)|失败|告吹|泡汤|(?:被|已|已经)?(?:取消|延期|推迟|延后)(?:了)?(?:到.*|至.*|[啊呀呢吧])?$)/
const deferredFollowup = /^(?:先(?:放着|等等|搁着|记一下)|(?:下次|改天|以后)再|记一下|待定|待确认|到时再说)/
const clauseBoundary = /[，,]+|(?<!不)但是?|不过(?!是|去|来)|而是|然后|(?<=[了成好完])(?:却|随后|后来)|并且|(?:并|再|又|还)(?=给|帮|替|为)/
const actions: [string, RegExp][] = [
  ['换芯', /(?:更换|换)(?:好|完|下|上|了|过|又|新|一次|一[个只套支枚]|净水器|的|\s)*(?:滤[芯心]|芯)|滤[芯心](?:已经|已)?(?:更换|换)(?:好了|好|过|完了|了)/],
  ['安装', /(?:安装|装)(?:好|完|上|了)*(?:厨房)?净水器|安装(?:好了|好|完了|完|了)|装好了/],
  ['修漏水', /(?:修|处理|解决)(?:理|复|好|了)*(?:净水器|接头|的)*漏水|换(?:好|了)?(?:密封圈|垫圈)/],
  ['收货', /收(?:到|了)(?:新|的|一[个只套支枚]|\s)*(?:滤[芯心]|净水器|包裹|货物|快递)|滤[芯心](?:已经|已)?(?:到货|到了)|收货|签收|到货/],
  ['看房', /看房|(?:去看|看过|看了)(?:了)?[^，。；]{0,20}(?:房子|新房|住房)/],
  ['签约', /签下|签了(?:约|合同)|签约/],
  ['搬家', /搬家|搬进|搬到/],
  ['入住', /入住|住进/],
  ['还书', /还书|(?:归还|还了)[^，。；]{0,16}(?:书|图书)/],
  ['保养', /保养|上(?:了)?油/],
]

export function factClauses(text: string): string[] {
  const facts: string[] = []
  for (const sentence of text.split(/[。！？；.!?;\n]+/)) {
    let precedingFact = ''
    for (const raw of sentence.split(clauseBoundary)) {
      const part = raw.trim()
      if (!part) continue
      const failed = failedFollowup.test(part)
      if (precedingFact && failed) {
        const failedActions = mentionedActions(part)
        const precedingActions = mentionedActions(precedingFact)
        if (!failedActions.length || !precedingActions.length ||
          failedActions.some((action) => precedingActions.includes(action))) facts.pop()
      }
      precedingFact = !failed && !negativeOutcome.test(part) &&
        !intention.test(part) && !futureAction.test(part) && !deferredFollowup.test(part) ? part : ''
      if (precedingFact) facts.push(precedingFact)
    }
  }
  return facts
}

function mentionedActions(text: string): string[] {
  return actions.filter(([, pattern]) => pattern.test(text)).map(([action]) => action)
}

export function inferAction(text: string): string {
  const names = mentionedActions(factClauses(text).join('，'))
  return names.length === 1 ? names[0] : ''
}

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

export function isGeneratedCompletion(entry: Pick<Entry, 'text'> & Partial<Pick<Entry, 'tags'>>): boolean {
  return !!entry.tags?.includes('完成') && /^完成了「[^」]+」。$/.test(entry.text)
}

export function isFactEntry(entry: Pick<Entry, 'text' | 'pending' | 'factBlocked'> & Partial<Pick<Entry, 'tags'>>): boolean {
  return !entry.pending && !entry.factBlocked &&
    (!entry.text.trim() || isGeneratedCompletion(entry) || factClauses(entry.text).length > 0)
}

function matchesPlanActivity(plan: Plan, entry: Entry, requireIdentity = false): boolean {
  if (!entry.text.trim() || !isFactEntry(entry)) return false
  const wantedObject = plan.object.trim()
  const recordedObject = entry.object.trim()
  if (wantedObject && recordedObject && !matchesObject(wantedObject, recordedObject)) return false

  const configuredAction = plan.action.trim()
  const planActions = mentionedActions(configuredAction || plan.title)
  const wantedAction = planActions.length === 1 ? planActions[0] : configuredAction
  if (requireIdentity && (!wantedObject || !wantedAction)) return false
  const action = inferAction(entry.action) || entry.action.trim()
  if (wantedAction && action && action !== wantedAction) return false
  if (!requireIdentity && entry.text === `完成了「${plan.title}」。` && entry.tags.includes('完成')) return true

  const clauses = factClauses(entry.text)
  const targets = splitObjects(wantedObject)
  const mentionsTarget = (clause: string) => targets.some((object) => clause.includes(object))
  // If the raw text names the target, use only those clauses to bind the action to it.
  const namedTarget = clauses.filter(mentionsTarget)
  if (wantedObject && !recordedObject && !namedTarget.length) return false
  const relevant = namedTarget.length ? namedTarget : clauses
  if (!wantedAction) return true
  const knownAction = actions.some(([name]) => name === wantedAction)
  return relevant.some((clause) => {
    const names = mentionedActions(clause)
    if (names.length) return names.includes(wantedAction) || (!knownAction && clause.includes(wantedAction))
    if (clause.includes(wantedAction)) return true
    return action === wantedAction &&
      /^(?:完成了「|(?:今天|刚刚|已经|终于)?(?:做完了|办妥了|搞定了|处理好了|完成了)$)/.test(clause)
  })
}

export function isCompletionCandidate(plan: Plan, entry: Entry, actualDate: string): boolean {
  if (!isIsoDay(actualDate) || entry.date !== actualDate) return false
  if (!!entry.private !== !!plan.private) return false
  if (plan.source === entry.id || plan.completed?.includes(entry.id)) return false
  return matchesPlanActivity(plan, entry)
}

export function getCompletionCandidates(plan: Plan, entries: Entry[], actualDate: string): Entry[] {
  return entries.filter((entry) => isCompletionCandidate(plan, entry, actualDate))
}

export function isBeforeLatestCompletion(plan: Plan, entries: Entry[], actualDate: string): boolean {
  if (plan.mode !== '滚动' || !isIsoDay(actualDate)) return false
  return planIntervalEntries(plan, entries).some((item) => item.date > actualDate)
}

export function planIntervalEntries(plan: Plan, entries: Entry[]): Entry[] {
  const completedIds = new Set(plan.completed || [])
  const seen = new Set<string>()
  const result: Entry[] = []

  for (const entry of entries) {
    if (seen.has(entry.id)) continue
    const linked = entry.id === plan.source || completedIds.has(entry.id)
    if (!!entry.private !== !!plan.private) continue
    if (!isIsoDay(entry.date)) continue
    if (!matchesPlanActivity(plan, entry, !linked)) continue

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
  // An unlinked record on the selected date may be the completion being confirmed.
  const previous = records.find((item) => item.date < actualDate ||
    (item.date === actualDate && (item.id === plan.source || plan.completed?.includes(item.id))))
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

function advancePlan(plan: Plan, actualDate: string): Plan {
  return { ...plan, due: nextDue(plan, actualDate), occurrence: undefined, snooze: undefined }
}

function requireCurrentPlan(data: Data, expected: Plan): Plan {
  const current = data.plans.find((item) => item.id === expected.id)
  const completed = current?.completed ?? []
  const expectedCompleted = expected.completed ?? []
  // 同步会重建计划和完成记录列表。按内容核对，保留完成记录的顺序。
  if (
    !current || current.done || expected.done ||
    current.title !== expected.title ||
    current.due !== expected.due ||
    current.mode !== expected.mode ||
    current.n !== expected.n ||
    current.unit !== expected.unit ||
    current.anchor !== expected.anchor ||
    planOccurrence(current) !== planOccurrence(expected) ||
    (current.source || '') !== (expected.source || '') ||
    current.object !== expected.object ||
    current.action !== expected.action ||
    !!current.private !== !!expected.private ||
    (current.snooze || '') !== (expected.snooze || '') ||
    (current.advance ?? 0) !== (expected.advance ?? 0) ||
    (current.clock || '') !== (expected.clock || '') ||
    completed.length !== expectedCompleted.length ||
    completed.some((id, index) => id !== expectedCompleted[index])
  ) throw Error('内容已更新')
  return current
}

export function applyPlanSkip(data: Data, expected: Plan): Data {
  const plan = requireCurrentPlan(data, expected)
  if (plan.mode !== '固定') throw Error('内容已更新')
  const next = advancePlan(plan, plan.due)
  if (next.due <= planOccurrence(plan)) throw Error('内容已更新')
  return { ...data, plans: data.plans.map((item) => (item === plan ? next : item)) }
}

export function applyPlanSnooze(data: Data, expected: Plan, snooze?: string): Data {
  const plan = requireCurrentPlan(data, expected)
  return { ...data, plans: data.plans.map((item) => (item === plan ? { ...plan, snooze } : item)) }
}

export function applyPlanCompletion(
  data: Data,
  expected: Plan,
  actualDate: string,
  recordId: string,
  newId: string,
  entryView: Entry[] = data.entries,
) {
  const plan = requireCurrentPlan(data, expected)
  if (!isIsoDay(actualDate) || (!recordId && !newId)) {
    throw Error('内容已更新')
  }
  if (isBeforeLatestCompletion(plan, entryView, actualDate)) {
    throw Error('完成日早于上一次完成，请补记为历史记录')
  }
  const id = recordId || newId
  const existing = data.entries.find((entry) => entry.id === id)
  const candidate = entryView.find((entry) => entry.id === id)
  if ((recordId || existing) && (!existing || !candidate || !isCompletionCandidate(plan, candidate, actualDate))) {
    throw Error('内容已更新')
  }
  const entry = existing || buildCompletionEntry(plan, actualDate, newId)
  const next = {
    ...advancePlan(plan, actualDate),
    done: plan.mode === '一次',
    completed: [...(plan.completed || []), entry.id],
  }
  return {
    entry,
    plan: next,
    data: {
      ...data,
      entries: existing ? data.entries : [entry, ...data.entries],
      plans: data.plans.map((item) => (item === plan ? next : item)),
      chains: data.chains.map((chain) =>
        !!chain.private === !!plan.private &&
        plan.source &&
        chain.ids.includes(plan.source) &&
        !chain.ids.includes(entry.id)
          ? { ...chain, ids: [...chain.ids, entry.id] }
          : chain,
      ),
    },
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
  const occurrence = keepFixedRule ? planOccurrence(input.existing!) : undefined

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
    occurrence: occurrence === input.due ? undefined : occurrence,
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

export function snoozeTime(delay: 'hour' | 1 | 7, now: Date, timeZone?: string): string {
  if (delay === 'hour') return new Date(now.getTime() + 3_600_000).toISOString()
  return add(zonedTime(now, timeZone).slice(0, 10), delay) + ' 09:00'
}

export function snoozeLabel(value: string, timeZone?: string): string {
  return value.endsWith('Z') && Number.isFinite(Date.parse(value))
    ? zonedTime(new Date(value), timeZone).replace('T', ' ')
    : value
}

export function getTodaySections(input: { date: string; today: string; entries: Entry[]; plans: Plan[] }) {
  const { date, today, entries, plans } = input
  const records = entries.filter((entry) => entry.date === date)
  const memories = entries
    .filter(
      (entry) =>
        !entry.hidden &&
        isFactEntry(entry) &&
        isIsoDay(entry.date) &&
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

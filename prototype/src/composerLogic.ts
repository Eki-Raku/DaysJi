import type { Entry, Plan } from './types'
import { nextDue as computeNextDue, diff as diffDays } from './model.ts'
import { isFactEntry, getPlanInterval as computeIntervalSummary } from './planRules.ts'

export const motifs = [
  'journal',
  'alarm',
  'camera',
  'shoe',
  'cup',
  'books',
  'house',
  'boat',
  'plant',
  'cake',
  'gift',
  'heart',
  'case',
  'car',
  'mountain',
  'music',
  'flower',
  'meal',
] as const

export type Motif = (typeof motifs)[number]

export const motifLabels: Record<Motif, string> = {
  journal: '笔记本',
  alarm: '闹钟',
  camera: '相机',
  shoe: '运动鞋',
  cup: '咖啡杯',
  books: '书本',
  house: '房屋',
  boat: '纸船',
  plant: '盆栽',
  cake: '蛋糕',
  gift: '礼物',
  heart: '爱心',
  case: '行李箱',
  car: '汽车',
  mountain: '山峰',
  music: '耳机',
  flower: '鲜花',
  meal: '米饭',
}

export type PlanMoveMode = 'move' | 'detach' | 'cancel'

export type EntryDatePrecision = 'day' | 'month' | 'pending'

export type InferredFields = {
  object: string
  tags: string[]
  action?: string
}

export type ComposerEntry = Entry & {
  icon?: Motif
}

export type ComposerSnapshot = {
  text: string
  date: string
  precision: EntryDatePrecision
  tags: string[]
  object: string
  action: string
  important: boolean
  targetPrivate: boolean
  icon?: Motif
  chain: string
  remind: boolean
}

export type LeaveAction =
  | 'close'
  | 'confirm-discard-edit'
  | 'confirm-delete-draft'
  | 'confirm-discard-attrs'
  | 'confirm-draft-or-discard'

export type EditDatePlanImpact = {
  planId: string
  title: string
  mode: Plan['mode']
  role: 'completed' | 'source'
  isRollingCompleted: boolean
  periodLabel: string
  previousDue: string
  nextDue: string
  previousIntervalDays: number | null
  nextIntervalDays: number | null
  previousIntervalLabel: string
  nextIntervalLabel: string
  affectsLatestDue: boolean
  blockedReason?: string
  note?: string
}

export type OcrExitAction = 'close' | 'blocked-busy' | 'confirm'

export type OcrDuplicateMatch = {
  kind: 'exact' | 'similar' | 'same-day'
  entry: Entry
}

export function isMotif(value: unknown): value is Motif {
  return typeof value === 'string' && (motifs as readonly string[]).includes(value)
}

export function autoKind(input: Pick<Entry, 'text' | 'tags'>): Motif {
  const t = (input.tags || []).join('') + (input.text || '')
  if (/生日|蛋糕/.test(t)) return 'cake'
  if (/送礼|礼物|纪念品/.test(t)) return 'gift'
  if (/结婚|恋爱|求婚/.test(t)) return 'heart'
  if (/出差|登机|行李/.test(t)) return 'case'
  if (/开车|驾照|自驾|提车/.test(t)) return 'car'
  if (/登山|爬山|徒步/.test(t)) return 'mountain'
  if (/音乐|演唱会|弹琴/.test(t)) return 'music'
  if (/花束|鲜花|赏花/.test(t)) return 'flower'
  if (/聚餐|晚餐|午餐/.test(t)) return 'meal'
  if (/跑步|慢跑|运动|骑行/.test(t)) return 'shoe'
  if (/读书|书|阅读/.test(t)) return 'books'
  if (/厨房|净水器|房|住房/.test(t)) return 'house'
  if (/茶|咖啡|汤|做饭|陶艺/.test(t)) return 'cup'
  if (/船|儿|海|家庭|成长/.test(t)) return 'boat'
  if (/种植|树|花草/.test(t)) return 'plant'
  if (/旅|拍|摄影/.test(t)) return 'camera'
  return 'journal'
}

export function kind(e: Pick<Entry, 'text' | 'tags'> & { icon?: Motif }): Motif {
  if (e.icon && isMotif(e.icon)) return e.icon
  return autoKind(e)
}

export function parseTags(raw: string): string[] {
  return Array.from(new Set(raw.split(/[\s,#，、]+/).filter(Boolean)))
}

export function splitObjectItems(object: string): string[] {
  return Array.from(
    new Set(
      object
        .split(/[、，,]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  )
}

export function normalizeTextForCompare(text: string): string {
  const stripped = text.replace(/[\u200B\uFEFF]/g, '')
  if (!stripped.trim()) return ''
  return stripped.trim()
}

export function hasMeaningfulText(text: string): boolean {
  return normalizeTextForCompare(text).length > 0
}

export function getDatePrecision(date: string): EntryDatePrecision {
  const d = date.trim()
  if (d === '待定') return 'pending'
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(d)) return 'month'
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return 'day'
  if (/^\d{4}$/.test(d)) return 'pending'
  return 'day'
}

export function switchDatePrecision(currentDate: string, nextPrecision: EntryDatePrecision): string {
  const d = currentDate.trim()
  if (nextPrecision === 'pending') return '待定'
  if (nextPrecision === 'month') {
    if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(d)) return d
    if (/^\d{4}-(?:0[1-9]|1[0-2])-\d{2}$/.test(d)) return d.slice(0, 7)
    return ''
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : ''
}

export function isValidEntryDate(date: string): boolean {
  const d = date.trim()
  if (!d) return false
  if (d === '待定') return true
  if (/^\d{4}$/.test(d)) return !d.startsWith('0000')
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(d)) return !d.startsWith('0000')
  if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !d.startsWith('0000')) {
    const parsed = new Date(`${d}T00:00:00Z`)
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === d
  }
  return false
}

export function isFutureEntryDate(date: string, today: string): boolean {
  const d = date.trim()
  if (!d || d === '待定' || !isValidEntryDate(d)) return false
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d > today
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(d)) return d > today.slice(0, 7)
  if (/^\d{4}$/.test(d)) return d > today.slice(0, 4)
  return false
}

export function isUnoccurredText(text: string): boolean {
  return !isFactEntry({ text })
}

export function canSaveComposer(text: string, date: string): boolean {
  return hasMeaningfulText(text) && isValidEntryDate(date)
}

export function mergeInferredFields(params: {
  object: string
  action: string
  tags: string[]
  touched: { tags: boolean; object: boolean; action: boolean }
  inferred: InferredFields
  isEditing: boolean
  enabled: boolean
  isUnoccurred: boolean
}): { object: string; action: string; tags: string[] } {
  const { object, action, tags, touched, inferred, isEditing, enabled, isUnoccurred } = params
  const cleanObject = object.trim()
  const cleanAction = action.trim()
  if (isEditing || !enabled) {
    return { object: cleanObject, action: cleanAction, tags }
  }
  const nextTags = !touched.tags && !tags.length && inferred.tags.length ? inferred.tags : tags
  if (isUnoccurred) {
    return { object: cleanObject, action: cleanAction, tags: nextTags }
  }
  const nextObject = !touched.object && !cleanObject && inferred.object ? inferred.object.trim() : cleanObject
  const inferredAction = inferred.action?.trim() || ''
  const nextAction = !touched.action && !cleanAction && inferredAction ? inferredAction : cleanAction
  return { object: nextObject, action: nextAction, tags: nextTags }
}

// A transfer never rewrites the due date of a retained plan.
export function detachPlanEntry(plan: Plan, id: string): Plan {
  return {
    ...plan,
    source: plan.source === id ? undefined : plan.source,
    completed: plan.completed?.filter((item) => item !== id),
  }
}

export function transferSummary(plan: Plan, entry: Entry, entries: Entry[], mode: PlanMoveMode) {
  if (mode === 'cancel') return '取消计划和后续提醒，其他原文保留。'
  const moving = mode === 'move'
  const before = computeIntervalSummary(plan, entries)
  const after = computeIntervalSummary(moving ? plan : detachPlanEntry(plan, entry.id),
    moving ? [entry] : entries)
  const date = entry.date
  const change = plan.completed?.includes(entry.id)
    ? moving ? date + ' 的完成记录随计划移入，其他历史不随迁。' : '解除 ' + date + ' 的完成关联。'
    : moving ? '仅这条依据随计划移入。' : '解除原文关联。'
  const latest = after.latest ? '最近依据 ' + after.latest.date : '不再显示历史依据'
  const interval = (days: number | null) => days === null ? '暂无' : days + ' 天'
  const difference = before.days !== after.days
    ? '，间隔由' + interval(before.days) + '变为' + interval(after.days)
    : after.days !== null ? '，间隔仍为 ' + interval(after.days) : ''
  return change + latest + difference + '。' +
    (plan.done ? '计划仍为已完成。' : '下次到期仍为 ' + plan.due + '。')
}

export function getEditDatePlanImpacts(params: {
  editing: Entry
  nextDate: string
  nextText: string
  nextPending: boolean
  plans: Plan[]
  entries: Entry[]
}): EditDatePlanImpact[] {
  const { editing, nextDate, nextText, nextPending, plans, entries } = params
  const cleanDate = nextDate.trim()
  const linked = plans.filter((p) => p.source === editing.id || p.completed?.includes(editing.id))
  const simulatedEntries = entries.map((item) =>
    item.id === editing.id ? { ...item, date: cleanDate, text: nextText, pending: nextPending,
      factBlocked: item.text === nextText && item.factBlocked } : item,
  )

  return linked.map((plan) => {
    const isCompleted = Boolean(plan.completed?.includes(editing.id))
    const role: 'completed' | 'source' = isCompleted ? 'completed' : 'source'
    const isRollingCompleted = isCompleted && plan.mode === '滚动'
    const periodLabel =
      plan.mode === '一次'
        ? '一次到期'
        : plan.mode === '固定'
          ? `固定周期 · 每 ${plan.n} ${plan.unit}（当期 ${plan.due}）`
          : `滚动周期 · 每 ${plan.n} ${plan.unit}（当前到期 ${plan.due}）`

    const beforeInterval = computeIntervalSummary(plan, entries)
    const afterInterval = computeIntervalSummary(plan, simulatedEntries)

    let blockedReason: string | undefined
    let computedNextDue = plan.due
    let affectsLatestDue = false
    let note: string | undefined

    if (isRollingCompleted) {
      if (cleanDate.length !== 10 || !isValidEntryDate(cleanDate)) {
        blockedReason = '滚动计划的完成记录须保留具体日（YYYY-MM-DD），不能改为仅年月或待定。'
      } else if (nextPending) {
        blockedReason = '修改后的日期或正文属于未来/未发生状态，不能作为滚动计划的完成依据。'
      } else {
        const completionDates = simulatedEntries
          .filter((item) => plan.completed?.includes(item.id) && item.date.length === 10 && isFactEntry(item))
          .map((item) => item.date)
          .sort()
        const latest = completionDates.at(-1)
        const prevLatest = entries
          .filter((item) => plan.completed?.includes(item.id) && item.date.length === 10 && isFactEntry(item))
          .map((item) => item.date)
          .sort()
          .at(-1)
        if (latest) {
          computedNextDue = computeNextDue(plan, latest)
          affectsLatestDue = computedNextDue !== plan.due || latest !== prevLatest
          if (!affectsLatestDue && editing.date !== latest) {
            note = '修改的是早期完成记录，不影响当前最新到期日。'
          }
        }
      }
    } else if (plan.mode === '固定') {
      note = isCompleted
        ? '固定周期按原定锚点推算，修改完成日不移动后续到期日。'
        : '此记录为计划依据原文，修改日期不会自动移动现有锚点或到期日。'
    } else if (plan.mode === '一次') {
      note = '一次到期计划的到期日不会随记录日期自动改变。'
    } else {
      note = '此记录仅作为计划依据原文，不会自动重算当前到期日。'
    }

    const fallbackInterval = (days: number | null) =>
      plan.mode === '一次'
        ? '不适用（一次到期）'
        : days !== null
          ? `设定 ${plan.n} ${plan.unit} · 间隔 ${days} 天`
          : '完成记录不足两条，暂无间隔'

    const prevDays =
      beforeInterval.days ??
      (isRollingCompleted && beforeInterval.records.length >= 2
        ? diffDays(beforeInterval.records[0].date, beforeInterval.records[1].date)
        : null)
    const nextDays = afterInterval.days

    return {
      planId: plan.id,
      title: plan.title,
      mode: plan.mode,
      role,
      isRollingCompleted,
      periodLabel,
      previousDue: plan.due,
      nextDue: computedNextDue,
      previousIntervalDays: prevDays,
      nextIntervalDays: nextDays,
      previousIntervalLabel: fallbackInterval(prevDays),
      nextIntervalLabel: blockedReason ? '无法计算' : fallbackInterval(nextDays),
      affectsLatestDue,
      blockedReason,
      note,
    }
  })
}

export function hasManualMetadata(entry: Partial<ComposerEntry>): boolean {
  return Boolean(
    (entry.icon && isMotif(entry.icon)) ||
      entry.important ||
      entry.tags?.length ||
      entry.object?.trim() ||
      entry.action?.trim() ||
      entry.draftRemind ||
      entry.draftChain,
  )
}

export function isEmptyLegacyDraft(draft: Partial<ComposerEntry> | undefined): boolean {
  if (!draft) return false
  return !hasMeaningfulText(draft.text || '') && !hasManualMetadata(draft) && !draft.source
}

export function composerTargetsPrivate(e: Pick<Entry, 'private' | 'draftPrivate'>): boolean {
  return e.draftPrivate ?? Boolean(e.private)
}

export function createComposerSnapshot(
  e: Pick<ComposerEntry, 'text' | 'date' | 'object' | 'action' | 'important' | 'private' | 'draftPrivate' | 'icon'>,
  tagsRaw: string,
  chain: string,
  remind: boolean,
  precision?: EntryDatePrecision,
): ComposerSnapshot {
  const cleanDate = e.date.trim()
  return {
    text: normalizeTextForCompare(e.text),
    date: cleanDate,
    precision: precision ?? getDatePrecision(cleanDate),
    tags: parseTags(tagsRaw),
    object: e.object.trim(),
    action: e.action.trim(),
    important: Boolean(e.important),
    targetPrivate: composerTargetsPrivate(e),
    icon: e.icon && isMotif(e.icon) ? e.icon : undefined,
    chain: chain.trim(),
    remind: Boolean(remind),
  }
}

export function isSnapshotDirty(a: ComposerSnapshot, b: ComposerSnapshot): boolean {
  return (
    a.text !== b.text ||
    a.date !== b.date ||
    a.precision !== b.precision ||
    a.object !== b.object ||
    a.action !== b.action ||
    a.important !== b.important ||
    a.targetPrivate !== b.targetPrivate ||
    a.icon !== b.icon ||
    a.chain !== b.chain ||
    a.remind !== b.remind ||
    a.tags.length !== b.tags.length ||
    a.tags.some((tag, i) => tag !== b.tags[i])
  )
}

export function getLeaveAction(params: {
  mode: 'new' | 'draft' | 'edit'
  dirty: boolean
  hasText: boolean
}): LeaveAction {
  const { mode, dirty, hasText } = params
  if (!dirty) return 'close'
  if (mode === 'edit') return 'confirm-discard-edit'
  if (!hasText) return mode === 'draft' ? 'confirm-delete-draft' : 'confirm-discard-attrs'
  return 'confirm-draft-or-discard'
}

export function buildDraftPayload(
  e: ComposerEntry,
  tagsRaw: string,
  chain: string,
  remind: boolean,
): ComposerEntry {
  const next: ComposerEntry = {
    ...e,
    text: e.text.trim(),
    date: e.date.trim(),
    tags: parseTags(tagsRaw),
    object: e.object.trim(),
    action: e.action.trim(),
    icon: e.icon && isMotif(e.icon) ? e.icon : undefined,
    draftChain: chain.trim() || undefined,
    draftRemind: remind || undefined,
  }
  if (!next.draftChain) delete next.draftChain
  if (!next.draftRemind) delete next.draftRemind
  if (!next.icon) delete next.icon
  return next
}

export function prepareComposerSave(e: ComposerEntry, chain: string, remind: boolean) {
  const { draftPrivate, draftChain, draftRemind, ...entry } = e
  const isPrivate = composerTargetsPrivate(e)
  const changed = isPrivate !== Boolean(entry.private)
  return {
    entry: { ...entry, private: isPrivate, source: changed ? undefined : entry.source },
    chain: changed ? '' : chain,
    remind: !changed && remind,
  }
}

export function formatEntryDateLabel(date: string, today: string): string {
  const d = date.trim()
  if (!d) return '选择日期'
  if (d === today) return `今天 · ${today}`
  if (d === '待定') return '年份待定'
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(d)) return `${d} · 日期未定`
  if (/^\d{4}$/.test(d)) return `${d} · 仅年份`
  return d
}

export function resolveDetailMotif(
  e: Pick<Entry, 'text' | 'tags'> & { icon?: Motif },
  memory: boolean,
): Motif {
  if (e.icon && isMotif(e.icon)) return e.icon
  return memory ? 'camera' : kind(e)
}

export function buildOcrProgressSignature(input: {
  image: string | null
  headerYear: number | null
  items: Array<{
    id: string
    text: string
    date: string
    precision: string
    dateConfirmed: boolean
    visibility: string | null
    object: string
    action: string
    tagsText: string
    status: string
    allowDuplicate?: boolean
  }>
}): string {
  return JSON.stringify({
    imageLen: input.image?.length ?? 0,
    imageTail: input.image ? input.image.slice(-24) : '',
    headerYear: input.headerYear,
    items: input.items.map((it) => [
      it.id,
      it.text,
      it.date,
      it.precision,
      it.dateConfirmed,
      it.visibility,
      it.object,
      it.action,
      it.tagsText,
      it.status,
      Boolean(it.allowDuplicate),
    ]),
  })
}

export function getOcrExitAction(params: { isBusy: boolean; hasUnsavedProgress: boolean }): OcrExitAction {
  if (params.isBusy) return 'blocked-busy'
  if (params.hasUnsavedProgress) return 'confirm'
  return 'close'
}

export function canProbePrivateDuplicate(params: {
  vaultUnlocked: boolean
  journalUnlocked: boolean
}): boolean {
  return Boolean(params.vaultUnlocked || params.journalUnlocked)
}

export function findDuplicateInScopedEntries(
  item: { text: string; date: string; precision: string; visibility: 'ordinary' | 'private' | null },
  entries: Entry[],
  isSimilar: (a: string, b: string) => boolean,
): OcrDuplicateMatch | undefined {
  if (item.visibility === null) return undefined
  const pending = item.precision === 'pending' || item.date === '待定' || !item.date
  const wantPrivate = item.visibility === 'private'
  const scoped = entries.filter((entry) =>
    Boolean(entry.private) === wantPrivate && (pending ? !entry.date || entry.date === '待定' : entry.date === item.date),
  )
  const normItem = item.text.replace(/[\s\u3000]+/g, '')
  if (!normItem) return undefined
  const exact = scoped.find((entry) => entry.text.replace(/[\s\u3000]+/g, '') === normItem)
  if (exact) return { kind: 'exact', entry: exact }
  // 待定只说明日期缺失，不能据此判断同日或相似。
  if (pending) return undefined
  const similar = scoped.find((entry) => isSimilar(entry.text, item.text))
  if (similar) return { kind: 'similar', entry: similar }
  if (scoped.length > 0) return { kind: 'same-day', entry: scoped[0] }
  return undefined
}

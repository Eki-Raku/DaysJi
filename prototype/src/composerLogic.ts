import type { Entry } from './types'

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
}

export type PlanMoveMode = 'move' | 'detach' | 'cancel'

export type ComposerEntry = Entry & {
  icon?: Motif
  draftRemind?: boolean
  draftChain?: string
}

export type ComposerSnapshot = {
  text: string
  date: string
  tags: string[]
  object: string
  action: string
  important: boolean
  private: boolean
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

export function isMotif(value: unknown): value is Motif {
  return typeof value === 'string' && (motifs as readonly string[]).includes(value)
}

export function autoKind(input: Pick<Entry, 'text' | 'tags'>): Motif {
  const t = (input.tags || []).join('') + (input.text || '')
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

export function canSaveComposer(text: string, date: string): boolean {
  return hasMeaningfulText(text) && isValidEntryDate(date)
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

export function createComposerSnapshot(
  e: Pick<ComposerEntry, 'text' | 'date' | 'object' | 'action' | 'important' | 'private' | 'icon'>,
  tagsRaw: string,
  chain: string,
  remind: boolean,
): ComposerSnapshot {
  return {
    text: normalizeTextForCompare(e.text),
    date: e.date.trim(),
    tags: parseTags(tagsRaw),
    object: e.object.trim(),
    action: e.action.trim(),
    important: Boolean(e.important),
    private: Boolean(e.private),
    icon: e.icon && isMotif(e.icon) ? e.icon : undefined,
    chain: chain.trim(),
    remind: Boolean(remind),
  }
}

export function isSnapshotDirty(a: ComposerSnapshot, b: ComposerSnapshot): boolean {
  return (
    a.text !== b.text ||
    a.date !== b.date ||
    a.object !== b.object ||
    a.action !== b.action ||
    a.important !== b.important ||
    a.private !== b.private ||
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

export function formatEntryDateLabel(date: string, today: string): string {
  const d = date.trim()
  if (!d) return '选择日期'
  if (d === today) return `今天 · ${today}`
  return d
}

export function resolveDetailMotif(
  e: Pick<Entry, 'text' | 'tags'> & { icon?: Motif },
  memory: boolean,
): Motif {
  if (e.icon && isMotif(e.icon)) return e.icon
  return memory ? 'camera' : kind(e)
}

import { parseTags, type DatePrecision, type RiskFlag } from './ocrParse.ts'
import type { NormalizedBox, RawBox } from './ocrGeometry'
import type { Entry } from './types'

type ItemStatus = 'pending' | 'saved' | 'skipped'
type VisibilityChoice = 'ordinary' | 'private' | null
export type DraftItem = {
  id: string
  lineRefs: number[]
  manualBox?: NormalizedBox | null
  text: string
  date: string // YYYY-MM-DD | YYYY-MM | 待定
  precision: DatePrecision
  riskReason?: string
  riskFlags?: RiskFlag[]
  dateConfirmed: boolean
  visibility: VisibilityChoice
  object: string
  action: string
  tagsText: string
  status: ItemStatus
  allowDuplicate?: boolean
}

export type MemorySession = {
  image: string | null
  originalImage: string | null
  sourceLines: string[]
  rawBoxes: (RawBox | null)[]
  headerYear: number | null
  items: DraftItem[]
  savedEntryIds: string[]
  savedFingerprints: string[]
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const parts = crypto.getRandomValues(new Uint32Array(4))
  return Array.from(parts, (part) => part.toString(16).padStart(8, '0')).join('')
}

export function createSampleDraft(): DraftItem[] {
  return [
    {
      id: newId(),
      lineRefs: [1],
      text: '看房；河畔路两室采光不错',
      date: '2019-03-16',
      precision: 'day',
      riskReason: '年份借用页眉 2019，含多件事，建议核对或拆分',
      riskFlags: ['borrowed-year', 'multi-clause'],
      dateConfirmed: false,
      visibility: 'ordinary',
      object: '河畔路房子',
      action: '看房',
      tagsText: '住房',
      status: 'pending',
    },
    {
      id: newId(),
      lineRefs: [2],
      text: '签约，准备下月搬家',
      date: '2019-04-20',
      precision: 'day',
      riskReason: '年份借用页眉 2019，请核对日期',
      riskFlags: ['borrowed-year'],
      dateConfirmed: false,
      visibility: 'ordinary',
      object: '河畔路房子',
      action: '签约',
      tagsText: '住房',
      status: 'pending',
    },
    {
      id: newId(),
      lineRefs: [3],
      text: '体检复查甲状腺，指标正常',
      date: '待定',
      precision: 'pending',
      riskReason: '未识别到日期，已设为待定',
      riskFlags: ['missing-date'],
      dateConfirmed: false,
      visibility: 'private',
      object: '我',
      action: '体检',
      tagsText: '健康',
      status: 'pending',
    },
  ]
}

// Preview and persistence must use exactly the same text, tags, date and scope.
export function draftEntry(item: DraftItem, installed: boolean): Entry {
  return {
    id: item.id,
    date: item.precision === 'pending' ? '待定' : item.date,
    time: '',
    text: item.text.trim(),
    tags: parseTags(item.tagsText),
    object: item.object.trim(),
    action: item.action.trim(),
    private: item.visibility === 'private' ? true : undefined,
    source: installed ? '纸页识别' : '纸页校对样例',
  }
}

export function createBlankDraft(manualBox?: NormalizedBox | null): DraftItem {
  return {
    id: newId(),
    lineRefs: [],
    manualBox: manualBox ?? null,
    text: '',
    date: '待定',
    precision: 'pending',
    riskReason: manualBox ? '请核对日期、文字并选择范围' : '请填写日期、文字并选择范围',
    riskFlags: ['missing-date'],
    dateConfirmed: false,
    visibility: null,
    object: '',
    action: '',
    tagsText: '',
    status: 'pending',
  }
}

export function cloneSession(session: MemorySession): MemorySession {
  return {
    image: session.image,
    originalImage: session.originalImage,
    sourceLines: [...session.sourceLines],
    rawBoxes: session.rawBoxes.map((b) => (b ? { ...b } : null)),
    headerYear: session.headerYear,
    items: session.items.map((item) => ({
      ...item,
      lineRefs: [...item.lineRefs],
      manualBox: item.manualBox ? { ...item.manualBox } : null,
      riskFlags: item.riskFlags ? [...item.riskFlags] : undefined,
    })),
    savedEntryIds: [...session.savedEntryIds],
    savedFingerprints: [...session.savedFingerprints],
  }
}

export function reviewDisclosure(hidden: boolean, personal?: boolean, cloud?: boolean) {
  if (hidden) return '私密记录只保存在本机，不参与 AI 整理。'
  if (!personal && !cloud) return ''
  return '已开启' + (personal ? '个人渠道' : '云端') + ' AI。保存后将发送普通记录的文字进行整理，不附原图。'
}

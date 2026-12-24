export type Entry = {
  icon?: import('./Spot').Motif
  draftRemind?: boolean
  draftChain?: string
  /** Save destination override for a draft. `private` still identifies its storage partition. */
  draftPrivate?: boolean
  writtenAt?: string
  aiReferenceDate?: string
  /** Non-enumerable eligibility flag on read-only views. Never synchronized. */
  readonly factBlocked?: boolean
  periods?: Record<string, { selected?: boolean; title?: string }>
  ignored?: boolean
  id: string
  date: string
  time: string
  text: string
  tags: string[]
  object: string
  action: string
  important?: boolean
  hidden?: boolean
  private?: boolean
  title?: string
  source?: string
  pending?: boolean
}
export type Chain = {
  id: string
  name: string
  ids: string[]
  manual?: boolean
  frozen?: boolean
  hidden?: boolean
  private?: boolean
}
export type Unit = '天' | '周' | '个月' | '年'
export type Plan = {
  id: string
  title: string
  due: string
  mode: '一次' | '固定' | '滚动'
  n: number
  unit: Unit
  anchor: string
  occurrence?: string
  source?: string
  object: string
  action: string
  private?: boolean
  done?: boolean
  snooze?: string
  completed?: string[]
  advance?: number
  clock?: string
}
export type ReviewCover = {
  id: string
  kind: 'period' | 'chain'
  target: string
  icon: import('./Spot').Motif | null
  private?: true
}
export type Data = { entries: Entry[]; plans: Plan[]; chains: Chain[]; reviewCovers?: ReviewCover[] }

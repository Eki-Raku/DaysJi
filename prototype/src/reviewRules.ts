import type { Data, Entry, ReviewCover } from './types'
import { isMotif } from './composerLogic.ts'
import { factClauses, inferAction, isFactEntry, isGeneratedCompletion, isIsoDay } from './planRules'
export const isMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
export const entryMonth = (entry: Entry) =>
  isMonth(entry.date) || isIsoDay(entry.date) ? entry.date.slice(0, 7) : ''
export function reviewable(entry: Entry, date: string, vault: boolean) {
  return (
    !!entry.private === vault &&
    !entry.hidden &&
    entry.date <= date &&
    !!entryMonth(entry) &&
    isFactEntry(entry)
  )
}

export function reviewCover(
  data: Data,
  kind: ReviewCover['kind'],
  target: string,
  vault: boolean,
) {
  return data.reviewCovers?.find(
    (cover) => cover.kind === kind && cover.target === target && !!cover.private === vault,
  )
}

export function reviewCoverIcon(cover?: ReviewCover) {
  return isMotif(cover?.icon) ? cover.icon : undefined
}

export function saveReviewCover(data: Data, cover: ReviewCover, expected: ReviewCover['icon']): Data {
  const vault = !!cover.private
  const previous = reviewCover(data, cover.kind, cover.target, vault)
  if ((reviewCoverIcon(previous) ?? null) !== expected)
    throw Error('封面图标已更新，请重新选择')
  if (
    cover.kind === 'chain' &&
    !data.chains.some(
      (chain) => chain.id === cover.target && !!chain.private === vault && !chain.hidden && !chain.frozen,
    )
  )
    throw Error('事件链已更新')
  if (cover.icon === expected) return data
  return {
    ...data,
    reviewCovers: [...(data.reviewCovers ?? []).filter((item) => item !== previous), cover],
  }
}

export function milestone(entry: Entry): string {
  if (!isFactEntry(entry)) return ''
  if (isGeneratedCompletion(entry)) return '完成节点'
  const text = factClauses(entry.text).join('，')
  const action = inferAction(text)
  if (
    /装好|完成了|竣工|顺利交付|修好了/.test(text) || /^(换芯|安装|修漏水)$/.test(action)
  )
    return '完成节点'
  if (
    /签下|签了(?:约|合同)|签约了|搬进|住进|拿到钥匙|改为/.test(text) ||
    /^(签约|入住|搬家)$/.test(action)
  )
    return '转折节点'
  if (/去看了|看过|开始了|出发了|第一次|开工|启动/.test(text) || action === '看房')
    return '起点'
  return ''
}

// A month-only date sorts after the known days of the same month.
const newestFirst = (a: Entry, b: Entry) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time)

// Rank each partition independently. Unlocking can add highlights but must
// never displace an ordinary highlight or change a notification target.
export function visibleDigestRows(
  entries: Entry[], period: string, date: string, omitted: string[], unlocked: boolean,
) {
  const ordinary = digestRows(entries, period, date, omitted, false)
  if (!unlocked) return ordinary
  return ordinary.concat(digestRows(entries, period, date, omitted, true))
    .sort((a, b) => newestFirst(a.entry, b.entry))
}

export function digestRows(
  entries: Entry[],
  period: string,
  date: string,
  omitted: string[],
  vault: boolean,
) {
  const records = entries
    .filter(
      (entry) =>
        (entry.date === period || entry.date.startsWith(period + '-')) && reviewable(entry, date, vault),
    )
    .sort(newestFirst)
  const seen = new Set<string>()
  return records.map((entry, index) => {
    const phase = milestone(entry)
    const object = entry.object.trim()
    const phaseKey = phase + '/' + object
    const suggested = !!phase && !seen.has(phaseKey)
    const saved = entry.periods?.[period]
    const legacyOverride = !vault && omitted.includes(period + '-' + entry.id)
    const previousDefault = !!entry.important || index === 0
    const selected = saved?.selected ?? (legacyOverride ? !previousDefault : previousDefault || suggested)
    if (selected && phase) seen.add(phaseKey)
    const reason =
      saved?.selected || (legacyOverride && selected)
        ? '手动补选'
        : entry.important
          ? '重要记录'
          : suggested
            ? phase
            : '原文摘录'
    return { entry, selected, reason }
  })
}

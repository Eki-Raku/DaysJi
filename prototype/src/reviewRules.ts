import type { Entry } from './types'
import { factClauses, inferAction, isFactEntry, isGeneratedCompletion, isIsoDay } from './planRules'
export const isMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
export const entryMonth = (entry: Entry) =>
  isMonth(entry.date) || isIsoDay(entry.date) ? entry.date.slice(0, 7) : ''
export function reviewable(entry: Entry, date: string, vault: boolean) {
  return (
    !!entry.private === vault &&
    !entry.hidden &&
    isFactEntry(entry) &&
    !!entryMonth(entry) &&
    entry.date <= date
  )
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
        reviewable(entry, date, vault) && (entry.date === period || entry.date.startsWith(period + '-')),
    )
    .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time))
  const seen = new Set<string>()
  return records.map((entry, index) => {
    const phase = milestone(entry)
    const object = entry.object.trim()
    const phaseKey = phase + '/' + object
    const suggested = !!phase && !seen.has(phaseKey)
    if (phase) seen.add(phaseKey)
    const saved = entry.periods?.[period]
    const legacyOverride = !vault && omitted.includes(period + '-' + entry.id)
    const previousDefault = !!entry.important || index === 0
    const selected = saved?.selected ?? (legacyOverride ? !previousDefault : previousDefault || suggested)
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

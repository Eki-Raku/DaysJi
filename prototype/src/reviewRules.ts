import type { Entry } from './types'
import { isFactEntry, isIsoDay } from './planRules'
export const isMonth = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
export const entryMonth = (entry: Entry) =>
  isMonth(entry.date) || isIsoDay(entry.date) ? entry.date.slice(0, 7) : ''
export function reviewable(entry: Entry, date: string, vault: boolean) {
  return (
    !!entry.private === vault &&
    !entry.hidden &&
    isFactEntry(entry) &&
    !/(?:未能|没(?:有|能)?)(?:去看|看房|入住|装好|搬进|交付)|取消(?:签约|安装|搬家|看房)/.test(entry.text) &&
    !!entryMonth(entry) &&
    entry.date <= date
  )
}

export function milestone(entry: Entry): string {
  if (/失败|延期|推迟|告吹/.test(entry.text)) return ''
  if (
    /装好|安装好了|完成了|竣工|顺利交付|修好了|换了(?:滤)?芯/.test(entry.text) ||
    /^(完成|完工|交付|换芯)$/.test(entry.action)
  )
    return '完成节点'
  if (
    /签下|签了(?:约|合同)|签约了|搬进|住进|拿到钥匙|改为/.test(entry.text) ||
    /^(签约|交接|入住|搬家)$/.test(entry.action)
  )
    return '转折节点'
  if (/去看了|看过|开始了|出发了|第一次/.test(entry.text) || /^(看房|启动|开工)$/.test(entry.action))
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

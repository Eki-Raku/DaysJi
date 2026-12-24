export type DatePrecision = 'day' | 'month' | 'pending'

export type RiskFlag =
  | 'borrowed-year'
  | 'multiline'
  | 'correction'
  | 'suspect-date'
  | 'multi-clause'
  | 'missing-date'

export type ParsedOcrItem = {
  lineRefs: number[]
  rawDate?: string
  text: string
  date: string // YYYY-MM-DD | YYYY-MM | 待定
  precision: DatePrecision
  riskReason: string
  riskFlags: RiskFlag[]
  borrowedYearFrom?: string
}

export type ParseOcrResult = {
  headerYear: number | null
  items: ParsedOcrItem[]
}

const FULL_WIDTH_MAP: Record<string, string> = {
  '０': '0',
  '１': '1',
  '２': '2',
  '３': '3',
  '４': '4',
  '５': '5',
  '６': '6',
  '７': '7',
  '８': '8',
  '９': '9',
  '／': '/',
  '－': '-',
  '–': '-',
  '—': '-',
  '．': '.',
  '：': ':',
  '？': '?',
}

function normalizeForMatch(raw: string): string {
  return raw.replace(/[０-９／－–—．：？]/g, (ch) => FULL_WIDTH_MAP[ch] ?? ch)
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false
  if (year < 1900 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const d = new Date(Date.UTC(year, month - 1, day))
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
}

export function isDateValid(date: string, precision: DatePrecision): boolean {
  if (precision === 'pending') return date === '待定'
  if (precision === 'month') {
    const m = /^(\d{4})-(\d{2})$/.exec(date)
    if (!m) return false
    const y = Number(m[1])
    const mo = Number(m[2])
    return y >= 1900 && y <= 2099 && mo >= 1 && mo <= 12
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return false
  return isValidCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))
}

export function formatDateLabel(date: string, precision: DatePrecision): string {
  if (precision === 'pending' || date === '待定') return '待定（年份待定）'
  if (precision === 'month') return `${date || '未选年月'}（日期未定）`
  return date || '未选日期'
}

export function formatLineRefs(lineRefs: number[]): string {
  if (lineRefs.length === 0) return '手动录入'
  const sorted = Array.from(new Set(lineRefs)).sort((a, b) => a - b)
  if (sorted.length === 1) return `第 ${sorted[0]} 行`
  const contiguous = sorted[sorted.length - 1] - sorted[0] === sorted.length - 1
  if (contiguous) return `第 ${sorted[0]}–${sorted[sorted.length - 1]} 行`
  return `第 ${sorted.join('、')} 行`
}

export function splitTextInTwo(raw: string): [string, string] | null {
  const text = raw.trim()
  if (text.length < 4) return null
  for (const sep of ['；', ';', '\n', '。', '，', ',']) {
    const idx = text.indexOf(sep)
    if (idx > 0 && idx < text.length - 1) {
      const a = text.slice(0, idx).trim()
      const b = text.slice(idx + 1).trim()
      if (a && b) return [a, b]
    }
  }
  const mid = Math.floor(text.length / 2)
  return [text.slice(0, mid).trim(), text.slice(mid).trim()]
}

export function parseTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  )
}

function stripLeadingSeparators(s: string): string {
  return s.replace(/^[\s:：,，、\-–—·•]+/, '').trim()
}

function stripLeadingBullet(s: string): string {
  return s
    .replace(/^[•·*]\s*/, '')
    .replace(/^[-–—]\s+/, '')
    .trim()
}

const DOT_UNIT_LOOKAHEAD =
  /^(?:公里|厘米|毫米|米|元|块|毛|角|斤|克|公斤|升|毫升|度|倍|万|亿|折|岁|号楼|室|%|％|kg|g|ml|l|cm|mm|km|m|GB|MB)/i

type DateMatch =
  | {
      kind: 'full'
      raw: string
      year: number
      month: number
      day: number
      rest: string
    }
  | {
      kind: 'year-month'
      raw: string
      year: number
      month: number
      rest: string
    }
  | {
      kind: 'month-day'
      raw: string
      month: number
      day: number
      rest: string
    }
  | {
      kind: 'month-only'
      raw: string
      month: number
      rest: string
    }
  | {
      kind: 'day-only'
      raw: string
      day: number
      rest: string
    }
  | {
      kind: 'unknown-marker'
      raw: string
      rest: string
    }

function matchDatePrefix(rawLine: string): DateMatch | null {
  const cleaned = stripLeadingBullet(rawLine)
  if (!cleaned) return null
  const norm = normalizeForMatch(cleaned)

  // Helper to slice the original string right after the matched prefix
  const sliceRest = (matchLen: number) => stripLeadingSeparators(cleaned.slice(matchLen))

  // 1. Unknown / placeholder date markers like ？/？, ?/?, 待定, 日期不详
  const unknownSym = /^\?\s*\/\s*\?(?:\s*\/\s*\?)?(?=$|[\s:：,，、\-–—]|[一-龥A-Za-z0-9])/.exec(norm)
  if (unknownSym) {
    return {
      kind: 'unknown-marker',
      raw: cleaned.slice(0, unknownSym[0].length).trim(),
      rest: sliceRest(unknownSym[0].length),
    }
  }
  const unknownWord = /^(?:日期(?:待定|不详|未知)|年份待定|待定|某天)(?=$|[\s:：,，、\-–—])/.exec(norm)
  if (unknownWord) {
    return {
      kind: 'unknown-marker',
      raw: cleaned.slice(0, unknownWord[0].length).trim(),
      rest: sliceRest(unknownWord[0].length),
    }
  }

  // 2. Full date with year: 2025年3月16日 / 2025-03-16 / 2025/3/16 / 2025.3.16
  const fullCn = /^((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)(?!\d)/.exec(norm)
  if (fullCn) {
    return {
      kind: 'full',
      raw: cleaned.slice(0, fullCn[0].length).trim(),
      year: Number(fullCn[1]),
      month: Number(fullCn[2]),
      day: Number(fullCn[3]),
      rest: sliceRest(fullCn[0].length),
    }
  }

  const fullSep = /^((?:19|20)\d{2})\s*([/\-.])\s*(\d{1,2})\s*\2\s*(\d{1,2})(?!\d)/.exec(norm)
  if (fullSep) {
    return {
      kind: 'full',
      raw: cleaned.slice(0, fullSep[0].length).trim(),
      year: Number(fullSep[1]),
      month: Number(fullSep[3]),
      day: Number(fullSep[4]),
      rest: sliceRest(fullSep[0].length),
    }
  }

  // 3. Compact YYYYMMDD followed by boundary
  const compact = /^((?:19|20)\d{2})(\d{2})(\d{2})(?=$|[\s:：,，、\-–—]|[一-龥A-Za-z])/.exec(norm)
  if (compact) {
    return {
      kind: 'full',
      raw: cleaned.slice(0, compact[0].length).trim(),
      year: Number(compact[1]),
      month: Number(compact[2]),
      day: Number(compact[3]),
      rest: sliceRest(compact[0].length),
    }
  }

  // 4. Year + Month: 2025年4月 / 2025-04 / 2025/4 / 2025.04
  const ymCn = /^((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月(?!\d|份)/.exec(norm)
  if (ymCn) {
    return {
      kind: 'year-month',
      raw: cleaned.slice(0, ymCn[0].length).trim(),
      year: Number(ymCn[1]),
      month: Number(ymCn[2]),
      rest: sliceRest(ymCn[0].length),
    }
  }

  const ymSep = /^((?:19|20)\d{2})\s*([/\-.])\s*(\d{1,2})(?=$|[\s:：,，、\-–—]|[一-龥A-Za-z])/.exec(norm)
  if (ymSep) {
    const afterYm = cleaned.slice(ymSep[0].length)
    if (ymSep[2] !== '.' || !DOT_UNIT_LOOKAHEAD.test(afterYm)) {
      return {
        kind: 'year-month',
        raw: cleaned.slice(0, ymSep[0].length).trim(),
        year: Number(ymSep[1]),
        month: Number(ymSep[3]),
        rest: stripLeadingSeparators(afterYm),
      }
    }
  }

  // 5. Month + Day without year: 3月16日 / 3月16 / 3/16 / 03-16 / 3.16
  const mdCn = /^(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?(?!\d)/.exec(norm)
  if (mdCn) {
    const after = cleaned.slice(mdCn[0].length)
    // Avoid "3月1次" or "3月20元" when 日/号 is omitted
    const hasDaySuffix = /(?:日|号)\s*$/.test(mdCn[0])
    const isLikelyCount = !hasDaySuffix && /^(?:次|天|周|个|年|月|元|块|斤|件|条|本|份|人|倍|岁)/.test(after)
    if (!isLikelyCount) {
      return {
        kind: 'month-day',
        raw: cleaned.slice(0, mdCn[0].length).trim(),
        month: Number(mdCn[1]),
        day: Number(mdCn[2]),
        rest: stripLeadingSeparators(after),
      }
    }
  }

  const mdSep = /^(\d{1,2})\s*([/\-.])\s*(\d{1,2})(?!\d)/.exec(norm)
  if (mdSep) {
    const month = Number(mdSep[1])
    const day = Number(mdSep[3])
    const after = cleaned.slice(mdSep[0].length)
    // Avoid time-like, multi-segment ratios (e.g. 1/2/3), or measurement/decimal strings
    const dotUnit = mdSep[2] === '.' && DOT_UNIT_LOOKAHEAD.test(after)
    const slashUnit =
      mdSep[2] === '/' && /^(?:杯|勺|碗|个|份|斤|克|米|元|块|次|页|小时|分钟|天|周|月|年)/.test(after)
    const moreSep = /^[/\-.]\d/.test(after)
    if (!dotUnit && !slashUnit && !moreSep && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return {
        kind: 'month-day',
        raw: cleaned.slice(0, mdSep[0].length).trim(),
        month,
        day,
        rest: stripLeadingSeparators(after),
      }
    }
  }

  // 6. Month only without year: 4月 / 12月
  const mOnly = /^(\d{1,2})\s*月(?!\d|份)/.exec(norm)
  if (mOnly) {
    const month = Number(mOnly[1])
    if (month >= 1 && month <= 12) {
      return {
        kind: 'month-only',
        raw: cleaned.slice(0, mOnly[0].length).trim(),
        month,
        rest: sliceRest(mOnly[0].length),
      }
    }
  }

  // 7. Day only: 16日 / 16号
  const dOnly = /^(\d{1,2})\s*(?:日|号)(?!\d)/.exec(norm)
  if (dOnly) {
    const day = Number(dOnly[1])
    if (day >= 1 && day <= 31) {
      return {
        kind: 'day-only',
        raw: cleaned.slice(0, dOnly[0].length).trim(),
        day,
        rest: sliceRest(dOnly[0].length),
      }
    }
  }

  return null
}

function matchYearHeader(rawLine: string): { year: number; label: string } | null {
  const trimmed = rawLine.trim()
  if (!trimmed || trimmed.length > 18) return null
  const norm = normalizeForMatch(trimmed)
  // Standalone year header like "2025", "2025年", "— 2025 —", "2025年笔记", "页眉：2025"
  const m =
    /^(?:页眉[:：\s]*)?[-–—•·\s【\[(（]*((?:19|20)\d{2})\s*(?:年(?:度)?(?:笔记|日记|记录|手账|备忘|台账)?)?[-–—•·\s】\])）]*$/.exec(
      norm,
    )
  if (!m) return null
  const year = Number(m[1])
  if (year < 1900 || year > 2099) return null
  return { year, label: `页眉「${year}」` }
}

function appendMultiClauseHint(reason: string, text: string, flags: RiskFlag[]): string {
  let next = reason
  if (/[；;]/.test(text)) {
    const parts = text
      .split(/[；;]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (parts.length >= 2) {
      if (!flags.includes('multi-clause')) flags.push('multi-clause')
      next = `${next}，且含多件事建议核对或拆分`
    }
  }
  if (hasCorrectionMarker(text)) {
    if (!flags.includes('correction')) flags.push('correction')
    next = `${next}，含疑似涂改或不清字迹请对照原图`
  }
  return next
}

function hasCorrectionMarker(text: string): boolean {
  return /~~|□□|□{2,}|看不清|涂改|划掉|改写|字迹不清|\[[^\]]*不?清[^\]]*\]|\?{2,}|？{2,}|[?？]\s*[/／]\s*[?？]|\b(?:xxx|XXX|\?\?)\b/.test(
    text,
  )
}

function looksLikeSuspectDatePrefix(raw: string): boolean {
  const norm = normalizeForMatch(stripLeadingBullet(raw))
  // 如 13/12、03/32、2019/13/01 等超出范围的疑似日期
  if (/^(?:19|20)\d{2}\s*[/\-.]\s*(?:1[3-9]|00|[2-9]\d)\s*[/\-.]\s*\d{1,2}/.test(norm)) return true
  if (/^(?:1[3-9]|00)\s*[/\-.]\s*(?:0?[1-9]|[12]\d|3[01])(?=$|[\s:：,，、一-龥A-Za-z])/.test(norm))
    return true
  if (/^(?:0?[1-9]|1[0-2])\s*[/\-.]\s*(?:3[2-9]|[4-9]\d|00)(?=$|[\s:：,，、一-龥A-Za-z])/.test(norm))
    return true
  if (
    /^(?:大约|大概|疑似|约|可能是?)\s*(?:(?:\d{2,4}\s*年)?\s*\d{1,2}\s*月|\d{1,2}\s*[/\-.]\s*\d{1,2})/.test(
      norm,
    )
  )
    return true
  return false
}

export function getRiskFlagLabel(flag: string): string {
  switch (flag) {
    case 'borrowed-year':
      return '借用页眉年份'
    case 'multiline':
      return '跨行拼接'
    case 'correction':
      return '疑似涂改'
    case 'suspect-date':
      return '疑似日期'
    case 'multi-clause':
      return '含多件事'
    case 'missing-date':
      return '缺少年份'
    default:
      return ''
  }
}

/**
 * 将 OCR 识别的原始文本行解析为待校对条目。
 *
 * 核心规则：
 * - 绝不使用今天或拍摄日期补齐缺失的年份。
 * - 仅在当前页存在页眉年份或上文明确年份时借用，且一律标记待人工确认并写明依据。
 * - 无法推断出合法日期或缺少关键信息时，保留为「待定」（年份待定）。
 */
export function parseOcrLines(lines: string[]): ParseOcrResult {
  let headerYear: number | null = null
  let contextYear: number | null = null
  let contextMonth: number | null = null
  let contextLabel: string | null = null
  let lastMonthInContext: number | null = null

  const items: ParsedOcrItem[] = []
  let pendingAnchor: Omit<ParsedOcrItem, 'text'> | null = null
  let listAnchor: Omit<ParsedOcrItem, 'text'> | null = null

  const pushItem = (item: ParsedOcrItem) => {
    item.riskReason = appendMultiClauseHint(item.riskReason, item.text, item.riskFlags)
    items.push(item)
  }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const raw = lines[i]?.trim() ?? ''
    if (!raw) continue

    // Preserve the original in sourceLines. Only unambiguous list markers
    // start new records. A decimal, a date, or a wrapped sentence stays intact.
    const marker =
      /^(?:[•●▪]|[-*]\s+|[（(]\d{1,2}[)）]|\d{1,2}(?:[、)）]|[.．](?!\s*[0-9０-９])))\s*(?=\S)/u.exec(raw)
    const body = marker ? raw.slice(marker[0].length) : raw
    const heading = /^(?:date|日期)\s*[:：]\s*(.*)$/i.exec(body)
    if (heading && !heading[1]) {
      pendingAnchor = listAnchor = null
      continue
    }

    // 1. Check standalone year header (e.g., "2025" / "2025年" / "页眉：2025")
    const yearHeader = matchYearHeader(heading?.[1] ?? body)
    if (yearHeader) {
      if (headerYear === null) headerYear = yearHeader.year
      contextYear = yearHeader.year
      contextMonth = null
      lastMonthInContext = null
      contextLabel = yearHeader.label
      pendingAnchor = listAnchor = null
      continue
    }

    // 2. Check date prefix
    const dm = matchDatePrefix(heading?.[1] ?? body)

    if (dm) {
      listAnchor = null
      let date = '待定'
      let precision: DatePrecision = 'pending'
      let riskReason = '请核对日期与文字'
      let borrowedYearFrom: string | undefined
      const riskFlags: RiskFlag[] = []

      if (dm.kind === 'full') {
        if (isValidCalendarDate(dm.year, dm.month, dm.day)) {
          date = `${dm.year}-${pad2(dm.month)}-${pad2(dm.day)}`
          precision = 'day'
          riskReason = '请核对识别到的日期与文字'
          contextYear = dm.year
          contextMonth = dm.month
          lastMonthInContext = dm.month
          contextLabel = `上文「${dm.year}」`
        } else {
          date = '待定'
          precision = 'pending'
          riskFlags.push('suspect-date')
          riskReason = `识别到的日期「${dm.raw}」无效，已设为「待定」，请手动核对`
        }
      } else if (dm.kind === 'year-month') {
        if (dm.month >= 1 && dm.month <= 12) {
          date = `${dm.year}-${pad2(dm.month)}`
          precision = 'month'
          riskReason = '仅识别到年月（日期未定），请核对'
          contextYear = dm.year
          contextMonth = dm.month
          lastMonthInContext = dm.month
          contextLabel = `页眉「${dm.year}年${dm.month}月」`
          if (headerYear === null && !dm.rest) headerYear = dm.year
        } else {
          date = '待定'
          precision = 'pending'
          riskFlags.push('suspect-date')
          riskReason = `识别到的年月「${dm.raw}」无效，已设为「待定」，请手动核对`
        }
      } else if (dm.kind === 'month-day') {
        if (contextYear !== null && contextLabel !== null) {
          if (isValidCalendarDate(contextYear, dm.month, dm.day)) {
            date = `${contextYear}-${pad2(dm.month)}-${pad2(dm.day)}`
            precision = 'day'
            borrowedYearFrom = contextLabel
            riskFlags.push('borrowed-year')
            const crossYearNote =
              lastMonthInContext !== null && dm.month < lastMonthInContext - 6
                ? '（注意月份早于上文，可能已跨年）'
                : ''
            if (crossYearNote) riskFlags.push('suspect-date')
            riskReason = `年份借用${contextLabel}${crossYearNote}，请核对`
            lastMonthInContext = dm.month
          } else {
            date = '待定'
            precision = 'pending'
            riskFlags.push('suspect-date')
            riskReason = `结合${contextLabel}后「${dm.raw}」不是有效日期，已设为「待定」，请手动核对`
          }
        } else {
          date = '待定'
          precision = 'pending'
          riskFlags.push('missing-date')
          riskReason = `仅识别到「${dm.raw}」，缺少年份，已设为「待定」，勿用拍摄日补齐`
        }
      } else if (dm.kind === 'month-only') {
        if (contextYear !== null && contextLabel !== null) {
          date = `${contextYear}-${pad2(dm.month)}`
          precision = 'month'
          borrowedYearFrom = contextLabel
          riskFlags.push('borrowed-year')
          const crossYearNote =
            lastMonthInContext !== null && dm.month < lastMonthInContext - 6
              ? '（注意月份早于上文，可能已跨年）'
              : ''
          if (crossYearNote) riskFlags.push('suspect-date')
          riskReason = `年份借用${contextLabel}${crossYearNote}，仅识别到年月（日期未定），请核对`
          contextMonth = dm.month
          lastMonthInContext = dm.month
        } else {
          date = '待定'
          precision = 'pending'
          riskFlags.push('missing-date')
          riskReason = `仅识别到「${dm.raw}」，缺少年份，已设为「待定」，勿用拍摄日补齐`
        }
      } else if (dm.kind === 'day-only') {
        if (contextYear !== null && contextMonth !== null && contextLabel !== null) {
          if (isValidCalendarDate(contextYear, contextMonth, dm.day)) {
            date = `${contextYear}-${pad2(contextMonth)}-${pad2(dm.day)}`
            precision = 'day'
            borrowedYearFrom = contextLabel
            riskFlags.push('borrowed-year')
            riskReason = `年月借用${contextLabel}，请核对`
          } else {
            date = '待定'
            precision = 'pending'
            riskFlags.push('suspect-date')
            riskReason = `结合${contextLabel}后「${dm.raw}」不是有效日期，已设为「待定」，请手动核对`
          }
        } else {
          date = '待定'
          precision = 'pending'
          riskFlags.push('missing-date')
          riskReason = `仅识别到「${dm.raw}」，缺少年月，已设为「待定」，勿用拍摄日补齐`
        }
      } else {
        date = '待定'
        precision = 'pending'
        riskFlags.push('suspect-date')
        riskReason = '日期不明确，已设为「待定」，勿用拍摄日补齐'
      }

      if (!dm.rest) {
        // Standalone date line (e.g. "2025年3月" header or date heading above next line)
        pendingAnchor = {
          lineRefs: [lineNo],
          rawDate: dm.raw,
          date,
          precision,
          riskReason,
          riskFlags,
          borrowedYearFrom,
        }
        continue
      }

      pendingAnchor = null
      pushItem({
        lineRefs: [lineNo],
        rawDate: dm.raw,
        text: dm.rest,
        date,
        precision,
        riskReason,
        riskFlags,
        borrowedYearFrom,
      })
      continue
    }

    // 3. A standalone date can head a list. A dated sentence does not
    // supply a date for an unrelated list that follows it.
    if (marker) {
      if (pendingAnchor) listAnchor = pendingAnchor
      const date = listAnchor ?? {
        date: '待定',
        precision: 'pending' as const,
        riskFlags: ['missing-date'] as RiskFlag[],
        riskReason: '日期待定',
      }
      pushItem({
        ...date,
        riskFlags: [...date.riskFlags],
        lineRefs: [...(pendingAnchor?.lineRefs ?? []), lineNo],
        text: body,
      })
      pendingAnchor = null
      continue
    }
    if (pendingAnchor) {
      pushItem({
        ...pendingAnchor,
        riskFlags: [...pendingAnchor.riskFlags],
        lineRefs: [...pendingAnchor.lineRefs, lineNo],
        text: raw,
      })
      pendingAnchor = null
      continue
    }

    if (items.length > 0) {
      const prev = items[items.length - 1]
      prev.text = `${prev.text}\n${raw}`
      prev.lineRefs = [...prev.lineRefs, lineNo]
      if (!prev.riskFlags.includes('multiline')) {
        prev.riskFlags.push('multiline')
      }
      if (!prev.riskReason.includes('跨行')) {
        prev.riskReason = `${prev.riskReason}，含跨行内容请核对是否需要拆分`
      }
      if (hasCorrectionMarker(raw) && !prev.riskFlags.includes('correction')) {
        prev.riskFlags.push('correction')
        prev.riskReason = `${prev.riskReason}，含疑似涂改或不清字迹请对照原图`
      }
      continue
    }

    const suspect = looksLikeSuspectDatePrefix(raw)
    pushItem({
      lineRefs: [lineNo],
      text: raw,
      date: '待定',
      precision: 'pending',
      riskFlags: suspect ? ['suspect-date'] : ['missing-date'],
      riskReason: suspect
        ? '疑似日期格式有误或字迹不清，已设为「待定」，勿用拍摄日补齐'
        : '未识别到日期，已设为「待定」，勿用拍摄日补齐',
    })
  }

  return { headerYear, items }
}

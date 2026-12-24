import type { Digest } from './replica'
import type { Entry } from './types'

export type Provider = { id: string; name: string; base: string; key: string; model: string }
export type ProviderState = {
  items: Provider[]
  manualFields?: Record<string, Partial<Record<'object' | 'action' | 'tags', true>>>
  active?: string
  allowed?: boolean
  queue?: string[]
  results?: Digest[]
}
// Consent belongs to the selected destination. Saving again or renaming it
// must not discard pending work, even if a result arrived while editing.
export function selectProvider(state: ProviderState, selected: Provider): ProviderState {
  const current = state.items.find((item) => item.id === selected.id)
  const same = state.active === selected.id && current &&
    current.base === selected.base && current.model === selected.model && current.key === selected.key
  if (same && current.name === selected.name) return state
  return {
    ...state,
    items: current
      ? state.items.map((item) => item.id === selected.id ? selected : item)
      : [...state.items, selected],
    active: selected.id,
    ...(same ? {} : { allowed: false, queue: [] }),
  }
}

export function endpoint(value: string) {
  const raw = value.trim()
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[a-z0-9._~/-]*)?$/i.test(raw) || /\/\.{1,2}(\/|$)/.test(raw))
    throw Error('请输入有效的 HTTPS 服务地址，不能包含密钥、查询参数或相对路径')
  const url = new URL(raw)
  if (!url.hostname.includes('.') || url.hostname.endsWith('.')) throw Error('请检查服务域名')
  const path = url.pathname.replace(/\/+$/, '').replace(/\/(models|chat\/completions)$/, '')
  return url.origin + (path || '/v1')
}
export function validate(p: Provider, models = false) {
  const base = endpoint(p.base)
  if (!/^[!-~]{1,2048}$/.test(p.key)) throw Error('密钥不能为空，也不能包含空格或换行')
  if (!models && !/^[!-~]{1,256}$/.test(p.model.trim())) throw Error('请填写无空格的模型名称')
  return { ...p, name: p.name.trim() || new URL(base).hostname, model: p.model.trim(), base }
}
export function prompt(e: Entry) {
  if (e.private || !e.text.trim() || e.text.toLowerCase().includes('data:image/'))
    throw Error('仅允许已保存的普通文字')
  const fragment = e.text
    .replace(
      /https?:\/\/[^\s<>，。；！？]+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|[a-z0-9_-]{22,}/gi,
      '█',
    )
    // Redact links first. Keep a phone number or a count before a date
    // from making the phone matcher consume the calendar and clock.
    .split(/(?<![\d-])(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?![\d-])/)
    .map((part, i) => i % 2 ? part : part.replace(/\+?\d[\d -]{9,}\d/g, '█'))
    .join('')
    .slice(0, 800)
    .replace(/[\uD800-\uDBFF]$/, '')
  if (!fragment.replaceAll('█', '').trim()) throw Error('没有可整理的普通文字')
  return fragment
}
const negative = /后来没|没有|并未|尚未|还未|没能|未能|泡汤|告吹|爽约|没[签做买搬去换完成交装修取]|未[签做买搬去换完成交装修取]|取消|延期|延后|推迟|落空|失败|未果/
const pending = /可能|打算|计划|预计|准备|拟于|拟在|希望|待定|应该|建议|未到期|以后|将要|明天|明日|明早|明晚|后天|明年|后年|[0-9一二两三四五六七八九十百千]+\s*(?:天|周|星期|个?月|年)\s*后|下个?(?:周|星期|礼拜|月|年)/
const relativeDays: Record<string, number> = {
  大前天: -3, 前天: -2, 昨天: -1, 昨日: -1, 昨晚: -1, 昨夜: -1, 昨早: -1,
  今天: 0, 今日: 0, 当天: 0, 当日: 0, 今早: 0, 今晚: 0,
  明天: 1, 明日: 1, 明早: 1, 明晚: 1, 后天: 2, 大后天: 3,
}
const relativeYears: Record<string, number> = { 前年: -2, 去年: -1, 今年: 0, 明年: 1, 后年: 2 }
const shifts: Record<string, number> = { 上: -1, 本: 0, 这: 0, 下: 1 }
const numberPattern = '[0-9]{1,5}|[零一二两三四五六七八九十百千]{1,7}'
const timePattern = new RegExp(
  [
    String.raw`[0-9]{4}-[0-9]{2}-[0-9]{2}`,
    String.raw`[0-9]{4}\s*年(?:\s*[0-9]{1,2}\s*月(?:\s*[0-9]{1,2}\s*[日号])?)?`,
    String.raw`(?:前年|去年|今年|明年|后年)\s*(?:[0-9]{1,2}\s*月(?:\s*[0-9]{1,2}\s*[日号])?)?`,
    String.raw`(?:上|本|这|下)(?:个)?月(?:\s*[0-9]{1,2}\s*[日号])?`,
    String.raw`(?:上|本|这|下)(?:个)?(?:周|星期|礼拜)\s*[一二三四五六日天1-7]`,
    String.raw`(?:${numberPattern})\s*(?:天|周|星期|个?月|年)\s*[前后](?!天|年)`,
    Object.keys(relativeDays).join('|'),
  ].join('|'),
  'g',
)
const clock = /^\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(?:(?:[0-9]{1,2}|[零一二两三四五六七八九十]{1,3})\s*点(?:半|[0-9]{1,2}分?)?|[0-9]{1,2}:[0-9]{2})?\s*$/
const offsetPattern = new RegExp(`^(${numberPattern})(天|周|星期|个?月|年)(前|后)$`)

function calendarDate(year: number, month?: number, day?: number) {
  if (year < 1 || year > 9999) return undefined
  const yearText = String(year).padStart(4, '0')
  if (month === undefined) return yearText
  if (month < 1 || month > 12) return undefined
  const monthText = yearText + '-' + String(month).padStart(2, '0')
  if (day === undefined) return monthText
  if (day < 1 || day > daysInMonth(year, month)) return undefined
  return monthText + '-' + String(day).padStart(2, '0')
}

function daysInMonth(year: number, month: number) {
  const end = new Date(0)
  end.setUTCFullYear(year, month, 0)
  return end.getUTCDate()
}

function savedReference(entry: Entry) {
  const written = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/
    .exec(entry.writtenAt || '')?.[1]
  for (const value of [entry.aiReferenceDate, written]) {
    if (!value || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) continue
    const [year, month, day] = value.split('-').map(Number)
    if (calendarDate(year, month, day) === value) return new Date(value + 'T00:00:00Z')
  }
}

function numberValue(text: string) {
  if (/^[0-9]+$/.test(text)) return Number(text)
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
  let total = 0
  let digit: number | undefined
  for (const char of text.replaceAll('两', '二')) {
    if (units[char]) {
      total += (digit ?? 1) * units[char]
      digit = undefined
    } else {
      digit = '零一二三四五六七八九'.indexOf(char)
    }
  }
  return total + (digit ?? 0)
}

function offsetDays(reference: Date, count: number) {
  const date = new Date(reference)
  date.setUTCDate(date.getUTCDate() + count)
  return calendarDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

function eventDate(expression: string, evidence: string, entry: Entry) {
  const quoted = expression.trim()
  const calendar = [...evidence.matchAll(timePattern)].map(([term]) => term.trim()).find(
    (term) => quoted.startsWith(term) && clock.test(quoted.slice(term.length)),
  )
  if (!calendar) return
  const word = calendar.replace(/\s+/g, '')
  const absolute = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word)
    || /^(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})[日号])?)?$/.exec(word)
  const optionalNumber = (value?: string) => value === undefined ? undefined : Number(value)
  if (absolute) return calendarDate(Number(absolute[1]), optionalNumber(absolute[2]), optionalNumber(absolute[3]))

  const reference = savedReference(entry)
  if (!reference) return
  const year = reference.getUTCFullYear()
  const monthIndex = reference.getUTCMonth()
  if (word in relativeDays) return offsetDays(reference, relativeDays[word])
  const yearMatch = /^(前年|去年|今年|明年|后年)(?:(\d{1,2})月(?:(\d{1,2})[日号])?)?$/.exec(word)
  if (yearMatch)
    return calendarDate(year + relativeYears[yearMatch[1]], optionalNumber(yearMatch[2]), optionalNumber(yearMatch[3]))
  const monthMatch = /^([上本这下])个?月(?:(\d{1,2})[日号])?$/.exec(word)
  if (monthMatch) {
    const index = year * 12 + monthIndex + shifts[monthMatch[1]]
    const month = index - Math.floor(index / 12) * 12 + 1
    return calendarDate(Math.floor(index / 12), month, optionalNumber(monthMatch[2]))
  }
  const week = /^([上本这下])个?(?:周|星期|礼拜)([一二三四五六日天1-7])$/.exec(word)
  if (week) {
    const weekday = Number(week[2]) || '一二三四五六日'.indexOf(week[2].replace('天', '日')) + 1
    return offsetDays(reference, shifts[week[1]] * 7 + weekday - (reference.getUTCDay() || 7))
  }
  const offset = offsetPattern.exec(word)
  if (offset) {
    const count = numberValue(offset[1]) * (offset[3] === '前' ? -1 : 1)
    const unit = offset[2]
    if (unit === '天' || unit === '周' || unit === '星期')
      return offsetDays(reference, count * (unit === '天' ? 1 : 7))
    const index = year * 12 + monthIndex + count * (unit === '年' ? 12 : 1)
    const targetYear = Math.floor(index / 12)
    const month = index - targetYear * 12 + 1
    return calendarDate(targetYear, month, Math.min(reference.getUTCDate(), daysInMonth(targetYear, month)))
  }
}

export function suggestion(raw: string, e: Entry): Digest {
  const text = prompt(e)
  let data
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?|```$/gi, ''))
  } catch {
    throw Error('模型响应不完整，请重试')
  }
  const evidence = data?.evidence
  if (
    typeof evidence !== 'string' || !evidence.trim() || [...evidence].length < 2 ||
    [...evidence].length > 360 || evidence.includes('█') ||
    !text.includes(evidence) || !e.text.includes(evidence)
  )
    throw Error('没有可验证的原文依据')
  const clean = (field: unknown, limit: number) => {
    if (typeof field !== 'string' || [...field].length > limit ||
        (field && (!field.trim() || !evidence.includes(field))))
      throw Error('整理内容缺少原文依据')
    return field
  }
  const terms = (fields: unknown) => {
    if (fields === undefined) return []
    if (!Array.isArray(fields) || fields.length > 8) throw Error('整理分类格式不正确')
    return [...new Set(fields.map((field) => {
      const term = clean(field, 40)
      if (!term) throw Error('整理分类格式不正确')
      return term
    }))]
  }
  // An older endpoint may return only an excerpt. Quote it verbatim and
  // never promote an explicitly negative excerpt to a completed event.
  const summary = clean(data.summary === undefined ? evidence : data.summary, 360)
  if (!summary) throw Error('整理内容缺少原文依据')
  const state = data.state === 'fact' && negative.test(summary) ? 'negative' : data.state
  if (
    (state !== 'fact' && state !== 'negative' && state !== 'pending') ||
    (negative.test(e.text) && (state !== 'negative' || !negative.test(summary))) ||
    (state === 'fact' && (e.pending || pending.test(e.text)))
  )
    throw Error('整理结果与原文状态不符')
  const time = clean(data.eventTime === undefined ? '' : data.eventTime, 80)
  const date = time ? eventDate(time, evidence, e) : undefined
  return {
    id: e.id,
    version: 0,
    status: 'ready',
    tags: terms(data.tags),
    people: terms(data.people),
    places: terms(data.places),
    objects: terms(data.objects),
    object: clean(data.object ?? '', 80),
    action: clean(data.action ?? '', 80),
    summary,
    evidence,
    ...(time && { eventTime: { text: time, ...(date && { date }) } }),
    state,
  }
}

// Port of KnowMyShare 8e9f257, kms/ai/AiProtocol.kt. Unknown aliases stay selectable.
const textOnlyModelPrefixes = [
  'deepseek-chat',
  'deepseek-reasoner',
  'deepseek-coder',
  'deepseek-v2',
  'deepseek-v3',
  'deepseek-r1',
  'gpt-3.5',
  'o1-mini',
  'o1-preview',
  'o3-mini',
  'babbage-002',
  'davinci-002',
  'text-davinci',
  'text-curie',
  'text-babbage',
  'text-ada',
  'text-embedding',
  'embedding-',
  'bge-',
  'voyage-',
  'whisper-',
  'tts-',
  'dall-e-',
  'text-moderation',
  'omni-moderation',
  'claude-2',
  'claude-instant',
  'qwq-',
  'qwen-coder',
  'qwen2.5-coder',
  'qwen3-coder',
]
export function isKnownTextOnlyModel(id: string) {
  const name = id.trim().toLowerCase().split('/').pop()?.split(':')[0] ?? ''
  return textOnlyModelPrefixes.some((prefix) =>
    prefix.endsWith('-')
      ? name.startsWith(prefix)
      : name === prefix || name.startsWith(prefix + '-') || name.startsWith(prefix + '.'),
  )
}

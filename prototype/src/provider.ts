import type { Digest } from './replica'
import type { Entry } from './types'

export type Provider = { id: string; name: string; base: string; key: string; model: string }
export type ProviderState = {
  items: Provider[]
  active?: string
  allowed?: boolean
  queue?: string[]
  results?: Digest[]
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
      /https?:\/\/[^\s<>，。；！？]+|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|[a-z0-9_-]{22,}|\+?\d[\d -]{9,}\d/gi,
      '█',
    )
    .slice(0, 800)
    .replace(/[\uD800-\uDBFF]$/, '')
  if (!fragment.replaceAll('█', '').trim()) throw Error('没有可整理的普通文字')
  return fragment
}
export function suggestion(raw: string, e: Entry): Digest {
  const text = prompt(e)
  let data
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?|```$/gi, ''))
  } catch {
    throw Error('模型响应不完整，请重试')
  }
  if (
    !data ||
    typeof data.evidence !== 'string' ||
    !data.evidence.trim() ||
    data.evidence.includes('█') ||
    !text.includes(data.evidence) ||
    !e.text.includes(data.evidence)
  )
    throw Error('没有可验证的原文依据')
  const clean = (s: unknown) => {
    const field = typeof s === 'string' ? s.trim() : ''
    if (field && !data.evidence.includes(field)) throw Error('整理内容缺少原文依据')
    return field.slice(0, 360)
  }
  return {
    id: e.id,
    version: 0,
    status: 'ready',
    tags: Array.isArray(data.tags) ? data.tags.slice(0, 6).map(clean).filter(Boolean) : [],
    object: clean(data.object),
    action: clean(data.action),
    summary: clean(data.summary),
    evidence: data.evidence,
    state:
      data.state === 'negative'
        ? 'negative'
        : data.state === 'fact' && !/没签|没换|未完成|打算|可能|尚未|取消/.test(text)
          ? 'fact'
          : 'pending',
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

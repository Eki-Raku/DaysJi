import { native } from './native'
import { isDateValid } from './ocrParse'
import { request } from './sync'
import type { Journal } from './journal'
import type { Profile } from './replica'

export type PhotoRequest = {
  kind: 'image' | 'text'
  confirmed: true
  provider: string
  content: string
}
export type Reading = { text: string; date: string; tags: string[] }

// Keep credentials in memory. Never copy them, the paper or the model output into a job.
export function photoService(state: Journal) {
  const cfg = state.providers
  if (cfg?.allowed) return cfg.items.find((item) => item.id === cfg.active)
  if (state.session && state.meta?.cloud && !state.meta.optOut) return state.session
}

export async function describeService(state: Journal) {
  const target = photoService(state)
  if (!target) throw Error('请先开启 AI 服务')
  if ('base' in target) {
    return { target, provider: new URL(target.base).host, detail: target.model }
  }
  const profile = await request<Profile>('me', {}, target)
  if (
    !profile.configured ||
    !profile.ai ||
    !profile.provider ||
    profile.userId !== target.userId ||
    profile.deviceId !== target.deviceId
  )
    throw Error('请重新确认账号的 AI 服务')
  return { target, provider: profile.provider, detail: profile.retention }
}

export type PhotoService = Awaited<ReturnType<typeof describeService>>

export async function sendPhoto(service: PhotoService, post: PhotoRequest): Promise<Reading[]> {
  const { target, provider } = service
  if (post.confirmed !== true || provider !== post.provider) throw Error('请重新确认发送内容')
  const response =
    'base' in target
      ? await native('inference', { base: target.base, key: target.key, model: target.model, photo: post })
      : await request<{ output: string }>('ai/photo', post, target)
  const raw = response.output
  if (!raw || raw.length > 32768) throw Error('没有可用的校对结果')
  const data = JSON.parse(raw.trim().replace(/^```(?:json)?|```$/gi, ''))
  if (
    !Array.isArray(data?.items) ||
    !data.items.length ||
    data.items.length > (post.kind === 'image' ? 60 : 1)
  )
    throw Error('请重新选择内容')
  return data.items.map((item: Partial<Reading>) => {
    const text = typeof item?.text === 'string' ? item.text.trim() : ''
    if (!text || text.length > 4000 || /data:image/i.test(text)) throw Error('无法校对')
    const date = typeof item.date === 'string' && isDateValid(item.date, 'day') ? item.date : ''
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((tag) => typeof tag === 'string' && tag.trim() && tag.length <= 40).slice(0, 6)
      : []
    return { text, date, tags }
  })
}

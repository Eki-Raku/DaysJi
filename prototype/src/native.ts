export type Photo = {
  image: string
  lines: string[]
  boxes?: { x: number; y: number; width: number; height: number }[]
}
export type NativeReminder = { id: string; at: number; localAt?: number }
export type VoicePackStatus = {
  state: 'missing' | 'downloading' | 'ready' | 'failed'
  received: number
  total: number
  error?: string
}

type Calls = {
  appInfo: [undefined, { version: string; build: string; platform: 'android' | 'ios' }]
  openProject: [{ page: 'issues' | 'repository' | 'releases' }, null]
  voiceStart: [{ session: string }, null]
  voiceStop: [{ session: string }, { text: string }]
  voiceCancel: [{ session: string }, null]
  voicePackStatus: [undefined, VoicePackStatus]
  voicePackDownload: [undefined, VoicePackStatus]
  voicePackCancel: [undefined, VoicePackStatus]
  updateCheck: [
    { automatic: boolean },
    { available: boolean; version?: string; notes?: string; size?: number; unpublished?: boolean; skipped?: boolean; ready?: boolean },
  ]
  updateSkip: [{ version: string }, null]
  updateDownload: [{ version: string }, { status: 'ready' }]
  updateInstall: [{ version: string }, { status: 'permission' | 'launched' | 'missing' }]
  updateSettings: [undefined, null]
  updateProgress: [undefined, { received: number; total: number }]
  googleAuth: [{ device: string; token?: string }, import('./replica').Session | null]
  exportRecords: [{ text: string; private: boolean }, null]
  load: [undefined, { ordinary: string | null; storage?: 2; revision?: string; legacy?: boolean; parts?: string[] }]
  discardLegacy: [{ confirmed: true; revision: string }, null]
  save: [{
    ordinary: string; vault?: string; parts?: import('./blocks').Block[]
    privateParts?: import('./blocks').Block[]; revision?: string; rollback?: boolean
  }, { revision: string } | null]
  lock: [undefined, null]
  unlock: [undefined, { vault: string | null; parts?: string[] }]
  scan: [{ source: 'camera' | 'photos'; imageOnly?: boolean }, Photo | null]
  notifications: [{ request: boolean; items: NativeReminder[]; waiting?: NativeReminder[]; keepDelivered?: string[] }, { enabled: boolean }]
  inference: [
    { base: string; key: string; model?: string; text?: string; photo?: import('./photoAi').PhotoRequest },
    { models?: string[]; output?: string },
  ]
  cloud: [{ op: string; token?: string; body: object }, unknown]
  appearance: [undefined, { dark: boolean }]
  notificationTarget: [undefined, { id: string | null }]
  scanImage: [{ image: string }, Photo]
  theme: [{ dark: boolean; system: boolean }, null]
}

type Response = { id: string; ok: boolean; value: unknown; error?: string }
declare global {
  interface WindowEventMap {
    'daysji-keyboard': CustomEvent<{ visible: boolean }>
    'daysji-voice-interrupted': CustomEvent<{ session: string }>
    'daysji-voice-partial': CustomEvent<{ session: string; text: string }>
  }

  interface Window {
    DaysJi?: { postMessage: (json: string) => void }
    webkit?: { messageHandlers?: { daysji?: { postMessage: (message: object) => void } } }
    daysjiReply: (result: Response) => void
    daysjiEvent: (event: 'background' | 'foreground') => void
    daysjiBack: () => boolean
  }
}

const android = window.DaysJi
const ios = window.webkit?.messageHandlers?.daysji
export const isIOS = !!ios
export const isAndroid = !!android && !ios
export const isNative = !!(android || ios)
const pending = new Map<string, (response: Response) => void>()
let counter = 0
const pageId = Math.random().toString(36).slice(2)
const interactive = new Set<keyof Calls>(['scan', 'unlock', 'exportRecords', 'googleAuth', 'notifications', 'voiceStart'])
export function deadline(op: keyof Calls) {
  if (interactive.has(op) || op === 'updateDownload') return 10 * 60_000
  if (op === 'cloud' || op === 'inference' || op === 'scanImage') return 180_000
  return op === 'save' || op === 'load' ? 90_000 : 30_000
}

window.daysjiReply = (result) => {
  pending.get(result.id)?.(result)
  pending.delete(result.id)
}
window.daysjiEvent = (event) => {
  window.dispatchEvent(new Event(event === 'background' ? 'daysji-lock' : 'daysji-resume'))
}
window.daysjiBack = () => {
  if (!window.dispatchEvent(new Event('daysji-back', { cancelable: true }))) return true
  const active = document.querySelector<HTMLElement>('[data-layer=active] .sheet-top > .icon')
  if (active) {
    active.click()
    return true
  }
  const lock = document.querySelector<HTMLButtonElement>('.vault-lock')
  if (lock) {
    lock.click()
    return true
  }
  return !!document.querySelector('[data-layer=leaving]')
}

export function native<K extends keyof Calls>(
  op: K,
  ...args: Calls[K][0] extends undefined ? [] : [Calls[K][0]]
) {
  return new Promise<Calls[K][1]>((resolve, reject) => {
    const id = pageId + String(++counter)
    const message = { id, op, args: args[0] || {} }
    const timer = setTimeout(() => {
      pending.delete(id)
      const write = op === 'save' || op === 'discardLegacy'
      if (write) window.dispatchEvent(new Event('daysji-uncertain'))
      if (op === 'unlock') window.dispatchEvent(new Event('daysji-lock'))
      reject(new Error(write ? '未收到保存回执，请重新读取本机记录' : '设备响应超时，请重试'))
    }, deadline(op))
    pending.set(id, (r) => {
      clearTimeout(timer)
      if (r.ok) resolve(r.value as Calls[K][1])
      else reject(new Error(r.error || '设备操作失败'))
    })
    try {
      if (ios) ios.postMessage(message)
      else if (android) android.postMessage(JSON.stringify(message))
      else throw new Error('此操作需要安装大世记')
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      reject(err)
    }
  })
}

export const scanPage = (source: 'camera' | 'photos', imageOnly = false) =>
  native('scan', imageOnly ? { source, imageOnly: true } : { source })

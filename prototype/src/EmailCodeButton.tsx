import { useEffect, useReducer } from 'react'
import type { useOperation } from './operation'
import { request } from './sync'

// auth/code 对同一邮箱每分钟放行一次。仅在内存中保留当前窗口，登录与注销共用。
const resendDelay = 60_000
const deadlines = new Map<string, number>()

type Props = Pick<ReturnType<typeof useOperation>, 'busy' | 'run'> & { email: string; label?: string }

export function EmailCodeButton({ email, busy, run, label = '获取验证码' }: Props) {
  const address = email.trim().toLowerCase()
  const deadline = deadlines.get(address) ?? 0
  const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))
  const counting = seconds > 0
  const [, refresh] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    if (!counting) return
    // WebView 挂起时计时器会暂停。始终从截止时间重算，回前台立即刷新。
    const timer = window.setInterval(refresh, 1000)
    window.addEventListener('daysji-resume', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('daysji-resume', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [counting])

  const send = () => run(async () => {
    if ((deadlines.get(address) ?? 0) > Date.now()) return
    const until = Date.now() + resendDelay
    deadlines.set(address, until)
    const forget = () => {
      if (deadlines.get(address) === until) deadlines.delete(address)
    }
    const cleanup = window.setTimeout(forget, resendDelay)
    try {
      await request('auth/code', { email: address })
      return '验证码已发送，请查看邮箱'
    } catch (error) {
      clearTimeout(cleanup)
      forget()
      throw error
    }
  })

  return (
    <button
      type="button"
      className="soft email-code"
      disabled={busy || counting || !address.includes('@')}
      onClick={send}
    >
      {counting ? `${seconds} 秒后重发` : label}
    </button>
  )
}

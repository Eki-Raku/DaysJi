import { useState, useRef } from 'react'
import { useNotice } from './useNotice'
export function useOperation() {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, set] = useNotice()
  async function run(fn: () => Promise<void | string>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    set('')
    try {
      set((await fn()) || '')
    } catch (err) {
      set(err instanceof Error ? err.message : '操作未完成，请重试')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return {
    run,
    busy,
    clearMessage: () => set(''),
    status:
      busy || message ? (
        <span className="operation-notice" role="status">
          {busy ? '正在处理…' : message}
        </span>
      ) : null,
  }
}

import { useState, useRef } from 'react'
export function useOperation() {
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [message, set] = useState('')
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
        <p className="note" role="status">
          {busy ? '正在处理…' : message}
        </p>
      ) : null,
  }
}

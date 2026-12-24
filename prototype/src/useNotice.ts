import { useCallback, useEffect, useState } from 'react'

// A repeated message starts its own lifetime. Never expire a newer notice.
export function useNotice(duration = 4000) {
  const [notice, set] = useState<{ text: string }>()
  const show = useCallback((text: string) => set(text ? { text } : undefined), [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => set((current) => (current === notice ? undefined : current)), duration)
    return () => clearTimeout(timer)
  }, [notice, duration])
  return [notice?.text ?? '', show] as const
}

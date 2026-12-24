import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { useJournal } from './journal'
import type { PhotoMask } from './kmsPhotoMask'
import { isNative } from './native'
import { photoService, sendPhoto, type PhotoService, type Reading } from './photoAi'

export type PhotoEdit = { source: string; mask?: PhotoMask }
export type PhotoTask =
  | { status: 'running'; edit: PhotoEdit; image: string }
  | { status: 'failed'; edit: PhotoEdit }
  | { status: 'ready'; image: string; rows: Reading[] }

// One foreground hand-off, like the KMS recognition session. The editor can
// unmount immediately. Neither the image nor the response enters the journal.
export function usePhotoTask(journal: ReturnType<typeof useJournal>, vault: boolean) {
  const target = photoService(journal)
  const session = journal.session
  const live = useRef<symbol | null>(null)
  const [task, setTask] = useState<PhotoTask>()
  const clear = useCallback(() => {
    live.current = null
    setTask(undefined)
  }, [])

  useLayoutEffect(() => {
    // Invalidate even a completed, unread result on lock or a change of owner,
    // destination or consent. A late reply must never revive a dismissed task.
    clear()
    const hidden = () => { if (document.hidden) clear() }
    window.addEventListener('daysji-lock', clear)
    // As in the journal, let the host distinguish a system authentication
    // prompt from a real background transition.
    if (!isNative) document.addEventListener('visibilitychange', hidden)
    return () => {
      live.current = null
      window.removeEventListener('daysji-lock', clear)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [session, target, vault, clear])

  function start(service: PhotoService, image: string, edit: PhotoEdit) {
    const allowed = () =>
      !vault && (isNative || !document.hidden) && journal.get().session === session &&
      target === service.target && photoService(journal.get()) === target
    if (live.current || document.hidden || !allowed()) return false
    const id = Symbol()
    live.current = id
    setTask({ status: 'running', edit, image })
    function settle(rows?: Reading[]) {
      if (live.current !== id) return
      if (!allowed()) return clear()
      setTask((current) => {
        if (current?.status !== 'running') return current
        // Drop the editable source as soon as we have a usable result. Review
        // gets only the same flattened pixels the user agreed to send.
        return rows
          ? { status: 'ready', image: current.image, rows }
          : { status: 'failed', edit: current.edit }
      })
    }
    void sendPhoto(service, {
      kind: 'image', content: image, provider: service.provider, confirmed: true,
    }).then(settle, () => settle())
    return true
  }
  return { task, start, clear }
}

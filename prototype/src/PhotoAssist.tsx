import { useLayoutEffect, useRef, useState, useImperativeHandle, type Ref } from 'react'
import { ChevronRight, Sparkles, ScanText } from 'lucide-react'
import { useApp } from './store'
import { native, type Photo } from './native'
import { describeService, photoService, type PhotoService } from './photoAi'
import type { PhotoEdit } from './photoTask'
import { KmsPhotoEditor } from './KmsPhotoEditor'
import { maxPhotoBytes, pngBytes } from './kmsPhotoMask'
import { isKnownTextOnlyModel } from './provider'
import { ReviewDrawer } from './PhotoReview'
import './photo-assist.css'

export function Enhancement({
  enabled,
  toggle,
  busy,
}: {
  enabled: boolean
  toggle: () => void
  busy: boolean
}) {
  const { push, journal } = useApp()
  const target = photoService(journal)
  const textOnly = target && 'base' in target && isKnownTextOnlyModel(target.model)
  const ready = !!target && !textOnly
  return (
    <div className="photo-ai-controls">
      <button
        className="photo-ai-toggle"
        type="button"
        disabled={busy}
        role={ready ? 'switch' : 'button'}
        aria-checked={ready ? enabled : undefined}
        aria-label={ready ? 'AI 增强' : '配置 AI 增强'}
        onClick={ready ? toggle : () => push({ page: 'providers' })}
      >
        <Sparkles size={20} aria-hidden />
        <strong>AI 增强</strong>
        {ready ? (
          <b className="switch" />
        ) : (
          <span>
            {textOnly ? '更换模型' : '设置'}
            <ChevronRight size={16} />
          </span>
        )}
      </button>
      {textOnly ? <small>当前模型仅支持文字</small> : enabled && <small>先编辑照片，再发送整页识别</small>}
    </div>
  )
}

export function PhotoAssist({
  edit,
  accept,
  minimize,
  close,
  back,
}: {
  back: Ref<{ requestClose: () => void }>
  edit: PhotoEdit
  accept: (page: Photo) => void
  minimize: () => void
  close: () => void
}) {
  const { journal, vault, photoTask } = useApp()
  const mask = useRef(edit.mask)
  const [service, setService] = useState<PhotoService>()
  const [photo, setPhoto] = useState('')
  const [masked, mark] = useState(false)
  const [discard, askDiscard] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const live = useRef(0)
  const submitting = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const target = photoService(journal)
  const textOnly = target && 'base' in target && isKnownTextOnlyModel(target.model)
  function leave() {
    ++live.current
    close()
  }
  useImperativeHandle(back, () => ({
    requestClose() {
      if (discard) askDiscard(false)
      else if (masked || busy) askDiscard(true)
      else leave()
    },
  }))
  useLayoutEffect(() => {
    const serial = ++live.current
    root.current?.focus({ preventScroll: true })
    const drop = () => {
      ++live.current
      close()
    }
    const visibility = () => {
      if (document.hidden) drop()
    }
    window.addEventListener('daysji-lock', drop)
    document.addEventListener('visibilitychange', visibility)
    setService(undefined)
    setBusy(false)
    submitting.current = false
    fail(edit.mask ? '整页识别失败，可重新发送或在本机识别' : '')
    if (!target || vault) drop()
    else if (textOnly) fail('当前模型仅支持文字')
    else
      void describeService(journal.get())
        .then((value) => {
          if (serial === live.current) setService(value)
        })
        .catch(() => {
          if (serial === live.current) fail('无法连接 AI 服务')
        })
    return () => {
      ++live.current
      window.removeEventListener('daysji-lock', drop)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [target, attempt, vault, textOnly, edit.mask])

  const overLimit = pngBytes(photo) > maxPhotoBytes
  // Only a tap on the primary action can transmit the flattened preview. Never
  // fall back to the original photo or to the text from another draft.
  async function processPage(mode: 'ai' | 'local') {
    const serial = live.current
    const current = () =>
      serial === live.current &&
      !document.hidden &&
      root.current?.closest('[data-layer=active]') &&
      !vault &&
      target === photoService(journal.get()) &&
      journal.session === journal.get().session
    if (!current() || submitting.current || discard || !photo) return
    if (mode === 'ai') {
      if (!service || service.target !== target || textOnly || overLimit || !mask.current) return
      submitting.current = true
      if (photoTask.start(service, photo, { source: edit.source, mask: mask.current })) minimize()
      else {
        submitting.current = false
        fail('暂时无法发送，请确认 AI 服务')
      }
      return
    }
    submitting.current = true
    setBusy(true)
    fail('')
    try {
      const local = await native('scanImage', { image: photo })
      if (current() && local) accept(local)
      else if (current()) fail('本机未能识别，请重试')
    } catch {
      if (current()) fail('本机未能识别，请重试')
    } finally {
      if (serial === live.current) {
        submitting.current = false
        setBusy(false)
      }
    }
  }
  const reason = overLimit ? '照片超过 4 MB，请换一张或改用本机识别' : error
  return (
    <div className="ocr-root photo-ai-page" data-private-draft="1" data-enhanced="">
      <div ref={root} className="photo-ai-review" tabIndex={-1} inert={discard}>
        <div className="photo-ai-work" data-waiting={busy || undefined}>
          <KmsPhotoEditor
            image={edit.source}
            restoredMask={edit.mask}
            disabled={busy || discard}
            onPreview={(png, dirty, snapshot) => {
              mask.current = snapshot
              setPhoto(png)
              mark(dirty)
            }}
          />
        </div>
        <div className="photo-ai-send">
          {reason ? (
            <div className="photo-ai-failure">
              <span role="alert">{reason}</span>
              <button type="button" disabled={busy || !photo} onClick={() => void processPage('local')}>
                <ScanText size={18} aria-hidden />
                {busy ? '识别中…' : '本机识别'}
              </button>
            </div>
          ) : null}
          {service ? (
            <div className="photo-ai-recipient">
              <strong>
                {service.provider}
                {service.detail && ' · ' + service.detail}
              </strong>
              <span>整页发送，可能计费且无法撤回</span>
            </div>
          ) : (
            !reason && <p role="status">正在确认接收方…</p>
          )}
          {!service && error && !textOnly ? (
            <button type="button" className="primary full" disabled={busy} onClick={() => retry(attempt + 1)}>
              重新连接
            </button>
          ) : (
            <button
              type="button"
              className="primary full"
              disabled={busy || !photo || overLimit || !service || !!textOnly}
              onClick={() => void processPage('ai')}
            >
              <Sparkles size={19} aria-hidden />
              发送整页给 AI
            </button>
          )}
        </div>
      </div>
      {discard && (
        <ReviewDrawer title={busy ? '退出识别？' : '放弃照片编辑？'} alert close={() => askDiscard(false)}>
          <button type="button" className="primary full" data-dialog-focus onClick={() => askDiscard(false)}>
            {busy ? '继续等待' : '继续编辑'}
          </button>
          <button type="button" className="ocr-discard" onClick={leave}>
            {busy ? '退出识别' : '放弃编辑'}
          </button>
        </ReviewDrawer>
      )}
    </div>
  )
}

import { useLayoutEffect, useRef, useState, useImperativeHandle, type Ref } from 'react'
import { ArrowUpRight, ChevronRight, Sparkles, Check } from 'lucide-react'
import { useApp } from './store'
import { describeService, photoService, sendPhoto, type PhotoService, type Reading } from './photoAi'
import { KmsPhotoEditor } from './KmsPhotoEditor'
import { isKnownTextOnlyModel } from './provider'
import './photo-assist.css'

export function Enhancement({
  enabled,
  toggle,
  review,
  open,
  busy,
  canReview,
}: {
  enabled: boolean
  toggle: () => void
  review: boolean
  canReview: boolean
  open: () => void
  busy: boolean
}) {
  const { push, journal } = useApp()
  const ready = !!photoService(journal)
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
            设置
            <ChevronRight size={16} />
          </span>
        )}
      </button>
      {enabled &&
        ready &&
        (review ? (
          !canReview ? (
            <small>请选择普通文字或可分享的图片</small>
          ) : (
            <button type="button" className="photo-ai-open" disabled={busy} onClick={open}>
              选择校对内容
              <ArrowUpRight size={17} />
            </button>
          )
        ) : (
          <small>选图后，由你确认发送文字或图片</small>
        ))}
    </div>
  )
}

export function PhotoAssist({
  image,
  text,
  accept,
  close,
  back,
}: {
  back: Ref<{ requestClose: () => void }>
  image: string | null
  text: string
  accept: (reading: Reading[], replace: boolean) => void
  close: () => void
}) {
  const { journal, vault } = useApp()
  const [service, setService] = useState<PhotoService>()
  const [photo, setPhoto] = useState('')
  const [masked, mark] = useState(false)
  const [discard, askDiscard] = useState(false)
  const [seenImage, visitImage] = useState(!text)
  const confirm = useRef<HTMLButtonElement>(null)
  const [fragment, edit] = useState(text)
  const [kind, select] = useState<'image' | 'text'>(text ? 'text' : 'image')
  const [busy, pending] = useState(false)
  const [error, fail] = useState('')
  const [chosen, pick] = useState<number[]>([])
  const [rows, show] = useState<Reading[]>()
  const [attempt, retry] = useState(0)
  const live = useRef(0)
  const submitting = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const target = photoService(journal)
  const textOnly = target && 'base' in target && isKnownTextOnlyModel(target.model)
  function requestClose() {
    if (discard) askDiscard(false)
    else if (!rows && !busy && (masked || fragment !== text)) askDiscard(true)
    else {
      ++live.current
      close()
    }
  }
  useImperativeHandle(back, () => ({ requestClose }))
  useLayoutEffect(() => {
    if (discard) confirm.current?.focus()
  }, [discard])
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
    show(undefined)
    pending(false)
    submitting.current = false
    fail('')
    if (!target || vault) drop()
    else
      void describeService(journal.get())
        .then((service) => {
          if (live.current === serial) setService(service)
        })
        .catch(() => {
          if (live.current === serial) fail('暂时无法确认接收方，请检查 AI 服务')
        })
    return () => {
      ++live.current
      window.removeEventListener('daysji-lock', drop)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [target, attempt, vault])
  // Same 4 MiB decoded limit as AiProtocol, including the last partial Base64 block.
  const encoded = photo.length - 'data:image/png;base64,'.length
  const overLimit =
    (encoded / 4) * 3 - (photo.endsWith('==') ? 2 : photo.endsWith('=') ? 1 : 0) > 4 * 1024 * 1024
  const content = kind === 'text' ? fragment.trim() : photo
  const current = () =>
    service &&
    !document.hidden &&
    root.current?.closest('[data-layer=active]') &&
    service.target === photoService(journal.get()) &&
    journal.session === journal.get().session
  async function send() {
    if (
      !current() ||
      !service ||
      submitting.current ||
      !content ||
      (kind === 'image' ? !image || textOnly || overLimit : !text || content.length > 4000)
    )
      return
    const serial = live.current
    submitting.current = true
    pending(true)
    fail('')
    try {
      const result = await sendPhoto(service, { kind, content, provider: service.provider, confirmed: true })
      if (serial !== live.current || !current()) return
      pick(result.length === 1 ? [0] : [])
      show(result)
      root.current?.scrollTo(0, 0)
    } catch {
      if (serial !== live.current || !current()) return
      fail(kind === 'image' ? '校对失败，请检查模型是否支持图片，或改用文字' : '暂时无法校对，原文已保留')
    } finally {
      if (serial === live.current) {
        pending(false)
        submitting.current = false
      }
    }
  }
  const replace = kind === 'text' && fragment.trim() === text.trim()
  return (
    <div className="ocr-root" data-private-draft="1" data-enhanced="">
      <div ref={root} className="ocr-scroll photo-ai-review" tabIndex={-1} inert={discard}>
        <div className="photo-ai-head">
          <Sparkles size={21} />
          <h3>{rows ? '校对建议' : 'AI 增强'}</h3>
        </div>
        {rows ? (
          <>
            {kind === 'text' && <p className="photo-ai-original">原文　{fragment}</p>}
            {rows.map((row, index) => (
              <section key={index}>
                <p>{row.text}</p>
                {(row.date || row.tags.length > 0) && (
                  <small>{[row.date, ...row.tags].filter(Boolean).join(' · ')}</small>
                )}
                {rows.length > 1 && (
                  <button
                    type="button"
                    className="soft"
                    aria-pressed={chosen.includes(index)}
                    onClick={() =>
                      pick((selected) =>
                        selected.includes(index) ? selected.filter((i) => i !== index) : [...selected, index],
                      )
                    }
                  >
                    {chosen.includes(index) && <Check size={16} />} {chosen.includes(index) ? '已选' : '选择'}
                    第 {index + 1} 条
                  </button>
                )}
              </section>
            ))}
            <button
              type="button"
              className="primary"
              disabled={!chosen.length}
              onClick={() => {
                if (current())
                  accept(
                    rows.filter((_, i) => chosen.includes(i)),
                    replace,
                  )
              }}
            >
              {replace ? '用作校对稿' : '补入校对稿'}
              {rows.length > 1 && ' · ' + chosen.length}
            </button>
          </>
        ) : (
          <>
            {text && image && (
              <div
                className="segment"
                style={{ '--column': kind === 'text' ? 0 : 1, '--columns': 2 } as React.CSSProperties}
              >
                {(['text', 'image'] as const).map((type) => (
                  <button
                    type="button"
                    disabled={busy}
                    key={type}
                    aria-pressed={type === kind}
                    onClick={() => {
                      if (type === 'image') visitImage(true)
                      select(type)
                      fail('')
                    }}
                  >
                    {type === 'text' ? '这条文字' : '整页图片'}
                  </button>
                ))}
              </div>
            )}
            {image && seenImage && !textOnly && (
              <div hidden={kind !== 'image'}>
                <KmsPhotoEditor
                  image={image}
                  disabled={busy || discard || kind !== 'image'}
                  onPreview={(png, dirty) => {
                    setPhoto(png)
                    mark(dirty)
                  }}
                />
              </div>
            )}
            {kind === 'image' ? (
              <>
                {textOnly ? (
                  <p>当前模型仅支持文字。请改用文字校对或更换模型。</p>
                ) : overLimit ? (
                  <p role="alert">图片超过 4 MiB，请返回裁切后再试。</p>
                ) : (
                  <p>将发送整页，放大不会裁切。请遮住不想分享的内容。</p>
                )}
              </>
            ) : (
              <>
                <textarea
                  aria-label="本次发送的文字"
                  disabled={busy}
                  value={fragment}
                  maxLength={4000}
                  onChange={(e) => edit(e.target.value)}
                />
                <p>仅发送框内文字。可以先删去不想分享的内容。</p>
              </>
            )}
            {service && (
              <div className="photo-ai-recipient">
                <strong>发给 {service.provider}</strong>
                <small>{service.detail}</small>
                <small>发送后无法撤回，服务方可能保留内容或收取费用。</small>
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            {error && !service ? (
              <button className="soft" type="button" onClick={() => retry((n) => n + 1)}>
                重试
              </button>
            ) : (
              <button
                className="primary"
                type="button"
                onClick={send}
                disabled={
                  busy ||
                  !service ||
                  !content ||
                  (kind === 'image' ? !!textOnly || overLimit : content.length > 4000)
                }
              >
                {busy ? '正在校对…' : kind === 'image' ? '发送整页图片' : '发送这条文字'}
              </button>
            )}
          </>
        )}
        <button type="button" className="soft" onClick={requestClose}>
          {busy ? '停止等待' : '返回校对'}
        </button>
      </div>
      {discard && (
        <div className="photo-discard" role="alertdialog" aria-label="放弃本次编辑">
          <h3>放弃本次编辑？</h3>
          <p>本次遮盖和文字修改会丢失，原校对稿保留。</p>
          <button className="primary" ref={confirm} type="button" onClick={() => askDiscard(false)}>
            继续编辑
          </button>
          <button className="soft" type="button" onClick={close}>
            放弃编辑
          </button>
        </div>
      )}
    </div>
  )
}

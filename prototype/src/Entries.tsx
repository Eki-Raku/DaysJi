import { SectionArt } from './SectionArt'
import { History } from './Account'
import { Suggestion } from './AiService'
import { isNative } from './native'
import { inferFields } from './offlineRules'
import { fingerprint } from './replica'
import Spot, { autoKind, isMotif, motifLabels, motifs, type Motif } from './Spot'
import { VoiceInput } from './VoiceInput'
import { useState, useEffect, useRef, useLayoutEffect, type KeyboardEvent } from 'react'
import {
  Bell,
  CalendarDays,
  Check,
  ChevronDown,
  Hash,
  Layers,
  LockKeyhole,
  LockKeyholeOpen,
  PencilLine,
  Star,
  Trash2,
  EyeOff,
  Eye,
  Plus,
  X,
} from 'lucide-react'
import { useApp, createEntry, nice, type Layer } from './store'
import { today, add } from './model'
import { Sheet, Row, focusableIn } from './ui'
import type { Entry, Unit } from './types'
import {
  buildDraftPayload,
  canSaveComposer,
  composerTargetsPrivate,
  createComposerSnapshot,
  formatEntryDateLabel,
  getDatePrecision,
  getEditDatePlanImpacts,
  transferSummary,
  getLeaveAction,
  hasManualMetadata,
  hasMeaningfulText,
  isEmptyLegacyDraft,
  isFutureEntryDate,
  isValidEntryDate,
  isSnapshotDirty,
  isUnoccurredText,
  mergeInferredFields,
  parseTags,
  prepareComposerSave,
  resolveDetailMotif,
  switchDatePrecision,
  type ComposerEntry,
  type LeaveAction,
  type PlanMoveMode,
} from './composerLogic'
import Ocr from './Ocr'
import './composer.css'

function useComposerKeyboard(containerRef: React.RefObject<HTMLDivElement | null>) {
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const container = containerRef.current
    let width = innerWidth
    let height = innerHeight
    let nativeVisible: boolean | undefined
    let resized = false

    // Focus alone also occurs with hardware keyboards. On Android the IME can close
    // without a blur. Prefer the host signal, including for floating keyboards.
    const measure = () => {
      if (nativeVisible !== undefined) return
      const focused = container?.contains(document.activeElement) &&
        document.activeElement?.matches('textarea, input, [contenteditable="true"]')
      if (Math.abs(innerWidth - width) > 20 || innerHeight >= height || (!focused && !resized)) {
        width = innerWidth
        height = innerHeight
        resized = false
      }
      const threshold = Math.min(150, Math.max(100, height * 0.16))
      resized = !!(focused || resized) && height - innerHeight >= threshold
      const covered = viewport?.scale === 1 && document.documentElement.clientHeight - viewport.height >= threshold
      setOpen(resized || covered)
    }
    const keyboard = ({ detail }: WindowEventMap['daysji-keyboard']) => {
      if (typeof detail?.visible !== 'boolean') return
      nativeVisible = detail.visible
      setOpen(nativeVisible)
    }
    const reset = () => {
      nativeVisible = undefined
      resized = false
      measure()
    }
    measure()
    window.addEventListener('daysji-keyboard', keyboard)
    window.addEventListener('resize', measure)
    window.addEventListener('daysji-lock', reset)
    viewport?.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('daysji-keyboard', keyboard)
      window.removeEventListener('resize', measure)
      window.removeEventListener('daysji-lock', reset)
      viewport?.removeEventListener('resize', measure)
    }
  }, [containerRef])

  return open
}

function useOverlayFocus(
  open: boolean,
  containerRef: React.RefObject<HTMLDivElement | null>,
  returnFocusRef?: React.RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    if (!open) return
    const el = containerRef.current
    if (!el) return
    const prev = returnFocusRef?.current || (document.activeElement as HTMLElement | null)
    const first =
      el.querySelector<HTMLElement>('[aria-checked="true"], [data-dialog-focus], button:enabled') || el
    first.focus({ preventScroll: true })
    return () => {
      queueMicrotask(() => {
        if (prev && prev.isConnected && !prev.closest('[hidden], [inert]')) {
          prev.focus({ preventScroll: true })
        }
      })
    }
  }, [open, containerRef, returnFocusRef])
}

function trapDialogKeyDown(
  event: KeyboardEvent<HTMLElement>,
  container: HTMLElement | null,
  onClose: () => void,
) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    onClose()
    return
  }
  if (event.key === 'Tab' && container) {
    const list = focusableIn(container)
    if (!list.length) return
    const first = list[0]
    const last = list[list.length - 1]
    if (event.shiftKey && (event.target === first || event.target === container)) {
      event.preventDefault()
      event.stopPropagation()
      last.focus()
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault()
      event.stopPropagation()
      first.focus()
    }
  }
}

function IconPickerDialog({
  selected,
  autoPreview,
  onSelect,
  onClose,
  returnFocusRef,
}: {
  selected?: Motif
  autoPreview: Motif
  onSelect: (motif?: Motif) => void
  onClose: () => void
  returnFocusRef: React.RefObject<HTMLButtonElement | null>
}) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const groupRef = useRef<HTMLDivElement>(null)
  useOverlayFocus(true, dialogRef, returnFocusRef)

  const handleGroupKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(event.key)) return
    const items = Array.from(groupRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') || [])
    if (!items.length) return
    const idx = items.indexOf(document.activeElement as HTMLButtonElement)
    if (idx < 0) return
    event.preventDefault()
    event.stopPropagation()
    let next = idx
    if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    else if (event.key === 'ArrowRight') next = (idx + 1) % items.length
    else if (event.key === 'ArrowLeft') next = (idx - 1 + items.length) % items.length
    else if (event.key === 'ArrowDown') {
      if (idx === 0) next = 1
      else next = Math.min(items.length - 1, idx + 3)
    } else if (event.key === 'ArrowUp') {
      if (idx <= 3) next = 0
      else next = idx - 3
    }
    items[next].focus()
  }

  return (
    <div
      className="composer-overlay"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="composer-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="选择图标"
        tabIndex={-1}
        onKeyDown={(ev) => trapDialogKeyDown(ev, dialogRef.current, onClose)}
      >
        <div className="composer-dialog-head">
          <h3>选择图标</h3>
          <button type="button" className="icon" aria-label="关闭图标选择" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <div className="composer-dialog-body">
          <div
            ref={groupRef}
            role="radiogroup"
            aria-label="记录图标"
            onKeyDown={handleGroupKey}
            className="motif-picker-stack"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!selected}
              className="motif-auto"
              onClick={() => onSelect(undefined)}
            >
              <Spot name={autoPreview} />
              <span className="motif-auto-copy">
                <strong>自动</strong>
                <small>随内容匹配「{motifLabels[autoPreview]}」</small>
              </span>
              {!selected && (
                <span className="motif-check" aria-hidden>
                  <Check size={14} strokeWidth={2.6} />
                </span>
              )}
            </button>
            <div className="motif-grid">
              {motifs.map((m) => {
                const active = selected === m
                return (
                  <button
                    type="button"
                    key={m}
                    role="radio"
                    aria-checked={active}
                    aria-label={motifLabels[m]}
                    className="motif-tile"
                    onClick={() => onSelect(m)}
                  >
                    <Spot name={m} />
                    <span className="motif-tile-label">{motifLabels[m]}</span>
                    {active && (
                      <span className="motif-check" aria-hidden>
                        <Check size={13} strokeWidth={2.6} />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function composerDateLabel(value: string) {
  if (!value) return '选择日期'
  if (value === '待定') return '年份待定'
  const [year, month, day] = value.split('-')
  return year + '年' + (month ? Number(month) + '月' : '') + (day ? Number(day) + '日' : '')
}

function EntryDatePicker({
  value,
  onDone,
  close,
  trigger,
}: {
  value: string
  onDone: (date: string) => void
  close: () => void
  trigger: React.RefObject<HTMLButtonElement | null>
}) {
  const dialog = useRef<HTMLDivElement>(null)
  useOverlayFocus(true, dialog, trigger)
  const [mode, select] = useState(getDatePrecision(value))
  const [day, setDay] = useState(switchDatePrecision(value, 'day'))
  const [month, setMonth] = useState(switchDatePrecision(value, 'month'))
  const date =
    mode === 'day' ? day : mode === 'month' ? month : getDatePrecision(value) === 'pending' ? value : '待定'
  return (
    <div
      className="composer-overlay"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) close()
      }}
    >
      <div
        ref={dialog}
        className="composer-dialog"
        role="dialog"
        aria-modal
        aria-label="发生日期"
        onKeyDown={(ev) => trapDialogKeyDown(ev, dialog.current, close)}
      >
        <div className="composer-dialog-head">
          <h3>发生日期</h3>
          <button
            type="button"
            className="link"
            disabled={!isValidEntryDate(date)}
            onClick={() => onDone(date)}
          >
            完成
          </button>
        </div>
        <div className="composer-dialog-body">
          <div className="composer-precision" role="group" aria-label="日期范围">
            {(
              [
                ['day', '年月日'],
                ['month', '仅年月'],
                ['pending', '年份待定'],
              ] as const
            ).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={mode === key} onClick={() => select(key)}>
                {label}
              </button>
            ))}
          </div>
          {mode !== 'pending' && (
            <label className="composer-date-input">
              <CalendarDays size={18} aria-hidden />
              {date ? composerDateLabel(date) : mode === 'month' ? '选择年月' : '选择日期'}
              <input
                key={mode}
                type={mode === 'day' ? 'date' : 'month'}
                aria-label={mode === 'day' ? '选择日期' : '选择年月'}
                value={date}
                onChange={(ev) => {
                  if (mode === 'day') {
                    setDay(ev.target.value)
                    setMonth(switchDatePrecision(ev.target.value, 'month'))
                  } else {
                    setMonth(ev.target.value)
                    if (!day.startsWith(ev.target.value + '-')) setDay('')
                  }
                }}
              />
            </label>
          )}
        </div>
      </div>
    </div>
  )
}

function Write({ l }: { l: Layer }) {
  const app = useApp()
  const { entries, chains, plans, clear, pop, notify, push, privateScope: vault, pref, setDraft, setDate, tab } = app
  const { save: saveEntry } = app

  const src = entries.find((item) => item.id === l.source)
  const editing = entries.find((item) => item.id === l.id) as ComposerEntry | undefined
  const rawDraft = editing ? undefined : (l.draft as ComposerEntry | undefined)
  const hasRestoredDraft = !!rawDraft && !isEmptyLegacyDraft(rawDraft)
  const mode: 'new' | 'draft' | 'edit' = editing ? 'edit' : hasRestoredDraft ? 'draft' : 'new'

  const initRef = useRef<{
    entry: ComposerEntry
    tags: string
    chain: string
    remind: boolean
    manual: boolean
  } | null>(null)
  if (!initRef.current) {
    const base: ComposerEntry = editing
      ? {
          ...editing,
          draftPrivate: undefined,
          icon: editing.icon && isMotif(editing.icon) ? editing.icon : undefined,
        }
      : hasRestoredDraft && rawDraft
        ? {
            ...rawDraft,
            icon: rawDraft.icon && isMotif(rawDraft.icon) ? rawDraft.icon : undefined,
          }
        : {
            ...createEntry(l.date || today, vault, pref.timeZone),
            object: src?.object || '',
            action: src?.action || '',
            source: src?.id,
          }
    const initTags = base.tags.join('、')
    const initChain = l.chain ?? (hasRestoredDraft ? rawDraft?.draftChain || '' : '')
    const initRemind = hasRestoredDraft && !!base.private === vault ? Boolean(rawDraft?.draftRemind) : false
    const initManual =
      !!src ||
      !!editing ||
      (hasRestoredDraft &&
        hasManualMetadata({
          ...base,
          icon: undefined,
          important: false,
          draftRemind: false,
          draftChain: undefined,
        }))
    initRef.current = {
      entry: base,
      tags: initTags,
      chain: initChain,
      remind: initRemind,
      manual: initManual,
    }
  }

  const initialSnapshotRef = useRef(
    createComposerSnapshot(
      initRef.current.entry,
      initRef.current.tags,
      initRef.current.chain,
      initRef.current.remind,
      getDatePrecision(initRef.current.entry.date),
    ),
  )

  const [e, set] = useState<ComposerEntry>(initRef.current.entry)
  const precision = getDatePrecision(e.date)
  const [precisionOpen, setPrecisionOpen] = useState(false)
  const [extra, expand] = useState(false)
  const [tags, setTags] = useState(initRef.current.tags)
  const [chain, join] = useState(initRef.current.chain)
  const [remind, alarm] = useState(initRef.current.remind)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [leaveMode, setLeaveMode] = useState<Exclude<LeaveAction, 'close'> | null>(null)
  const [closingLeave, setClosingLeave] = useState(false)
  function resumeEditing() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setLeaveMode(null)
    else setClosingLeave(true)
  }
  useLayoutEffect(() => {
    if (!closingLeave) return
    const panel = leaveDialogRef.current
    const end = () => {
      setLeaveMode(null)
      setClosingLeave(false)
    }
    if (!panel || !panel.getAnimations().length) {
      end()
      return
    }
    // Never wait on the editor's button transitions or a suspended WebView.
    panel.addEventListener('animationend', end, {once: true})
    const timeout = setTimeout(end, 210)
    return () => {
      clearTimeout(timeout)
      panel.removeEventListener('animationend', end)
    }
  }, [closingLeave])
  const [editPlanConfirm, setEditPlanConfirm] = useState(false)

  const composerRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const keyboardOpen = useComposerKeyboard(composerRef)
  const [preview, setPreview] = useState<{text: string; caret: number} | null>(null)
  useLayoutEffect(() => {
    const editor = bodyRef.current
    if (!editor || !preview) return
    if (document.activeElement === editor) editor.setSelectionRange(preview.caret, preview.caret)
    if (preview.caret === preview.text.length) editor.scrollTop = editor.scrollHeight
  }, [preview])
  const dateBtnRef = useRef<HTMLButtonElement>(null)
  const iconBtnRef = useRef<HTMLButtonElement>(null)
  const tagsDialogRef = useRef<HTMLDivElement>(null)
  const tagsButtonRef = useRef<HTMLButtonElement>(null)
  const leaveDialogRef = useRef<HTMLDivElement>(null)
  const planDialogRef = useRef<HTMLDivElement>(null)
  const savingRef = useRef(false)
  const cleanedLegacyRef = useRef(false)
  const touchedFieldsRef = useRef({ tags: false, object: false, action: false })

  useOverlayFocus(extra, tagsDialogRef, tagsButtonRef)
  useOverlayFocus(!!leaveMode, leaveDialogRef)
  useOverlayFocus(editPlanConfirm, planDialogRef)

  // Clean up legacy empty draft once on mount.
  useEffect(() => {
    if (cleanedLegacyRef.current) return
    if (rawDraft && !hasRestoredDraft) {
      cleanedLegacyRef.current = true
      void setDraft(undefined)
    }
  }, [rawDraft, hasRestoredDraft, setDraft])

  useEffect(() => {
    if (isNative) return
    const hide = () => {
      if (document.hidden && e.private) {
        if (!editing && hasMeaningfulText(e.text)) {
          void setDraft(buildDraftPayload(e, tags, chain, remind))
        }
        clear()
      }
    }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [e, tags, chain, remind, editing, setDraft, clear])

  const parsedTags = parseTags(tags)
  const toPrivate = composerTargetsPrivate(e)
  const changed = toPrivate !== Boolean(e.private)
  const autoPreview = autoKind({ text: e.text, tags: parsedTags })
  const previewMotif = e.icon && isMotif(e.icon) ? e.icon : autoPreview
  const hasText = hasMeaningfulText(e.text)
  const canSubmit = canSaveComposer(e.text, e.date)
  const dirty = isSnapshotDirty(
    createComposerSnapshot(e, tags, chain, remind, precision),
    initialSnapshotRef.current,
  )

  const linkedEditPlans = editing
    ? plans.filter((p) => p.source === editing.id || p.completed?.includes(editing.id))
    : []
  const editNextPending = isFutureEntryDate(e.date.trim(), today) || isUnoccurredText(e.text.trim()) ||
    !!(editing?.factBlocked && editing.text === e.text.trim())
  const editPlanImpacts =
    editing && editPlanConfirm
      ? getEditDatePlanImpacts({
          editing,
          nextDate: e.date.trim(),
          nextText: e.text.trim(),
          nextPending: editNextPending,
          plans,
          entries,
        })
      : []
  const hasBlockedPlanImpact = editPlanImpacts.some((impact) => Boolean(impact.blockedReason))

  const patch = (o: Partial<ComposerEntry>) => {
    set((curr) => ({ ...curr, ...o }))
    if (saveError) setSaveError('')
  }

  const executeSave = async () => {
    if (savingRef.current || !canSubmit) return
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      const text = e.text.trim()
      const dateValue = e.date.trim()
      const prepared = prepareComposerSave(e, chain, remind)

      const isUnoccurred = isUnoccurredText(text)
      const isFuture = isFutureEntryDate(dateValue, today)
      const attrs: { object: string; tags: string[]; action?: string } = inferFields(
        text,
        !changed ? entries : [],
      )
      const merged = mergeInferredFields({
        object: e.object,
        action: e.action,
        tags: parsedTags,
        touched: touchedFieldsRef.current,
        inferred: attrs,
        isEditing: Boolean(editing),
        enabled: Boolean(pref.ai || toPrivate),
        isUnoccurred: isUnoccurred || isFuture,
      })

      const next: ComposerEntry = {
        ...prepared.entry,
        date: dateValue,
        pending: isFuture || isUnoccurred,
        title: editing && text === editing.text ? editing.title : undefined,
        text,
        tags: merged.tags,
        object: merged.object,
        action: merged.action,
        icon: e.icon && isMotif(e.icon) ? e.icon : undefined,
      }
      if (!next.icon) delete next.icon

      let link = prepared.chain
      if (
        (pref.ai || toPrivate) &&
        !editing &&
        !initRef.current?.manual &&
        !Object.values(touchedFieldsRef.current).some(Boolean) &&
        !isUnoccurred &&
        !isFuture &&
        !changed &&
        !isNative &&
        merged.object &&
        !link
      ) {
        link =
          chains.find(
            (c) => !c.hidden && entries.some((a) => a.object === merged.object && c.ids.includes(a.id)),
          )?.id || ''
      }
      // The journal handles scoped authentication and persistence in the same save.
      const ok = await saveEntry(next, !changed && l.chain ? link : link || undefined)
      if (!ok) {
        setSaveError('保存未完成，已保留当前内容，请重试')
        return
      }
      setEditPlanConfirm(false)
      const parent = app.layers.at(-2)
      const returning = !!parent && !changed
      if (!returning && tab === '今天' && next.date.length === 10 && !changed) setDate(next.date)
      if (returning) pop()
      else clear()
      if (prepared.remind) push({ page: 'rule', source: next.id })
      else if (!changed && !editing && pref.ai && suggestion(next)) push({ page: 'entry', id: next.id })
      notify(
        changed ? (toPrivate ? '已保存到私密区' : '已保存到普通区') : editing ? '已更新记录' : '已保存到本机',
        changed || (returning && editing) ? undefined : next.id,
      )
    } catch (err) {
      setSaveError(err instanceof Error && err.message ? err.message : '保存未完成，已保留当前内容，请重试')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const done = () => {
    if (preview) return
    if (savingRef.current || !canSubmit) return
    if (editing && linkedEditPlans.length > 0 && e.date.trim() !== editing.date.trim()) {
      setEditPlanConfirm(true)
      return
    }
    void executeSave()
  }

  const keepDraft = async () => {
    if (savingRef.current) return
    if (!hasText) {
      setLeaveMode(null)
      return
    }
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      const ok = await setDraft(buildDraftPayload(e, tags, chain, remind))
      if (!ok) {
        setLeaveMode(null)
        setSaveError('草稿保存失败，已保留当前内容，请重试')
        return
      }
      setLeaveMode(null)
      notify('已留作草稿')
      pop()
    } catch (err) {
      setLeaveMode(null)
      setSaveError(err instanceof Error && err.message ? err.message : '草稿保存失败，请重试')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const deleteDraft = async () => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      const ok = await setDraft(undefined)
      if (!ok) {
        setLeaveMode(null)
        setSaveError('删除草稿失败，请重试')
        return
      }
      setLeaveMode(null)
      notify('已删除草稿')
      pop()
    } catch (err) {
      setLeaveMode(null)
      setSaveError(err instanceof Error && err.message ? err.message : '删除草稿失败，请重试')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const leave = () => {
    if (savingRef.current) return
    if (extra) {
      expand(false)
      return
    }
    if (precisionOpen) {
      setPrecisionOpen(false)
      return
    }
    if (pickerOpen) {
      setPickerOpen(false)
      return
    }
    if (editPlanConfirm) {
      setEditPlanConfirm(false)
      return
    }
    if (leaveMode) {
      resumeEditing()
      return
    }
    const action = getLeaveAction({ mode, dirty, hasText })
    if (action === 'close') {
      pop()
      return
    }
    setLeaveMode(action)
  }

  const flip = () => {
    if (savingRef.current) return
    patch({ draftPrivate: changed ? undefined : !toPrivate })
  }

  const title = editing ? '编辑记录' : src || (!changed && chain) ? '续记' : hasRestoredDraft ? '继续草稿' : '记一条'
  const bottomLabel = saving ? '保存中…' : editing ? '保存修改' : '保存记录'
  const hasExtraValues = Boolean(parsedTags.length || e.object.trim() || e.action.trim())
  const dateLabel = composerDateLabel(e.date)

  return (
    <Sheet
      title={title}
      onClose={leave}
      right={
        editing ? (
          <span className="composer-scope-static" data-private={vault || undefined}>
            {vault ? <LockKeyhole size={14} aria-hidden /> : <LockKeyholeOpen size={14} aria-hidden />}
            <span>{vault ? '私密' : '普通'}</span>
          </span>
        ) : (
          <button
            type="button"
            className={`composer-scope${toPrivate ? ' composer-scope--private' : ''}`}
            aria-pressed={toPrivate}
            onMouseDown={(event) => {
              if (document.activeElement === bodyRef.current) event.preventDefault()
            }}
            onClick={flip}
          >
            {toPrivate ? <LockKeyhole size={15} aria-hidden /> : <LockKeyholeOpen size={15} aria-hidden />}
            <span>{toPrivate ? '私密' : '普通'}</span>
          </button>
        )
      }
    >
      <div
        ref={composerRef}
        className="composer"
        data-private-draft={e.private || undefined}
        data-private-target={toPrivate || undefined}
        data-keyboard={keyboardOpen ? 'true' : undefined}
      >
        <div className="composer-scroll">
          <div className="composer-header">
            <div className="composer-meta-row">
              <button
                type="button"
                className="composer-date"
                ref={dateBtnRef}
                aria-haspopup="dialog"
                aria-expanded={precisionOpen}
                aria-label={`发生日期，${dateLabel}`}
                onClick={() => setPrecisionOpen(true)}
              >
                <CalendarDays size={18} aria-hidden />
                <span>{dateLabel}</span>
              </button>
              <button
                ref={iconBtnRef}
                type="button"
                className="composer-icon-trigger"
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                aria-label={`选择图标，当前为${e.icon ? motifLabels[e.icon] : `自动（${motifLabels[autoPreview]}）`}`}
                onClick={() => setPickerOpen(true)}
              >
                <Spot name={previewMotif} />
                <span>{e.icon ? motifLabels[e.icon] : '自动'}</span>
                <ChevronDown size={13} aria-hidden className="composer-caret" />
              </button>
            </div>
            {chain && !changed && (
              <button type="button" className="composer-chain-chip" onClick={() => join('')}>
                <span>加入「{chains.find((c) => c.id === chain)?.name || '事件链'}」</span>
                <X size={13} aria-hidden />
              </button>
            )}
          </div>
          {saveError && (
            <div className="composer-error" role="alert">
              <span>{saveError}</span>
              {canSubmit && (
                <button type="button" className="link" disabled={saving} onClick={done}>
                  重试
                </button>
              )}
            </div>
          )}

          <div
            className="composer-paper"
            onClick={(ev) => {
              if (ev.target !== ev.currentTarget || preview !== null) return
              bodyRef.current?.focus({ preventScroll: true })
            }}
          >
            <textarea
              ref={bodyRef}
              className="composer-textarea"
              placeholder="今天发生了什么？"
              rows={3}
              value={preview?.text ?? e.text}
              readOnly={preview !== null}
              onChange={(ev) => patch({ text: ev.target.value })}
              onKeyDown={(ev) => {
                if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
                  ev.preventDefault()
                  done()
                }
              }}
            />
            <div className="composer-toolbar" role="group" aria-label="记录属性">
              <button
                type="button"
                className="composer-tool-chip composer-tool-chip--star"
                aria-pressed={!!e.important}
                onClick={() => patch({ important: !e.important })}
              >
                <Star size={19} fill={e.important ? 'currentColor' : 'none'} aria-hidden />
                <span>重要</span>
              </button>
              <button
                type="button"
                className="composer-tool-chip"
                ref={tagsButtonRef}
                data-filled={hasExtraValues || undefined}
                aria-haspopup="dialog"
                aria-expanded={extra}
                onClick={() => expand(true)}
              >
                <Hash size={19} aria-hidden />
                <span>标签</span>
                {!extra && hasExtraValues && <i className="composer-tool-dot" aria-hidden />}
              </button>
              {!changed && (
                <button
                  type="button"
                  className="composer-tool-chip"
                  aria-pressed={remind}
                  onClick={() => alarm(!remind)}
                >
                  <Bell size={19} aria-hidden />
                  <span>提醒</span>
                </button>
              )}
            </div>
          </div>
          {remind && !changed && <p className="composer-remind-note">保存后设置提醒</p>}
          {mode === 'draft' && (
            <button
              type="button"
              className="composer-discard-btn"
              disabled={saving}
              onClick={() => setLeaveMode('confirm-delete-draft')}
            >
              删除草稿
            </button>
          )}
        </div>
        <div className="composer-footer">
          <VoiceInput
            textarea={bodyRef}
            value={e.text}
            onPreview={(text, caret) => setPreview(text === null ? null : {text, caret})}
            onChange={(nextText) => patch({ text: nextText })}
            disabled={saving}
          />
          <button
            type="button"
            className="primary composer-submit"
            disabled={!canSubmit || saving || !!preview}
            aria-busy={saving || undefined}
            onClick={done}
          >
            {bottomLabel}
          </button>
        </div>

        {precisionOpen && (
          <EntryDatePicker
            value={e.date}
            trigger={dateBtnRef}
            close={() => setPrecisionOpen(false)}
            onDone={(date) => {
              patch({ date })
              setPrecisionOpen(false)
            }}
          />
        )}
        {extra && (
          <div
            className="composer-overlay"
            onClick={(ev) => {
              if (ev.target === ev.currentTarget) expand(false)
            }}
          >
            <div
              className="composer-dialog"
              ref={tagsDialogRef}
              role="dialog"
              aria-modal
              aria-label="标签与对象"
              tabIndex={-1}
              onKeyDown={(ev) => trapDialogKeyDown(ev, tagsDialogRef.current, () => expand(false))}
            >
              <div className="composer-dialog-head">
                <h3>标签与对象</h3>
                <button type="button" className="link" onClick={() => expand(false)}>
                  完成
                </button>
              </div>
              <div className="composer-dialog-body">
                <label className="composer-field">
                  <span>标签</span>
                  <input
                    value={tags}
                    placeholder="用顿号或逗号分隔"
                    onChange={(ev) => {
                      touchedFieldsRef.current.tags = true
                      setTags(ev.target.value)
                      if (saveError) setSaveError('')
                    }}
                  />
                </label>
                <div className="composer-extra-grid">
                  <label className="composer-field">
                    <span>对象</span>
                    <input
                      value={e.object}
                      onChange={(ev) => {
                        touchedFieldsRef.current.object = true
                        patch({ object: ev.target.value })
                      }}
                      placeholder="多项用顿号分隔"
                    />
                  </label>
                  <label className="composer-field">
                    <span>动作</span>
                    <input
                      value={e.action}
                      onChange={(ev) => {
                        touchedFieldsRef.current.action = true
                        patch({ action: ev.target.value })
                      }}
                      placeholder="例如换芯"
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>
        )}

        {pickerOpen && (
          <IconPickerDialog
            selected={e.icon && isMotif(e.icon) ? e.icon : undefined}
            autoPreview={autoPreview}
            returnFocusRef={iconBtnRef}
            onClose={() => setPickerOpen(false)}
            onSelect={(motif) => {
              patch({ icon: motif })
              setPickerOpen(false)
            }}
          />
        )}

        {leaveMode && (
          <div
            className="composer-overlay"
            data-closing={closingLeave || undefined}
            inert={closingLeave}
            onClick={(ev) => {
              if (ev.target === ev.currentTarget && !saving) resumeEditing()
            }}
          >
            <div
              ref={leaveDialogRef}
              className="composer-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={
                leaveMode === 'confirm-delete-draft'
                  ? '删除草稿？'
                  : leaveMode === 'confirm-discard-edit'
                    ? '放弃更改？'
                    : leaveMode === 'confirm-discard-attrs'
                      ? '放弃这次更改？'
                      : '留作草稿？'
              }
              tabIndex={-1}
              onKeyDown={(ev) => trapDialogKeyDown(ev, leaveDialogRef.current, resumeEditing)}
            >
              <div className="composer-dialog-head">
                <h3>
                  {leaveMode === 'confirm-delete-draft'
                    ? '删除草稿？'
                    : leaveMode === 'confirm-discard-edit'
                      ? '放弃更改？'
                      : leaveMode === 'confirm-discard-attrs'
                        ? '放弃这次更改？'
                        : '离开编辑器？'}
                </h3>
                <button
                  type="button"
                  className="icon"
                  aria-label="继续编辑"
                  disabled={saving}
                  onClick={resumeEditing}
                >
                  <X size={20} />
                </button>
              </div>
              <div className="composer-dialog-body">
                <p>
                  {leaveMode === 'confirm-delete-draft'
                    ? '确认删除这份草稿？删除后无法恢复。'
                    : leaveMode === 'confirm-discard-edit'
                      ? '原记录将保持不变。'
                      : leaveMode === 'confirm-discard-attrs'
                        ? hasText
                          ? '当前未保存的内容将被放弃，不会留作草稿。'
                          : '正文为空，不会保存空记录或空草稿。'
                        : '尚未保存，可留作草稿以便下次继续。'}
                </p>
                <div className="confirm-stack">
                  {leaveMode === 'confirm-draft-or-discard' && (
                    <button type="button" className="primary" disabled={saving} onClick={keepDraft}>
                      {saving ? '保存中…' : '留作草稿'}
                    </button>
                  )}
                  {leaveMode === 'confirm-delete-draft' && (
                    <button type="button" className="soft danger" disabled={saving} onClick={deleteDraft}>
                      {saving ? '删除中…' : '删除草稿'}
                    </button>
                  )}
                  {(leaveMode === 'confirm-draft-or-discard' ||
                    leaveMode === 'confirm-discard-edit' ||
                    leaveMode === 'confirm-discard-attrs') && (
                    <button
                      type="button"
                      className={leaveMode === 'confirm-draft-or-discard' ? 'soft danger' : 'primary'}
                      disabled={saving}
                      onClick={() => {
                        setLeaveMode(null)
                        pop()
                      }}
                    >
                      放弃更改
                    </button>
                  )}
                  <button
                    type="button"
                    className="soft"
                    data-dialog-focus
                    disabled={saving}
                    onClick={resumeEditing}
                  >
                    继续编辑
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {editPlanConfirm && (
          <div
            className="composer-overlay"
            onClick={(ev) => {
              if (ev.target === ev.currentTarget && !saving) setEditPlanConfirm(false)
            }}
          >
            <div
              ref={planDialogRef}
              className="composer-dialog"
              role="dialog"
              aria-modal="true"
              aria-label="确认修改发生日期"
              tabIndex={-1}
              onKeyDown={(ev) =>
                trapDialogKeyDown(ev, planDialogRef.current, () => setEditPlanConfirm(false))
              }
            >
              <div className="composer-dialog-head">
                <h3>确认修改发生日期？</h3>
                <button
                  type="button"
                  className="icon"
                  aria-label="返回编辑"
                  disabled={saving}
                  onClick={() => setEditPlanConfirm(false)}
                >
                  <X size={20} />
                </button>
              </div>
              <div className="composer-dialog-body">
                <p>
                  发生日期将从 <strong>{formatEntryDateLabel(editing?.date || '', today)}</strong> 改为{' '}
                  <strong>{formatEntryDateLabel(e.date.trim(), today)}</strong>。
                </p>
                <div className="composer-plan-impacts">
                  {editPlanImpacts.map((impact) => (
                    <div
                      key={impact.planId}
                      className={`composer-plan-impact${impact.blockedReason ? ' composer-plan-impact--blocked' : ''}`}
                    >
                      <strong>
                        {impact.title}
                        {' · '}
                        {impact.role === 'completed' ? '完成记录' : '计划依据'}
                      </strong>
                      <dl>
                        <dt>受影响期次</dt>
                        <dd>{impact.periodLabel}</dd>
                        <dt>间隔</dt>
                        <dd>
                          {impact.previousIntervalDays !== impact.nextIntervalDays &&
                          !impact.blockedReason ? (
                            <>
                              {impact.previousIntervalLabel}
                              {' → '}
                              <span className="composer-impact-change">{impact.nextIntervalLabel}</span>
                            </>
                          ) : (
                            impact.nextIntervalLabel
                          )}
                        </dd>
                        <dt>下次日期</dt>
                        <dd>
                          {impact.blockedReason ? (
                            '请先修正日期或正文'
                          ) : impact.nextDue !== impact.previousDue ? (
                            <>
                              {impact.previousDue}
                              {' → '}
                              <span className="composer-impact-change">{impact.nextDue}</span>
                            </>
                          ) : (
                            `${impact.previousDue}（不变）`
                          )}
                        </dd>
                      </dl>
                      {impact.blockedReason && (
                        <p className="composer-impact-blocked" role="alert">
                          {impact.blockedReason}
                        </p>
                      )}
                      {!impact.blockedReason && impact.note && <small>{impact.note}</small>}
                    </div>
                  ))}
                </div>
                <div className="confirm-stack">
                  <button
                    type="button"
                    className="primary"
                    disabled={saving || hasBlockedPlanImpact}
                    onClick={() => void executeSave()}
                  >
                    {saving ? '保存中…' : '确认保存修改'}
                  </button>
                  <button
                    type="button"
                    className="soft"
                    data-dialog-focus
                    disabled={saving}
                    onClick={() => setEditPlanConfirm(false)}
                  >
                    返回编辑
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </Sheet>
  )
}

export function suggestion(e: Entry) {
  const m = e.text.match(/(\d+|一|两|二|三|四|五|六|七|八|九|十)\s*(天|周|个月|年)后/)
  if (!m || e.date.length !== 10 || /没|取消|不再/.test(e.text)) return
  const n = Number(m[1]) || '〇一二三四五六七八九十'.indexOf(m[1].replace('两', '二'))
  if (n < 1 || n > 999) return
  const unit = m[2] as Unit
  return { unit, n, due: add(e.date, n, unit) }
}

function Detail({ e, memory, page }: { e: ComposerEntry; memory: boolean; page: Layer['page'] }) {
  const app = useApp()
  const { chains, plans, push, notify, clear, update, privateScope: vault, pref, entries, date } = app
  const { save: saveEntry, authenticate } = app

  const motif = resolveDetailMotif(e, memory)
  const [ignored, ignore] = useState(false)
  const [planMove, setPlanMove] = useState<PlanMoveMode>('move')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [recordDirty, setRecordDirty] = useState<boolean | null>(null)
  const busyRef = useRef(false)

  const syncVersion = app.journal.meta?.versions['entry/' + e.id]
  const hasEntryConflict = Boolean(
    app.journal.meta?.conflicts.some((r) => r.kind === 'entry' && r.id === e.id),
  )

  useEffect(() => {
    if (e.private || !app.journal.session) {
      setRecordDirty(null)
      return
    }
    let cancelled = false
    const ordinaryIds = new Set(entries.filter((item) => !item.private).map((item) => item.id))
    const { draftRemind: _dr, draftChain: _dc, ...rest } = e
    const rowValue = {
      ...rest,
      source: rest.source && ordinaryIds.has(rest.source) ? rest.source : undefined,
    }
    void fingerprint(rowValue)
      .then((hash) => {
        if (!cancelled) setRecordDirty(!syncVersion || syncVersion.hash !== hash)
      })
      .catch(() => {
        if (!cancelled) setRecordDirty(Boolean(app.journal.meta?.dirty))
      })
    return () => {
      cancelled = true
    }
  }, [e, entries, syncVersion?.hash, app.journal.session, app.journal.meta?.dirty])

  const attached = plans.filter((p) => p.source === e.id || p.completed?.includes(e.id))
  const completedAttached = plans.filter((p) => p.completed?.includes(e.id))
  const associated = chains.filter((c) => !c.hidden && c.ids.includes(e.id))
  const parent = entries.find((a) => a.id === e.source)

  async function remove(cancel: boolean) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setActionError('')
    try {
      const ok = await update((d) => ({
        ...d,
        entries: d.entries.filter((x) => x.id !== e.id),
        chains: d.chains.map((c) => ({ ...c, ids: c.ids.filter((id) => id !== e.id) })),
        plans: d.plans
          .filter((p) => !cancel || !attached.some((a) => a.id === p.id))
          .map((p) => ({
            ...p,
            source: p.source === e.id ? undefined : p.source,
            completed: p.completed?.filter((id) => id !== e.id),
          })),
      }))
      if (!ok) {
        setActionError('删除未完成，请重试')
        return
      }
      clear()
      notify('记录已删除')
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : '删除未完成，请重试')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  async function moveVisibility() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setActionError('')
    const toPrivate = !vault
    try {
      if (toPrivate) {
        const verified = await authenticate()
        if (!verified) {
          setActionError('未完成身份验证，记录仍保留在普通区')
          return
        }
      }
      const mode: PlanMoveMode =
        !toPrivate && planMove === 'move' ? 'detach' : attached.length ? planMove : 'move'
      const ok = await saveEntry({ ...e, private: toPrivate }, undefined, mode)
      if (!ok) {
        setActionError(toPrivate ? '移入私密区未完成，请重试' : '转为普通未完成，请重试')
        return
      }
      clear()
      notify(
        app.journal.session
          ? toPrivate
            ? navigator.onLine === false
              ? '本机已加密，待联网后验证私密同步'
              : '本机已加密，请在账号与同步中确认云端转换'
            : '已转为普通，等待同步'
          : toPrivate
            ? '已移入私密区'
            : '已转为普通',
      )
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : '操作未完成，请重试')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const toggleFlag = async (next: Entry, okText: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      if (!(await saveEntry(next))) return
      notify(okText)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  if (page === 'entryDelete') {
    return (
      <Sheet
        key="delete"
        title="删除记录？"
        onClose={() => {
          if (busyRef.current) return
          setActionError('')
          app.pop()
        }}
      >
        <div className="stack">
          <p>这条原文会从时间线、大事记与回顾中移除，删除后无法撤销。</p>
          {associated.length > 0 && (
            <p className="hint">关联事件链 · {associated.map((c) => c.name).join('、')}</p>
          )}
          {attached.length > 0 && (
            <p className="hint">关联计划 · {attached.map((a) => a.title).join('、')}</p>
          )}
          {completedAttached.length > 0 && (
            <div className="note">
              <strong>此记录关联已完成事项</strong>
              <p>删除后不会自动补记完成记录。</p>
            </div>
          )}
          {actionError && (
            <div className="composer-error" role="alert">
              <span>{actionError}</span>
            </div>
          )}
          <button
            type="button"
            className="primary"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void remove(false)}
          >
            {busy ? '处理中…' : attached.length ? '删除记录，保留独立计划' : '删除记录'}
          </button>
          {!!attached.length && (
            <button type="button" className="soft danger" disabled={busy} onClick={() => void remove(true)}>
              删除并取消关联计划
            </button>
          )}
          <button
            type="button"
            className="soft"
            disabled={busy}
            onClick={() => {
              setActionError('')
              app.pop()
            }}
          >
            返回详情
          </button>
        </div>
      </Sheet>
    )
  }

  if (page === 'entryVisibility') {
    const toPrivate = !vault
    return (
      <Sheet
        key="visibility"
        title={toPrivate ? '移入私密区？' : '转为普通？'}
        onClose={() => {
          if (busyRef.current) return
          setActionError('')
          app.pop()
        }}
      >
        <div className="stack">
          <p>
            {isNative
              ? toPrivate
                ? '验证身份后将移入私密区，解除原有事件链。其他设备联网前可能仍留有副本，已发出的内容无法追回。'
                : '这条记录将转入普通区并按账号设置同步，若已授权 AI，文字可能用于整理。原有私密关联不带出。'
              : toPrivate
                ? '网页演示不含加密，刷新后清空。原有事件链将解除。'
                : '将移至普通区，原有私密关联不会带出。'}
          </p>
          {associated.length > 0 && (
            <p className="hint">将解除事件链 · {associated.map((c) => c.name).join('、')}</p>
          )}
          {attached.length > 0 && (
            <div className="stack">
              <div aria-live="polite">
                {attached.map((plan) => (
                  <p className="hint" key={plan.id}>
                    <strong>{plan.title}</strong> · {transferSummary(plan, e, entries,
                      !toPrivate && planMove === 'move' ? 'detach' : planMove)}
                  </p>
                ))}
                {toPrivate && planMove === 'detach' && (
                  <p className="hint">普通区仍能看到计划名称、到期日及其他历史，可能推知这次活动。</p>
                )}
              </div>
              <div
                className="plan-move-options"
                role="radiogroup"
                aria-label="关联计划处理方式"
                onKeyDown={(ev) => {
                  const order: PlanMoveMode[] = toPrivate ? ['move', 'detach', 'cancel'] : ['move', 'cancel']
                  const idx = order.indexOf(planMove)
                  if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') {
                    ev.preventDefault()
                    ev.stopPropagation()
                    const next = order[(idx + 1) % order.length]
                    setPlanMove(next)
                    ev.currentTarget
                      .querySelectorAll<HTMLButtonElement>('[role="radio"]')
                      [order.indexOf(next)]?.focus()
                  } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') {
                    ev.preventDefault()
                    ev.stopPropagation()
                    const next = order[(idx - 1 + order.length) % order.length]
                    setPlanMove(next)
                    ev.currentTarget
                      .querySelectorAll<HTMLButtonElement>('[role="radio"]')
                      [order.indexOf(next)]?.focus()
                  }
                }}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={planMove === 'move'}
                  className="plan-move-option"
                  disabled={busy}
                  onClick={() => setPlanMove('move')}
                >
                  <span className="plan-move-radio" aria-hidden />
                  <span className="plan-move-copy">
                    <strong>{toPrivate ? '一并移入私密区' : '保留私密计划'}</strong>
                    <small>
                      {toPrivate
                        ? '关联计划随记录移入私密区，取消系统通知。'
                        : '解除关联，计划和历史仍保留在私密区。'}
                    </small>
                  </span>
                </button>
                {toPrivate && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={planMove === 'detach'}
                    className="plan-move-option"
                    disabled={busy}
                    onClick={() => setPlanMove('detach')}
                  >
                    <span className="plan-move-radio" aria-hidden />
                    <span className="plan-move-copy">
                      <strong>保留原区计划并解除关联</strong>
                      <small>计划留在{vault ? '私密区' : '普通区'}继续运行，仅断开与本条记录的引用。</small>
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  role="radio"
                  aria-checked={planMove === 'cancel'}
                  className="plan-move-option"
                  disabled={busy}
                  onClick={() => setPlanMove('cancel')}
                >
                  <span className="plan-move-radio" aria-hidden />
                  <span className="plan-move-copy">
                    <strong className="danger">取消关联计划</strong>
                    <small>移动本条记录，并取消上述关联计划。</small>
                  </span>
                </button>
              </div>
            </div>
          )}
          {actionError && (
            <div className="composer-error" role="alert">
              <span>{actionError}</span>
            </div>
          )}
          <div className="confirm-stack">
            <button
              type="button"
              className="primary"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => void moveVisibility()}
            >
              {busy ? '处理中…' : toPrivate ? '移入私密区' : '转为普通'}
            </button>
            <button
              type="button"
              className="soft"
              disabled={busy}
              onClick={() => {
                setActionError('')
                app.pop()
              }}
            >
              取消
            </button>
          </div>
        </div>
      </Sheet>
    )
  }

  const detailTags = [...new Set([e.object, e.action, ...(memory ? e.tags : [])].filter(Boolean))].join(' · ')
  const suggest = pref.ai && !ignored && !e.ignored && !attached.length && suggestion(e)
  return (
    <Sheet
      detail
      title="记录详情"
      right={
        <button className="link" onClick={() => push({ page: 'write', id: e.id })}>
          编辑
        </button>
      }
    >
      <div className="stack">
        <div className={memory ? 'receipt panorama' : 'receipt'}>
          <div aria-hidden className={'hero-color ' + motif} />
          {memory && <small className="hero-label">往年今日</small>}
          {memory && !e.icon ? <SectionArt name="memory" seed={e.date} /> : <Spot name={motif} />}
          <h2>{e.title || e.text.split(/[，。；]/)[0].slice(0, 22)}</h2>
          {memory ? (
            <span className="hero-tags">{+date.slice(0, 4) - +e.date.slice(0, 4)} 年前的今天</span>
          ) : (
            e.tags.length > 0 && <span className="hero-tags">{e.tags.join(' · ')}</span>
          )}
        </div>
        <div className="detail-body stack">
          <div className="between">
            <small>
              {nice(e.date)}　{e.time} · {vault ? '私密' : '普通'}
            </small>
            <button
              className="icon"
              aria-label="标记重要"
              aria-pressed={!!e.important}
              disabled={busy}
              onClick={() =>
                void toggleFlag(
                  { ...e, important: !e.important },
                  e.important ? '已取消重要标记' : '已标记为重要',
                )
              }
            >
              <Star size={21} color="var(--gold)" fill={e.important ? 'var(--gold)' : 'none'} />
            </button>
          </div>
          <p className="original">{e.text}</p>
          {!e.private && app.journal.session && (
            <div className="composer-sync-status">
              <small>
                {hasEntryConflict
                  ? '有冲突'
                  : recordDirty === false
                    ? '已同步'
                    : recordDirty === true
                      ? app.network.running
                        ? '同步中…'
                        : app.network.error
                          ? '同步失败'
                          : '待同步'
                      : !syncVersion
                        ? '待同步'
                        : '同步状态核对中'}
              </small>
              {!hasEntryConflict && recordDirty && app.network.error && !app.network.running && (
                <button type="button" className="link" onClick={() => void app.network.sync()}>
                  重试同步
                </button>
              )}
            </div>
          )}
          {!e.private && app.journal.session && <History key={e.id} entry={e} />}
          {!e.private &&
            !e.ignored &&
            [...(app.journal.providers?.results || []), ...(app.journal.meta?.results || [])]
              .filter((x) => x.id === e.id)
              .slice(0, 1)
              .map((item) => <Suggestion key={item.id} item={item} />)}
          {detailTags && (
            <div className="tags">
              <small>{detailTags}</small>
            </div>
          )}
          <div className="actions">
            <button className="primary" onClick={() => push({ page: 'write', source: e.id })}>
              <PencilLine size={18} />
              续记
            </button>
            <button className="soft" onClick={() => push({ page: 'rule', source: e.id })}>
              <Bell size={18} />
              设置提醒
            </button>
          </div>
          {suggest && (
            <div className="note">
              <strong>{isNative ? '本机整理' : '演示'} · 提醒建议</strong>
              <p>
                {suggest.n} {suggest.unit}后 · {suggest.due}
              </p>
              <div className="between">
                <button
                  className="link"
                  onClick={() =>
                    void update((d) => ({
                      ...d,
                      entries: d.entries.map((a) => (a.id === e.id ? { ...a, ignored: true } : a)),
                    })).then((ok) => {
                      if (ok) ignore(true)
                    })
                  }
                >
                  忽略
                </button>
              </div>
            </div>
          )}
          <div>
            {parent && (
              <Row
                onClick={(event) => push({ page: 'entry', id: parent.id, origin: event.currentTarget })}
                detail={parent.date}
              >
                续记自
              </Row>
            )}
            {associated.map((c) => (
              <Row
                key={c.id}
                icon={<Layers />}
                detail="事件链"
                onClick={(event) => push({ page: 'chain', id: c.id, origin: event.currentTarget })}
              >
                {c.name}
              </Row>
            ))}
            {attached.map((p) => (
              <Row
                key={p.id}
                onClick={(event) => push({ page: 'plan', id: p.id, origin: event.currentTarget })}
                detail="提醒"
              >
                {p.title}
              </Row>
            ))}
            <Row icon={<Plus />} onClick={() => push({ page: 'manage', source: e.id })}>
              加入事件链
            </Row>
            <Row
              icon={e.hidden ? <Eye /> : <EyeOff />}
              onClick={() =>
                void toggleFlag(
                  { ...e, hidden: !e.hidden },
                  e.hidden ? '已恢复回顾' : '不再回顾，原文和提醒仍保留',
                )
              }
            >
              {e.hidden ? '恢复回顾' : '不再回顾这条'}
            </Row>
            <Row
              icon={<LockKeyhole />}
              onClick={() => {
                push({ page: 'entryVisibility', id: e.id })
              }}
            >
              {vault ? '转为普通' : '移入私密区'}
            </Row>
            <Row
              danger
              icon={<Trash2 />}
              onClick={() => {
                setActionError('')
                push({ page: 'entryDelete', id: e.id })
              }}
            >
              删除记录
            </Row>
          </div>
        </div>
      </div>
    </Sheet>
  )
}

export function EntryLayers({ layer: l }: { layer: Layer }) {
  const app = useApp()
  const { entries, pop, notify } = app
  const { save: saveEntry } = app
  if (l.page === 'ocr')
    return (
      <Ocr
        entries={entries}
        onSave={async (e) => {
          if (!(await saveEntry(e))) throw new Error('保存未完成，请重试')
          notify('已保存这条')
        }}
        onClose={pop}
      />
    )
  if (l.page === 'write') return <Write l={l} />
  const e = entries.find((a) => a.id === l.id)
  return e ? (
    <Detail page={l.page} e={e as ComposerEntry} memory={!!l.origin?.matches('.peach')} />
  ) : (
    <Sheet title="记录详情">内容已更新</Sheet>
  )
}

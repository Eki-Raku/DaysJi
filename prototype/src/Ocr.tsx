import { useCallback, useEffect, useMemo, useRef, useState, type TouchEvent } from 'react'
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Lock,
  Maximize2,
  Merge,
  Plus,
  RotateCcw,
  Save,
  Scissors,
  SkipForward,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Entry } from './types'
import { isNative, scanPage } from './native'
import {
  formatDateLabel,
  formatLineRefs,
  isDateValid,
  parseOcrLines,
  parseTags,
  splitTextInTwo,
  type DatePrecision,
} from './ocrParse'
import './ocr.css'

type ItemStatus = 'pending' | 'saved' | 'skipped'
type VisibilityChoice = 'ordinary' | 'private' | null
type ScanSource = 'camera' | 'photos'

type DraftItem = {
  id: string
  lineRefs: number[]
  text: string
  date: string // YYYY-MM-DD | YYYY-MM | 待定
  precision: DatePrecision
  riskReason?: string
  dateConfirmed: boolean
  visibility: VisibilityChoice
  object: string
  action: string
  tagsText: string
  status: ItemStatus
  allowDuplicate?: boolean
}

type MemorySession = {
  image: string | null
  sourceLines: string[]
  headerYear: number | null
  items: DraftItem[]
}

const SAMPLE_LINES = [
  { lineNo: 1, text: '3/16 净水器换滤芯；厨房角阀有点渗水' },
  { lineNo: 2, text: '4月 体检复查甲状腺，指标正常' },
  { lineNo: 3, text: '？/？ 和老林喝咖啡，聊起明年搬家的打算' },
]

const MIN_ZOOM = 1
const MAX_ZOOM = 4
const ZOOM_STEP = 0.5

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  const parts = crypto.getRandomValues(new Uint32Array(4))
  return Array.from(parts, (part) => part.toString(16).padStart(8, '0')).join('')
}

function createSampleDraft(): DraftItem[] {
  return [
    {
      id: newId(),
      lineRefs: [1],
      text: '净水器换滤芯；厨房角阀有点渗水',
      date: '2025-03-16',
      precision: 'day',
      riskReason: '年份借用页眉「2025」，且含两件事建议核对或拆分',
      dateConfirmed: false,
      visibility: 'ordinary',
      object: '厨房净水器',
      action: '更换',
      tagsText: '居家',
      status: 'pending',
    },
    {
      id: newId(),
      lineRefs: [2],
      text: '体检复查甲状腺，指标正常',
      date: '2025-04',
      precision: 'month',
      riskReason: '仅识别到年月（日期未定），建议核对隐私范围',
      dateConfirmed: false,
      visibility: 'private',
      object: '我',
      action: '体检',
      tagsText: '健康',
      status: 'pending',
    },
    {
      id: newId(),
      lineRefs: [3],
      text: '和老林喝咖啡，聊起明年搬家的打算',
      date: '待定',
      precision: 'pending',
      riskReason: '缺少年份与日期，已设为「待定」，勿用拍摄日补齐',
      dateConfirmed: false,
      visibility: 'ordinary',
      object: '老林',
      action: '会面',
      tagsText: '朋友',
      status: 'pending',
    },
  ]
}

function createBlankDraft(): DraftItem {
  return {
    id: newId(),
    lineRefs: [],
    text: '',
    date: '待定',
    precision: 'pending',
    riskReason: '手动补录，请核对日期、文字并选择可见范围',
    dateConfirmed: false,
    visibility: null,
    object: '',
    action: '',
    tagsText: '',
    status: 'pending',
  }
}

function cloneSession(session: MemorySession): MemorySession {
  return {
    image: session.image,
    sourceLines: [...session.sourceLines],
    headerYear: session.headerYear,
    items: session.items.map((item) => ({ ...item, lineRefs: [...item.lineRefs] })),
  }
}

// 仅保存在内存中的草稿与原图，不写入任何持久化存储
let memorySession: MemorySession | null = null

function clearMemorySession() {
  memorySession = null
}

if (typeof window !== 'undefined') {
  window.addEventListener('daysji-lock', clearMemorySession)
}

function hasResumableSession(session: MemorySession | null): boolean {
  if (!session) return false
  if (session.items.some((i) => i.status === 'pending')) return true
  if (isNative && session.image) return true
  return false
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100))
}

function touchDistance(touches: React.TouchList): number {
  const a = touches[0]
  const b = touches[1]
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

export default function Ocr({
  onSave,
  onClose,
  entries,
}: {
  onSave: (e: Entry) => Promise<void> | void
  onClose: () => void
  entries: Entry[]
}) {
  const [hasResumePrompt, setHasResumePrompt] = useState<boolean>(() =>
    hasResumableSession(memorySession),
  )
  const [image, setImage] = useState<string | null>(() =>
    hasResumableSession(memorySession) ? memorySession?.image ?? null : null,
  )
  const [sourceLines, setSourceLines] = useState<string[]>(() =>
    hasResumableSession(memorySession) ? [...(memorySession?.sourceLines ?? [])] : [],
  )
  const [headerYear, setHeaderYear] = useState<number | null>(() =>
    hasResumableSession(memorySession) ? memorySession?.headerYear ?? null : null,
  )
  const [items, setItems] = useState<DraftItem[]>(() => {
    if (hasResumableSession(memorySession) && memorySession) {
      return memorySession.items.map((item) => ({ ...item, lineRefs: [...item.lineRefs] }))
    }
    return isNative ? [] : createSampleDraft()
  })
  const [activeId, setActiveId] = useState<string>(
    () => items.find((i) => i.status === 'pending')?.id ?? '',
  )
  const [expandedMeta, setExpandedMeta] = useState<Record<string, boolean>>({})
  const [showPaper, setShowPaper] = useState(true)
  const [showRawLines, setShowRawLines] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const [scanning, setScanning] = useState<ScanSource | null>(null)
  const [scanError, setScanError] = useState('')
  const [confirmRescan, setConfirmRescan] = useState<ScanSource | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [itemError, setItemError] = useState<{ id: string; message: string } | null>(null)
  const [feedback, setFeedback] = useState('')

  const sessionVersionRef = useRef(0)
  const savedIdsRef = useRef<Set<string>>(new Set())
  const inFlightIdsRef = useRef<Set<string>>(new Set())
  const pinchRef = useRef<{ distance: number; startZoom: number } | null>(null)
  const lockedRef = useRef(false)

  const pendingItems = useMemo(() => items.filter((i) => i.status === 'pending'), [items])
  const savedCount = useMemo(() => items.filter((i) => i.status === 'saved').length, [items])
  const skippedCount = useMemo(() => items.filter((i) => i.status === 'skipped').length, [items])

  const wipeAll = useCallback(() => {
    sessionVersionRef.current += 1
    lockedRef.current = true
    clearMemorySession()
    savedIdsRef.current.clear()
    inFlightIdsRef.current.clear()
    pinchRef.current = null
    setHasResumePrompt(false)
    setImage(null)
    setSourceLines([])
    setHeaderYear(null)
    setItems([])
    setActiveId('')
    setExpandedMeta({})
    setShowRawLines(false)
    setZoom(1)
    setFullscreen(false)
    setScanning(null)
    setScanError('')
    setConfirmRescan(null)
    setSavingId(null)
    setItemError(null)
    setFeedback('')
  }, [])

  // 监听原生锁定/后台事件，立即销毁内存原图与草稿
  useEffect(() => {
    const handleLock = () => {
      wipeAll()
    }
    window.addEventListener('daysji-lock', handleLock)
    return () => window.removeEventListener('daysji-lock', handleLock)
  }, [wipeAll])

  // 全屏预览按 Escape 关闭
  useEffect(() => {
    if (!fullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullscreen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullscreen])

  // 同步内存会话（仅在有未完成草稿或当前有待录原图时保留；全部处理完毕后立即清理）
  useEffect(() => {
    if (lockedRef.current) return
    const keepSession =
      pendingItems.length > 0 || (isNative && Boolean(image) && items.length === 0)
    if (keepSession) {
      memorySession = cloneSession({ image, sourceLines, headerYear, items })
    } else {
      clearMemorySession()
      if (isNative && items.length > 0 && pendingItems.length === 0 && image) {
        setImage(null)
        setFullscreen(false)
        setZoom(1)
      }
    }
  }, [items, pendingItems.length, image, sourceLines, headerYear])

  const activeItem = items.find((i) => i.id === activeId)

  const findDuplicate = (item: DraftItem): Entry | undefined => {
    if (item.visibility === null) return undefined
    if (item.precision === 'pending' || item.date === '待定' || !item.date) return undefined
    const wantPrivate = item.visibility === 'private'
    return entries.find((entry) => Boolean(entry.private) === wantPrivate && entry.date === item.date)
  }

  const updateItem = (id: string, patch: Partial<DraftItem>) => {
    setFeedback('')
    setItemError((prev) => (prev?.id === id ? null : prev))
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)))
  }

  const runScan = async (source: ScanSource) => {
    if (!isNative || scanning || savingId) return
    lockedRef.current = false
    const versionAtStart = sessionVersionRef.current
    setScanning(source)
    setScanError('')
    setFeedback('')
    setConfirmRescan(null)
    try {
      const result = await scanPage(source)
      if (sessionVersionRef.current !== versionAtStart) return
      if (!result) {
        setFeedback('已取消取图')
        return
      }
      const cleanLines = Array.isArray(result.lines) ? result.lines : []
      const parsed = parseOcrLines(cleanLines)
      const nextItems: DraftItem[] = parsed.items.map((p) => ({
        id: newId(),
        lineRefs: p.lineRefs,
        text: p.text,
        date: p.date,
        precision: p.precision,
        riskReason: p.riskReason,
        dateConfirmed: false,
        visibility: null,
        object: '',
        action: '',
        tagsText: '',
        status: 'pending',
      }))
      savedIdsRef.current.clear()
      inFlightIdsRef.current.clear()
      setImage(result.image || null)
      setSourceLines(cleanLines)
      setHeaderYear(parsed.headerYear)
      setItems(nextItems)
      setActiveId(nextItems[0]?.id ?? '')
      setExpandedMeta({})
      setShowPaper(true)
      setShowRawLines(false)
      setZoom(1)
      setFullscreen(false)
      setHasResumePrompt(false)
      setItemError(null)
      if (nextItems.length === 0) {
        setFeedback('未识别到文字，可放大原图后手动补录或重拍')
      } else {
        setFeedback(
          `已按日期拆分为 ${nextItems.length} 条，请逐条核对日期、文字并选择可见范围`,
        )
      }
    } catch (err) {
      if (sessionVersionRef.current !== versionAtStart) return
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : '未能完成识别，请重试或改用手动录入'
      setScanError(msg)
      setFeedback('')
    } finally {
      if (sessionVersionRef.current === versionAtStart) {
        setScanning(null)
      }
    }
  }

  const requestScan = (source: ScanSource) => {
    if (!isNative || scanning || savingId) return
    if (pendingItems.length > 0) {
      setConfirmRescan(source)
      return
    }
    void runScan(source)
  }

  const handleAddManual = () => {
    if (savingId) return
    lockedRef.current = false
    const next = createBlankDraft()
    setItems((prev) => [...prev, next])
    setActiveId(next.id)
    setFeedback('已添加一条空白草稿')
    setItemError(null)
  }

  const handlePrecisionChange = (item: DraftItem, precision: DatePrecision) => {
    let nextDate = item.date
    if (precision === 'pending') {
      nextDate = '待定'
    } else if (precision === 'month') {
      nextDate = /^\d{4}-\d{2}/.test(item.date) ? item.date.slice(0, 7) : ''
    } else {
      nextDate = /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : ''
    }
    updateItem(item.id, {
      precision,
      date: nextDate,
      dateConfirmed: precision === 'pending',
      allowDuplicate: false,
      riskReason: precision === 'pending' ? '缺少年份，将保留为「待定」，勿用拍摄日补齐' : undefined,
    })
  }

  const handleSplit = (item: DraftItem) => {
    if (savingId) return
    const parts = splitTextInTwo(item.text)
    if (!parts) {
      setFeedback('文字太短，暂无法拆分')
      return
    }
    const [first, second] = parts
    const secondItem: DraftItem = {
      id: newId(),
      lineRefs: [...item.lineRefs],
      text: second,
      date: item.date,
      precision: item.precision,
      riskReason: '拆分后请重新核对日期与归属',
      dateConfirmed: false,
      visibility: item.visibility,
      object: item.object,
      action: item.action,
      tagsText: item.tagsText,
      status: 'pending',
      allowDuplicate: false,
    }
    setItemError(null)
    setItems((prev) => {
      const idx = prev.findIndex((x) => x.id === item.id)
      if (idx === -1) return prev
      const next = [...prev]
      next[idx] = {
        ...item,
        text: first,
        riskReason: '拆分后请重新核对日期与归属',
        dateConfirmed: false,
        allowDuplicate: false,
      }
      next.splice(idx + 1, 0, secondItem)
      return next
    })
    setActiveId(item.id)
    setFeedback('已拆分为 2 条，请重新核对')
  }

  const handleMergeNext = (item: DraftItem) => {
    if (savingId) return
    const idx = items.findIndex((x) => x.id === item.id)
    const nextIdx = items.findIndex((x, i) => i > idx && x.status === 'pending')
    if (idx === -1 || nextIdx === -1) return
    const nextItem = items[nextIdx]
    const mergedTags = Array.from(
      new Set([...parseTags(item.tagsText), ...parseTags(nextItem.tagsText)]),
    ).join('、')
    const mergedRefs = Array.from(new Set([...item.lineRefs, ...nextItem.lineRefs])).sort(
      (a, b) => a - b,
    )
    const sameDate = item.date === nextItem.date && item.precision === nextItem.precision
    const sameVisibility = item.visibility === nextItem.visibility
    const merged: DraftItem = {
      ...item,
      lineRefs: mergedRefs,
      text: [item.text.trim(), nextItem.text.trim()].filter(Boolean).join('；'),
      tagsText: mergedTags,
      visibility: sameVisibility ? item.visibility : null,
      riskReason: !sameVisibility
        ? '合并条目可见范围不一致，请重新选择普通或私密并核对日期'
        : sameDate
          ? '已合并相邻条目，请核对归属'
          : '已合并不同日期条目，请核对日期与归属',
      dateConfirmed: false,
      allowDuplicate: false,
    }
    setItemError(null)
    setItems((prev) =>
      prev.filter((x) => x.id !== nextItem.id).map((x) => (x.id === item.id ? merged : x)),
    )
    setActiveId(item.id)
    setFeedback(
      sameVisibility ? '已合并下一条，请重新核对' : '已合并下一条，请重新选择可见范围并核对',
    )
  }

  const handleSaveItem = async (item: DraftItem) => {
    if (
      savedIdsRef.current.has(item.id) ||
      inFlightIdsRef.current.has(item.id) ||
      item.status === 'saved' ||
      savingId
    ) {
      return
    }
    const cleanText = item.text.trim()
    if (!cleanText) {
      const message = '请先填写正文'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }
    if (!isDateValid(item.date, item.precision)) {
      const message = '请先补全有效日期，或设为「待定」'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }
    if (!item.dateConfirmed) {
      const message = '请先点击「确认日期」完成日期核对'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }
    if (item.visibility === null) {
      const message = '请先明确选择可见范围：普通或私密'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }
    const dup = findDuplicate(item)
    if (dup && !item.allowDuplicate) {
      const message = '当前范围已有同日记录，请选择「保留同日不同事件」或「跳过重复」'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }

    const versionAtStart = sessionVersionRef.current
    const entry: Entry = {
      id: item.id,
      date: item.precision === 'pending' ? '待定' : item.date,
      time: '',
      text: cleanText,
      tags: parseTags(item.tagsText),
      object: item.object.trim(),
      action: item.action.trim(),
      private: item.visibility === 'private' ? true : undefined,
      source: isNative ? '纸页识别' : '纸页校对样例',
    }

    inFlightIdsRef.current.add(item.id)
    setSavingId(item.id)
    setItemError(null)
    setFeedback('')

    try {
      await onSave(entry)
      if (sessionVersionRef.current !== versionAtStart) return
      savedIdsRef.current.add(item.id)
      const nextPending = items.find((x) => x.id !== item.id && x.status === 'pending')
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: 'saved' as const } : x)))
      setActiveId(nextPending?.id ?? '')
      setFeedback(`已保存至${item.visibility === 'private' ? '私密区' : '普通区'}`)
    } catch (err) {
      if (sessionVersionRef.current !== versionAtStart) return
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : '保存失败，请重试（内容已保留）'
      setItemError({ id: item.id, message })
      setFeedback(message)
      setActiveId(item.id)
    } finally {
      inFlightIdsRef.current.delete(item.id)
      if (sessionVersionRef.current === versionAtStart) {
        setSavingId((curr) => (curr === item.id ? null : curr))
      }
    }
  }

  const handleSkipItem = (item: DraftItem) => {
    if (savingId) return
    setItemError((prev) => (prev?.id === item.id ? null : prev))
    const nextPending = items.find((x) => x.id !== item.id && x.status === 'pending')
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: 'skipped' as const } : x)))
    setActiveId(nextPending?.id ?? '')
    setFeedback('已跳过该条，可随时恢复')
  }

  const handlePauseDraft = () => {
    if (savingId) return
    const keepSession =
      pendingItems.length > 0 || (isNative && Boolean(image) && items.length === 0)
    memorySession = keepSession ? cloneSession({ image, sourceLines, headerYear, items }) : null
    onClose()
  }

  const handleDiscardAndReset = () => {
    if (savingId) return
    clearMemorySession()
    savedIdsRef.current.clear()
    inFlightIdsRef.current.clear()
    setItemError(null)
    setScanError('')
    setConfirmRescan(null)
    setZoom(1)
    setFullscreen(false)
    setExpandedMeta({})
    setHasResumePrompt(false)
    if (isNative) {
      setImage(null)
      setSourceLines([])
      setHeaderYear(null)
      setItems([])
      setActiveId('')
      setFeedback('')
    } else {
      const fresh = createSampleDraft()
      setItems(fresh)
      setActiveId(fresh[0].id)
      setFeedback('已重置为三行示例')
    }
  }

  const handleDiscardAndClose = () => {
    if (savingId) return
    wipeAll()
    onClose()
  }

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      pinchRef.current = { distance: touchDistance(e.touches), startZoom: zoom }
    }
  }

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchRef.current && pinchRef.current.distance > 0) {
      const scale = touchDistance(e.touches) / pinchRef.current.distance
      setZoom(clampZoom(pinchRef.current.startZoom * scale))
    }
  }

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) {
      pinchRef.current = null
    }
  }

  const handleToggleDoubleZoom = () => {
    setZoom((z) => (z > 1 ? 1 : 2))
  }

  const renderZoomToolbar = () => (
    <div className="ocr-zoom-bar" role="group" aria-label="原图缩放">
      <button
        type="button"
        className="ocr-btn ocr-btn--icon"
        aria-label="缩小原图"
        disabled={zoom <= MIN_ZOOM}
        onClick={() => setZoom((z) => clampZoom(z - ZOOM_STEP))}
      >
        <ZoomOut size={16} aria-hidden="true" />
      </button>
      <span className="ocr-zoom-value">{Math.round(zoom * 100)}%</span>
      <button
        type="button"
        className="ocr-btn ocr-btn--icon"
        aria-label="放大原图"
        disabled={zoom >= MAX_ZOOM}
        onClick={() => setZoom((z) => clampZoom(z + ZOOM_STEP))}
      >
        <ZoomIn size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ocr-btn ocr-btn--subtle"
        disabled={zoom === 1}
        onClick={() => setZoom(1)}
      >
        还原
      </button>
    </div>
  )

  const renderImageCard = () => {
    if (!isNative || !image) return null
    return (
      <section className="ocr-note-card" aria-label="待校对原图">
        <div className="ocr-note-head">
          <div className="ocr-note-head-left">
            <span className="ocr-note-header-label">纸页原图</span>
            {headerYear !== null && (
              <span className="ocr-sample-tag">页眉年份：{headerYear}</span>
            )}
          </div>
          <div className="ocr-note-head-actions">
            <button
              type="button"
              className="ocr-btn ocr-btn--link"
              onClick={() => setFullscreen(true)}
            >
              <Maximize2 size={14} aria-hidden="true" />
              <span>全屏</span>
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--link"
              onClick={() => setShowPaper((v) => !v)}
            >
              {showPaper ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
              <span>{showPaper ? '收起' : '展开'}</span>
            </button>
          </div>
        </div>

        {showPaper ? (
          <>
            {renderZoomToolbar()}
            <div
              className="ocr-image-viewport"
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onDoubleClick={handleToggleDoubleZoom}
            >
              <img
                src={image}
                alt="待校对的纸质笔记原图"
                className="ocr-image"
                style={{ width: `${zoom * 100}%` }}
                draggable={false}
              />
            </div>
            <p className="ocr-note-hint">双击或双指可缩放，拖动可查看细节</p>
          </>
        ) : (
          <p className="ocr-note-hint">
            {activeItem && activeItem.lineRefs.length > 0
              ? `当前对应${formatLineRefs(activeItem.lineRefs)}`
              : '已收起原图，可点「展开」随时对照'}
          </p>
        )}

        {sourceLines.length > 0 && (
          <div className="ocr-raw-lines-wrap">
            <button
              type="button"
              className="ocr-btn ocr-btn--link"
              onClick={() => setShowRawLines((v) => !v)}
            >
              {showRawLines ? (
                <ChevronUp size={14} aria-hidden="true" />
              ) : (
                <ChevronDown size={14} aria-hidden="true" />
              )}
              <span>
                {showRawLines ? '收起识别原文' : `查看识别原文（${sourceLines.length} 行）`}
              </span>
            </button>
            {showRawLines && (
              <div className="ocr-raw-lines">
                {sourceLines.map((lineText, idx) => {
                  const lineNo = idx + 1
                  if (!lineText.trim()) return null
                  const linked = items.filter((it) => it.lineRefs.includes(lineNo))
                  const allDone = linked.length > 0 && linked.every((it) => it.status !== 'pending')
                  const isActive = Boolean(activeItem?.lineRefs.includes(lineNo))
                  return (
                    <button
                      key={lineNo}
                      type="button"
                      className={`ocr-note-line${isActive ? ' ocr-note-line--active' : ''}${allDone ? ' ocr-note-line--done' : ''}`}
                      aria-pressed={isActive}
                      onClick={() => {
                        const target = linked.find((it) => it.status === 'pending') ?? linked[0]
                        if (target) setActiveId(target.id)
                      }}
                    >
                      <span className="ocr-note-num">{lineNo}.</span>
                      <span>{lineText}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </section>
    )
  }

  const renderSamplePaper = () => (
    <section className="ocr-note-card" aria-label="旧笔记样例">
      <div className="ocr-note-head">
        <span className="ocr-note-header-label">旧笔记纸页 · 仅样例（非真实识别）</span>
        <button
          type="button"
          className="ocr-btn ocr-btn--link"
          onClick={() => setShowPaper((v) => !v)}
        >
          {showPaper ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
          <span>{showPaper ? '收起整页' : '查看整页'}</span>
        </button>
      </div>

      {showPaper ? (
        <div className="ocr-note-paper">
          <div className="ocr-note-margin">
            <span>页眉：2025</span>
            <span>仅样例</span>
          </div>
          {SAMPLE_LINES.map((line) => {
            const linked = items.filter((it) => it.lineRefs.includes(line.lineNo))
            const allDone = linked.length > 0 && linked.every((it) => it.status !== 'pending')
            const isActive = Boolean(activeItem?.lineRefs.includes(line.lineNo))
            return (
              <button
                key={line.lineNo}
                type="button"
                className={`ocr-note-line${isActive ? ' ocr-note-line--active' : ''}${allDone ? ' ocr-note-line--done' : ''}`}
                aria-pressed={isActive}
                onClick={() => {
                  const target = linked.find((it) => it.status === 'pending') ?? linked[0]
                  if (target) setActiveId(target.id)
                }}
              >
                <span className="ocr-note-num">{line.lineNo}.</span>
                <span>{line.text}</span>
              </button>
            )
          })}
        </div>
      ) : (
        <p className="ocr-note-hint">
          当前对应第 {activeItem?.lineRefs[0] ?? 1} 行：
          {SAMPLE_LINES[(activeItem?.lineRefs[0] ?? 1) - 1]?.text}
        </p>
      )}
    </section>
  )

  const renderFullscreenViewer = () => {
    if (!fullscreen || !image) return null
    return (
      <div className="ocr-fullscreen" role="dialog" aria-modal="true" aria-label="原图全屏缩放">
        <div className="ocr-fullscreen-top">
          <span className="ocr-fullscreen-title">原图对照</span>
          <button
            type="button"
            className="ocr-btn ocr-btn--subtle"
            onClick={() => setFullscreen(false)}
          >
            <X size={16} aria-hidden="true" />
            <span>关闭</span>
          </button>
        </div>
        <div className="ocr-fullscreen-controls">{renderZoomToolbar()}</div>
        <div
          className="ocr-fullscreen-viewport"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onDoubleClick={handleToggleDoubleZoom}
        >
          <img
            src={image}
            alt="待校对的纸质笔记原图"
            className="ocr-image"
            style={{ width: `${zoom * 100}%` }}
            draggable={false}
          />
        </div>
      </div>
    )
  }

  if (hasResumePrompt) {
    return (
      <div className="ocr-root">
        <div className="ocr-resume-card">
          <div className="ocr-resume-title">
            <RotateCcw size={16} aria-hidden="true" />
            <span>发现未完成的纸页校对草稿</span>
          </div>
          <p className="ocr-resume-desc">
            {pendingItems.length > 0
              ? `剩余 ${pendingItems.length} 条待核对（已保存 ${savedCount} · 已跳过 ${skippedCount}）。`
              : '已保留上次拍摄的原图，尚未录入条目。'}
            草稿仅保存在内存，未确认前不会进入搜索或同步。
          </p>
          <div className="ocr-actions-row">
            <button
              type="button"
              className="ocr-btn ocr-btn--primary"
              onClick={() => {
                setHasResumePrompt(false)
                setActiveId(pendingItems[0]?.id ?? '')
              }}
            >
              继续草稿
            </button>
            <button type="button" className="ocr-btn" onClick={handleDiscardAndReset}>
              {isNative ? '放弃并重拍' : '重新开始'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  // 原生端空态：禁止预塞样例，引导真实拍照或从相册选择
  if (isNative && !image && items.length === 0) {
    return (
      <div className="ocr-root">
        <section className="ocr-capture-card" aria-label="获取纸质笔记">
          <div className="ocr-capture-icon">
            <Camera size={28} aria-hidden="true" />
          </div>
          <h3 className="ocr-capture-title">拍摄或选择笔记页</h3>
          <p className="ocr-capture-desc">
            图片仅在本机识别与校对，不会自动上传或写入相册。逐条确认日期、文字和普通／私密后才保存。
          </p>
          {scanError && (
            <div className="ocr-error-box" role="alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{scanError}</span>
            </div>
          )}
          <div className="ocr-capture-actions">
            <button
              type="button"
              className="ocr-btn ocr-btn--primary ocr-btn--block"
              disabled={Boolean(scanning)}
              onClick={() => requestScan('camera')}
            >
              <Camera size={18} aria-hidden="true" />
              <span>{scanning === 'camera' ? '正在识别…' : '拍照识别'}</span>
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--soft ocr-btn--block"
              disabled={Boolean(scanning)}
              onClick={() => requestScan('photos')}
            >
              <ImageIcon size={18} aria-hidden="true" />
              <span>{scanning === 'photos' ? '正在识别…' : '从相册选择'}</span>
            </button>
          </div>
          <button
            type="button"
            className="ocr-btn ocr-btn--link"
            disabled={Boolean(scanning)}
            onClick={handleAddManual}
          >
            <Plus size={14} aria-hidden="true" />
            <span>跳过拍照，手动录入一条</span>
          </button>
          {feedback && (
            <p className="ocr-feedback" role="status" aria-live="polite">
              {feedback}
            </p>
          )}
        </section>
      </div>
    )
  }

  return (
    <div className="ocr-root">
      <div className="ocr-meta-bar">
        {isNative ? (
          <div className="ocr-rescan-actions">
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              disabled={Boolean(scanning) || Boolean(savingId)}
              onClick={() => requestScan('camera')}
            >
              <Camera size={14} aria-hidden="true" />
              <span>{scanning === 'camera' ? '识别中…' : '重拍'}</span>
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              disabled={Boolean(scanning) || Boolean(savingId)}
              onClick={() => requestScan('photos')}
            >
              <ImageIcon size={14} aria-hidden="true" />
              <span>{scanning === 'photos' ? '识别中…' : '相册'}</span>
            </button>
          </div>
        ) : (
          <span className="ocr-sample-tag">仅样例 · 文字校对演示</span>
        )}
        <span className="ocr-progress">
          待核对 {pendingItems.length} · 已存 {savedCount} · 跳过 {skippedCount}
        </span>
      </div>

      {confirmRescan && (
        <div className="ocr-dup-box" role="alertdialog" aria-label="确认更换纸页">
          <div className="ocr-dup-title">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>当前还有 {pendingItems.length} 条未核对</span>
          </div>
          <p className="ocr-dup-excerpt">
            换页将清空当前未保存的草稿与原图；已经保存的记录不受影响。
          </p>
          <div className="ocr-actions-row">
            <button type="button" className="ocr-btn" onClick={() => setConfirmRescan(null)}>
              取消
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              onClick={() => void runScan(confirmRescan)}
            >
              {confirmRescan === 'camera' ? '继续重拍' : '继续选图'}
            </button>
          </div>
        </div>
      )}

      {scanError && (
        <div className="ocr-error-box" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{scanError}</span>
        </div>
      )}

      {isNative ? renderImageCard() : renderSamplePaper()}

      {feedback && (
        <p className="ocr-feedback" role="status" aria-live="polite">
          {feedback}
        </p>
      )}

      {items.length === 0 ? (
        <div className="ocr-done-card">
          <ImageIcon size={24} aria-hidden="true" />
          <p className="ocr-done-title">未识别到文字</p>
          <p className="ocr-done-desc">可放大查看原图后手动补录，或重新拍摄／换一张照片。</p>
          <div className="ocr-actions-row ocr-actions-row--fill">
            <button type="button" className="ocr-btn ocr-btn--primary" onClick={handleAddManual}>
              <Plus size={16} aria-hidden="true" />
              <span>手动补一条</span>
            </button>
            <button
              type="button"
              className="ocr-btn"
              disabled={Boolean(scanning)}
              onClick={() => requestScan('camera')}
            >
              重拍
            </button>
          </div>
        </div>
      ) : pendingItems.length === 0 ? (
        <div className="ocr-done-card">
          <Check size={24} aria-hidden="true" />
          <p className="ocr-done-title">本次校对已完成</p>
          <p className="ocr-done-desc">
            已保存 {savedCount} 条，跳过 {skippedCount} 条。原图与残余内存草稿已清理。
          </p>
          <div className="ocr-actions-row ocr-actions-row--fill">
            <button type="button" className="ocr-btn ocr-btn--primary" onClick={onClose}>
              返回
            </button>
            {isNative ? (
              <button
                type="button"
                className="ocr-btn"
                disabled={Boolean(scanning)}
                onClick={() => requestScan('camera')}
              >
                再拍一页
              </button>
            ) : (
              <button type="button" className="ocr-btn" onClick={handleDiscardAndReset}>
                再试一遍样例
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="ocr-list">
          {items.map((item, idx) => {
            if (item.status !== 'pending') {
              return (
                <div key={item.id} className="ocr-item ocr-item--compact">
                  <div className="ocr-compact-main">
                    <span className="ocr-compact-status">
                      {item.status === 'saved' ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <SkipForward size={14} aria-hidden="true" />
                      )}
                      {item.status === 'saved'
                        ? `已保存 · ${item.visibility === 'private' ? '私密' : '普通'}`
                        : '已跳过'}
                    </span>
                    <span className="ocr-compact-text">
                      {formatDateLabel(item.date, item.precision)} · {item.text}
                    </span>
                  </div>
                  {item.status === 'skipped' && (
                    <button
                      type="button"
                      className="ocr-btn ocr-btn--subtle"
                      disabled={Boolean(savingId)}
                      onClick={() => {
                        updateItem(item.id, { status: 'pending' })
                        setActiveId(item.id)
                      }}
                    >
                      <Undo2 size={14} aria-hidden="true" />
                      <span>恢复</span>
                    </button>
                  )}
                </div>
              )
            }

            const isActive = activeId === item.id
            const isSavingThis = savingId === item.id
            const busy = Boolean(savingId)
            const canMergeNext = items.slice(idx + 1).some((x) => x.status === 'pending')
            const duplicate = findDuplicate(item)
            const metaOpen = Boolean(expandedMeta[item.id])
            const thisError = itemError?.id === item.id ? itemError.message : ''

            return (
              <article
                key={item.id}
                className={`ocr-item${isActive ? ' ocr-item--active' : ''}`}
                onClick={() => setActiveId(item.id)}
              >
                <div className="ocr-item-head">
                  <span className="ocr-index">
                    条目 {idx + 1}（{formatLineRefs(item.lineRefs)}）
                  </span>
                  {item.dateConfirmed ? (
                    <span className="ocr-ok-badge">
                      <Check size={12} aria-hidden="true" />
                      日期已核对
                    </span>
                  ) : (
                    <span className="ocr-risk-badge">
                      <AlertTriangle size={12} aria-hidden="true" />
                      待核对
                    </span>
                  )}
                </div>

                {(item.riskReason || !item.dateConfirmed) && (
                  <div className="ocr-risk-box">
                    <p className="ocr-risk-note">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>{item.riskReason ?? '请核对日期精度后确认'}</span>
                    </p>
                    {!item.dateConfirmed && (
                      <div>
                        <button
                          type="button"
                          className="ocr-btn ocr-btn--subtle"
                          disabled={busy || !isDateValid(item.date, item.precision)}
                          onClick={(e) => {
                            e.stopPropagation()
                            updateItem(item.id, { dateConfirmed: true, riskReason: undefined })
                          }}
                        >
                          <Check size={14} aria-hidden="true" />
                          <span>确认日期：{formatDateLabel(item.date, item.precision)}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="ocr-date-row">
                  <span className="ocr-label">
                    <span>
                      <Calendar size={12} aria-hidden="true" /> 日期与精度
                    </span>
                    <span className="ocr-date-value">
                      {formatDateLabel(item.date, item.precision)}
                    </span>
                  </span>
                  <div className="ocr-segmented" role="group" aria-label="日期精度">
                    {(
                      [
                        ['day', '具体日期'],
                        ['month', '仅年月'],
                        ['pending', '待定'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={busy}
                        className={`ocr-seg-btn${item.precision === mode ? ' ocr-seg-btn--active' : ''}`}
                        aria-pressed={item.precision === mode}
                        onClick={() => handlePrecisionChange(item, mode)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {item.precision === 'day' && (
                    <input
                      type="date"
                      className="ocr-input"
                      aria-label="选择具体日期"
                      disabled={busy}
                      value={item.date}
                      onChange={(e) =>
                        updateItem(item.id, {
                          date: e.target.value,
                          dateConfirmed: Boolean(e.target.value),
                          allowDuplicate: false,
                          riskReason: undefined,
                        })
                      }
                    />
                  )}
                  {item.precision === 'month' && (
                    <input
                      type="month"
                      className="ocr-input"
                      aria-label="选择年月"
                      disabled={busy}
                      value={item.date}
                      onChange={(e) =>
                        updateItem(item.id, {
                          date: e.target.value,
                          dateConfirmed: Boolean(e.target.value),
                          allowDuplicate: false,
                          riskReason: undefined,
                        })
                      }
                    />
                  )}
                  {item.precision === 'pending' && (
                    <div className="ocr-pending-date-note">
                      将保存为「待定」（年份待定），不使用今天或拍摄日期补齐。
                    </div>
                  )}
                </div>

                <div className="ocr-field-group">
                  <label className="ocr-label" htmlFor={`ocr-text-${item.id}`}>
                    识别文字（可编辑）
                  </label>
                  <textarea
                    id={`ocr-text-${item.id}`}
                    className="ocr-textarea"
                    disabled={busy}
                    value={item.text}
                    onChange={(e) => updateItem(item.id, { text: e.target.value })}
                  />
                </div>

                <div className="ocr-field-group">
                  <span className="ocr-label">
                    <span>可见范围（必选）</span>
                    {item.visibility === null && (
                      <span className="ocr-required-tag">未选择</span>
                    )}
                  </span>
                  <div className="ocr-segmented" role="group" aria-label="可见范围">
                    <button
                      type="button"
                      disabled={busy}
                      className={`ocr-seg-btn${item.visibility === 'ordinary' ? ' ocr-seg-btn--active' : ''}`}
                      aria-pressed={item.visibility === 'ordinary'}
                      onClick={() =>
                        updateItem(item.id, { visibility: 'ordinary', allowDuplicate: false })
                      }
                    >
                      <BookOpen size={14} aria-hidden="true" />
                      <span>普通</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className={`ocr-seg-btn${item.visibility === 'private' ? ' ocr-seg-btn--active' : ''}`}
                      aria-pressed={item.visibility === 'private'}
                      onClick={() =>
                        updateItem(item.id, { visibility: 'private', allowDuplicate: false })
                      }
                    >
                      <Lock size={14} aria-hidden="true" />
                      <span>私密</span>
                    </button>
                  </div>
                  {item.visibility === 'private' && (
                    <p className="ocr-privacy-note">
                      <Lock size={12} aria-hidden="true" />
                      <span>
                        {isNative
                          ? '保存时将通过系统验证写入私密区'
                          : '原型仅内存模拟私密，无需鉴权'}
                      </span>
                    </p>
                  )}
                </div>

                <div className="ocr-tools-row">
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--subtle"
                    disabled={busy}
                    onClick={() => handleSplit(item)}
                  >
                    <Scissors size={14} aria-hidden="true" />
                    <span>拆分</span>
                  </button>
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--subtle"
                    disabled={busy || !canMergeNext}
                    onClick={() => handleMergeNext(item)}
                  >
                    <Merge size={14} aria-hidden="true" />
                    <span>合并下一条</span>
                  </button>
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--link"
                    disabled={busy}
                    onClick={() =>
                      setExpandedMeta((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                    }
                  >
                    {metaOpen ? (
                      <ChevronUp size={14} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={14} aria-hidden="true" />
                    )}
                    <span>{metaOpen ? '收起属性' : '对象/标签'}</span>
                  </button>
                </div>

                {metaOpen && (
                  <div className="ocr-meta-grid">
                    <div className="ocr-field-group">
                      <label className="ocr-label" htmlFor={`ocr-obj-${item.id}`}>
                        对象
                      </label>
                      <input
                        id={`ocr-obj-${item.id}`}
                        className="ocr-input"
                        disabled={busy}
                        value={item.object}
                        placeholder="人或物"
                        onChange={(e) => updateItem(item.id, { object: e.target.value })}
                      />
                    </div>
                    <div className="ocr-field-group">
                      <label className="ocr-label" htmlFor={`ocr-act-${item.id}`}>
                        动作
                      </label>
                      <input
                        id={`ocr-act-${item.id}`}
                        className="ocr-input"
                        disabled={busy}
                        value={item.action}
                        placeholder="做了什么"
                        onChange={(e) => updateItem(item.id, { action: e.target.value })}
                      />
                    </div>
                    <div className="ocr-field-group ocr-meta-span">
                      <label className="ocr-label" htmlFor={`ocr-tags-${item.id}`}>
                        标签（顿号或逗号分隔）
                      </label>
                      <input
                        id={`ocr-tags-${item.id}`}
                        className="ocr-input"
                        disabled={busy}
                        value={item.tagsText}
                        placeholder="如：居家、健康"
                        onChange={(e) => updateItem(item.id, { tagsText: e.target.value })}
                      />
                    </div>
                  </div>
                )}

                {duplicate && !item.allowDuplicate && (
                  <div className="ocr-dup-box">
                    <div className="ocr-dup-title">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>
                        当前{item.visibility === 'private' ? '私密区' : '普通区'}已有同日记录
                      </span>
                    </div>
                    <p className="ocr-dup-excerpt">
                      {duplicate.date}：{duplicate.text}
                    </p>
                    <div className="ocr-actions-row">
                      <button
                        type="button"
                        className="ocr-btn ocr-btn--subtle"
                        disabled={busy}
                        onClick={() => updateItem(item.id, { allowDuplicate: true })}
                      >
                        保留同日不同事件
                      </button>
                      <button
                        type="button"
                        className="ocr-btn ocr-btn--subtle"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          handleSkipItem(item)
                        }}
                      >
                        跳过重复
                      </button>
                    </div>
                  </div>
                )}

                {thisError && (
                  <div className="ocr-error-box" role="alert">
                    <AlertTriangle size={14} aria-hidden="true" />
                    <span>{thisError}</span>
                  </div>
                )}

                <div className="ocr-actions-row">
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--primary"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation()
                      void handleSaveItem(item)
                    }}
                  >
                    <Check size={16} aria-hidden="true" />
                    <span>
                      {isSavingThis
                        ? '正在保存…'
                        : item.visibility === 'private'
                          ? '保存这条（私密）'
                          : item.visibility === 'ordinary'
                            ? '保存这条（普通）'
                            : '保存这条'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="ocr-btn"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleSkipItem(item)
                    }}
                  >
                    跳过
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {pendingItems.length > 0 && (
        <div className="ocr-footer">
          <button
            type="button"
            className="ocr-btn"
            disabled={Boolean(savingId)}
            onClick={handlePauseDraft}
          >
            <Save size={14} aria-hidden="true" />
            <span>留作草稿</span>
          </button>
          {isNative ? (
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              disabled={Boolean(savingId)}
              onClick={handleAddManual}
            >
              <Plus size={14} aria-hidden="true" />
              <span>补一条</span>
            </button>
          ) : (
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              disabled={Boolean(savingId)}
              onClick={handleDiscardAndReset}
            >
              重置样例
            </button>
          )}
          <button
            type="button"
            className="ocr-btn ocr-btn--link"
            disabled={Boolean(savingId)}
            onClick={handleDiscardAndClose}
          >
            放弃草稿
          </button>
          <p className="ocr-footer-hint">未确认条目仅留内存草稿，不参与搜索或同步。</p>
        </div>
      )}

      {renderFullscreenViewer()}
    </div>
  )
}

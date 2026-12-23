import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent,
} from 'react'
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Crop,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Lock,
  Maximize2,
  Merge,
  Plus,
  RotateCcw,
  RotateCw,
  Save,
  ScanLine,
  Scissors,
  SkipForward,
  SlidersHorizontal,
  SquareDashedMousePointer,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Entry } from './types'
import { isNative, native, scanPage } from './native'
import { useApp } from './store'
import {
  formatDateLabel,
  formatLineRefs,
  getRiskFlagLabel,
  isDateValid,
  parseOcrLines,
  parseTags,
  splitTextInTwo,
  type DatePrecision,
  type RiskFlag,
} from './ocrParse'
import {
  buildEntryFingerprint,
  clamp01,
  defaultCropBox,
  defaultQuad,
  getUnionBox,
  isMeaningfulBox,
  isSimilarEntryText,
  isUnsupportedScanImageError,
  isValidConvexQuad,
  normalizeBoxes,
  normalizeRect,
  parseImportDraft,
  serializeImportDraft,
  type NormalizedBox,
  type Point,
  type Quad,
  type RawBox,
} from './ocrGeometry'
import { cropNormalizedRegion, generateSamplePaperAsset, perspectiveWarpImage, rotateImage } from './ocrImage'
import './ocr.css'

type ItemStatus = 'pending' | 'saved' | 'skipped'
type VisibilityChoice = 'ordinary' | 'private' | null
type ScanSource = 'camera' | 'photos'
type AdjustTab = 'crop' | 'rotate' | 'perspective'

type ImportStore = {
  readImport?: () => Promise<string | null>
  saveImport?: (text: string | null) => Promise<boolean>
}

type DraftItem = {
  id: string
  lineRefs: number[]
  manualBox?: NormalizedBox | null
  text: string
  date: string // YYYY-MM-DD | YYYY-MM | 待定
  precision: DatePrecision
  riskReason?: string
  riskFlags?: RiskFlag[]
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
  originalImage: string | null
  sourceLines: string[]
  rawBoxes: (RawBox | null)[]
  headerYear: number | null
  items: DraftItem[]
  savedEntryIds: string[]
  savedFingerprints: string[]
}

type DuplicateMatch = {
  kind: 'exact' | 'similar' | 'same-day'
  entry: Entry
}

type PendingRegion = {
  box: NormalizedBox
  preview: string
}

const SAMPLE_LINES = [
  { lineNo: 1, text: '3.16 看房；河畔路两室采光不错' },
  { lineNo: 2, text: '4.20 签约，准备下月搬家' },
  { lineNo: 3, text: '？/？ 体检复查甲状腺，指标正常' },
]

const MIN_ZOOM = 1
const MAX_ZOOM = 4
const ZOOM_STEP = 0.5
const QUAD_LABELS = ['左上', '右上', '右下', '左下'] as const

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
      text: '看房；河畔路两室采光不错',
      date: '2019-03-16',
      precision: 'day',
      riskReason: '年份借用页眉「2019」，且含两件事建议核对或拆分',
      riskFlags: ['borrowed-year', 'multi-clause'],
      dateConfirmed: false,
      visibility: 'ordinary',
      object: '河畔路房子',
      action: '看房',
      tagsText: '住房',
      status: 'pending',
    },
    {
      id: newId(),
      lineRefs: [2],
      text: '签约，准备下月搬家',
      date: '2019-04-20',
      precision: 'day',
      riskReason: '年份借用页眉「2019」，请核对日期与文字',
      riskFlags: ['borrowed-year'],
      dateConfirmed: false,
      visibility: 'ordinary',
      object: '河畔路房子',
      action: '签约',
      tagsText: '住房',
      status: 'pending',
    },
    {
      id: newId(),
      lineRefs: [3],
      text: '体检复查甲状腺，指标正常',
      date: '待定',
      precision: 'pending',
      riskReason: '缺少年份与日期，已设为「待定」',
      riskFlags: ['missing-date'],
      dateConfirmed: false,
      visibility: 'private',
      object: '我',
      action: '体检',
      tagsText: '健康',
      status: 'pending',
    },
  ]
}

function createBlankDraft(manualBox?: NormalizedBox | null): DraftItem {
  return {
    id: newId(),
    lineRefs: [],
    manualBox: manualBox ?? null,
    text: '',
    date: '待定',
    precision: 'pending',
    riskReason: manualBox
      ? '框选补录，请核对日期、文字并选择可见范围'
      : '手动补录，请核对日期、文字并选择可见范围',
    riskFlags: ['missing-date'],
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
    originalImage: session.originalImage,
    sourceLines: [...session.sourceLines],
    rawBoxes: session.rawBoxes.map((b) => (b ? { ...b } : null)),
    headerYear: session.headerYear,
    items: session.items.map((item) => ({
      ...item,
      lineRefs: [...item.lineRefs],
      manualBox: item.manualBox ? { ...item.manualBox } : null,
      riskFlags: item.riskFlags ? [...item.riskFlags] : undefined,
    })),
    savedEntryIds: [...session.savedEntryIds],
    savedFingerprints: [...session.savedFingerprints],
  }
}

// 仅在内存暂存未加密的演示会话；锁定时立即销毁，绝不写入 localStorage 或云端
let memorySession: MemorySession | null = null

function clearMemorySession() {
  memorySession = null
}

if (typeof window !== 'undefined') {
  window.addEventListener('daysji-lock', clearMemorySession)
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100))
}

function touchDistance(touches: React.TouchList): number {
  const a = touches[0]
  const b = touches[1]
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

function relativePointFromEvent(e: ReactPointerEvent<HTMLElement>, container: HTMLElement): Point {
  const rect = container.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
  return {
    x: clamp01((e.clientX - rect.left) / rect.width),
    y: clamp01((e.clientY - rect.top) / rect.height),
  }
}

function getImportStore(app: ReturnType<typeof useApp>): ImportStore {
  return (app?.journal ?? {}) as ImportStore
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
  const app = useApp()
  const importStore = getImportStore(app)
  const hasProtectedImport =
    typeof importStore.readImport === 'function' && typeof importStore.saveImport === 'function'
  const vaultUnlocked = Boolean(app?.vault)

  const [sampleAsset] = useState(() => (isNative ? null : generateSamplePaperAsset(SAMPLE_LINES, '2019 年')))

  const [image, setImage] = useState<string | null>(() => (isNative ? null : (sampleAsset?.image ?? null)))
  const [originalImage, setOriginalImage] = useState<string | null>(() =>
    isNative ? null : (sampleAsset?.image ?? null),
  )
  const [imageSize, setImageSize] = useState<{ width: number; height: number }>(() =>
    !isNative && sampleAsset
      ? { width: sampleAsset.width, height: sampleAsset.height }
      : { width: 0, height: 0 },
  )
  const [sourceLines, setSourceLines] = useState<string[]>(() =>
    isNative ? [] : SAMPLE_LINES.map((l) => l.text),
  )
  const [rawBoxes, setRawBoxes] = useState<(RawBox | null)[]>(() =>
    !isNative && sampleAsset ? sampleAsset.boxes : [],
  )
  const [headerYear, setHeaderYear] = useState<number | null>(() => (isNative ? null : 2019))
  const [items, setItems] = useState<DraftItem[]>(() => (isNative ? [] : createSampleDraft()))
  const [activeId, setActiveId] = useState<string>(() => (isNative ? '' : ''))
  const [expandedMeta, setExpandedMeta] = useState<Record<string, boolean>>({})
  const [showPaper, setShowPaper] = useState(true)
  const [showRawLines, setShowRawLines] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)

  // 识别与保存状态
  const [scanning, setScanning] = useState<ScanSource | 'adjust' | 'region' | null>(null)
  const [scanError, setScanError] = useState('')
  const [confirmRescan, setConfirmRescan] = useState<ScanSource | 'adjust-rescan' | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [itemError, setItemError] = useState<{ id: string; message: string } | null>(null)
  const [feedback, setFeedback] = useState('')

  // 受保护续校草稿状态（不在普通区自动读取或显示存在性）
  const [draftActionBusy, setDraftActionBusy] = useState<'reading' | 'saving' | 'clearing' | null>(null)
  const [draftSaveError, setDraftSaveError] = useState('')
  const [corruptDraft, setCorruptDraft] = useState(false)
  const [cleanupFailed, setCleanupFailed] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [resumeHint, setResumeHint] = useState('')

  // 框选补录状态
  const [selectMode, setSelectMode] = useState(false)
  const [dragStart, setDragStart] = useState<Point | null>(null)
  const [dragCurrent, setDragCurrent] = useState<Point | null>(null)
  const [pendingRegion, setPendingRegion] = useState<PendingRegion | null>(null)

  // 图像调整弹窗状态（裁切 / 旋转 / 透视校正）
  const [adjustOpen, setAdjustOpen] = useState(false)
  const [adjustTab, setAdjustTab] = useState<AdjustTab>('crop')
  const [adjustWorkingImage, setAdjustWorkingImage] = useState<string | null>(null)
  const [adjustHistory, setAdjustHistory] = useState<string[]>([])
  const [cropBox, setCropBox] = useState<NormalizedBox>(() => defaultCropBox())
  const [quarterTurns, setQuarterTurns] = useState(0)
  const [fineDegrees, setFineDegrees] = useState(0)
  const [quad, setQuad] = useState<Quad>(() => defaultQuad())
  const [adjustError, setAdjustError] = useState('')
  const [adjustBusy, setAdjustBusy] = useState(false)

  const sessionVersionRef = useRef(0)
  const savedIdsRef = useRef<Set<string>>(new Set())
  const savedFingerprintsRef = useRef<Set<string>>(new Set())
  const draftPersistedRef = useRef(false)
  const inFlightIdsRef = useRef<Set<string>>(new Set())
  const pinchRef = useRef<{ distance: number; startZoom: number } | null>(null)
  const lockedRef = useRef(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const fullscreenViewportRef = useRef<HTMLDivElement | null>(null)
  const adjustStageRef = useRef<HTMLDivElement | null>(null)
  const adjustDragRef = useRef<
    | { kind: 'quad'; index: number }
    | { kind: 'crop-corner'; corner: 'nw' | 'ne' | 'se' | 'sw'; start: NormalizedBox }
    | { kind: 'crop-move'; startPoint: Point; startBox: NormalizedBox }
    | null
  >(null)
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map())

  const pendingItems = useMemo(() => items.filter((i) => i.status === 'pending'), [items])
  const savedCount = useMemo(() => items.filter((i) => i.status === 'saved').length, [items])
  const skippedCount = useMemo(() => items.filter((i) => i.status === 'skipped').length, [items])

  const normalizedBoxes = useMemo(
    () => normalizeBoxes(rawBoxes, imageSize.width, imageSize.height),
    [rawBoxes, imageSize.width, imageSize.height],
  )

  const activeItem = items.find((i) => i.id === activeId)

  // 初始化浏览器演示默认选中第一条待核对条目
  useEffect(() => {
    if (!isNative && !activeId && items.length > 0) {
      const first = items.find((i) => i.status === 'pending')
      if (first) setActiveId(first.id)
    }
  }, [activeId, items])

  const hasSensitiveDraft = useMemo(
    () =>
      Boolean(image && isNative) || items.some((i) => i.status === 'pending' && i.visibility === 'private'),
    [image, items],
  )

  const wipeAll = useCallback(() => {
    sessionVersionRef.current += 1
    lockedRef.current = true
    clearMemorySession()
    savedIdsRef.current.clear()
    savedFingerprintsRef.current.clear()
    inFlightIdsRef.current.clear()
    draftPersistedRef.current = false
    pinchRef.current = null
    adjustDragRef.current = null
    setImage(null)
    setOriginalImage(null)
    setImageSize({ width: 0, height: 0 })
    setSourceLines([])
    setRawBoxes([])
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
    setDraftActionBusy(null)
    setDraftSaveError('')
    setCorruptDraft(false)
    setCleanupFailed(false)
    setConfirmDiscard(false)
    setResumeHint('')
    setSelectMode(false)
    setDragStart(null)
    setDragCurrent(null)
    setPendingRegion(null)
    setAdjustOpen(false)
    setAdjustWorkingImage(null)
    setAdjustHistory([])
    setAdjustError('')
    setAdjustBusy(false)
  }, [])

  // 监听原生锁定/后台事件，立即销毁内存原图、裁片与草稿
  useEffect(() => {
    const handleLock = () => {
      wipeAll()
    }
    window.addEventListener('daysji-lock', handleLock)
    return () => window.removeEventListener('daysji-lock', handleLock)
  }, [wipeAll])

  // Escape 关闭弹窗 / 全屏 / 框选模式
  useEffect(() => {
    if (!fullscreen && !adjustOpen && !selectMode && !pendingRegion) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (pendingRegion) setPendingRegion(null)
      else if (adjustOpen) setAdjustOpen(false)
      else if (fullscreen) setFullscreen(false)
      else if (selectMode) {
        setSelectMode(false)
        setDragStart(null)
        setDragCurrent(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullscreen, adjustOpen, selectMode, pendingRegion])

  // 获取条目关联的所有归一化坐标框
  const getItemBoxes = useCallback(
    (item: DraftItem): NormalizedBox[] => {
      if (item.manualBox) return [item.manualBox]
      const list: NormalizedBox[] = []
      for (const lineNo of item.lineRefs) {
        const box = normalizedBoxes[lineNo - 1]
        if (box) list.push(box)
      }
      return list
    },
    [normalizedBoxes],
  )

  const scrollViewportToItem = useCallback(
    (item: DraftItem | undefined) => {
      if (!item || !showPaper) return
      const union = getUnionBox(getItemBoxes(item))
      if (!union) return
      const vp = fullscreen ? fullscreenViewportRef.current : viewportRef.current
      if (!vp) return
      const targetCenterY = (union.y + union.height / 2) * vp.scrollHeight
      const targetCenterX = (union.x + union.width / 2) * vp.scrollWidth
      const nextTop = Math.max(0, targetCenterY - vp.clientHeight / 2)
      const nextLeft = Math.max(0, targetCenterX - vp.clientWidth / 2)
      vp.scrollTo({ top: nextTop, left: nextLeft, behavior: 'smooth' })
    },
    [fullscreen, getItemBoxes, showPaper],
  )

  const focusItem = useCallback(
    (id: string, opts?: { scrollCard?: boolean; scrollImage?: boolean }) => {
      setActiveId(id)
      const item = items.find((i) => i.id === id)
      if (opts?.scrollImage && item) {
        scrollViewportToItem(item)
      }
      if (opts?.scrollCard) {
        const el = cardRefs.current.get(id)
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }
    },
    [items, scrollViewportToItem],
  )

  const findDuplicate = useCallback(
    (item: DraftItem): DuplicateMatch | undefined => {
      if (item.visibility === null) return undefined
      if (item.precision === 'pending' || item.date === '待定' || !item.date) return undefined
      const wantPrivate = item.visibility === 'private'
      // 仅在可见且已授权的目标区提示相似条目；普通区未解锁时不探测私密区
      if (wantPrivate && isNative && !vaultUnlocked) return undefined

      const scoped = entries.filter(
        (entry) => Boolean(entry.private) === wantPrivate && entry.date === item.date,
      )
      const exact = scoped.find(
        (entry) => entry.text.replace(/[\s\u3000]+/g, '') === item.text.replace(/[\s\u3000]+/g, ''),
      )
      if (exact) return { kind: 'exact', entry: exact }
      const similar = scoped.find((entry) => isSimilarEntryText(entry.text, item.text))
      if (similar) return { kind: 'similar', entry: similar }
      if (scoped.length > 0) return { kind: 'same-day', entry: scoped[0] }
      return undefined
    },
    [entries, vaultUnlocked],
  )

  const updateItem = (id: string, patch: Partial<DraftItem>) => {
    setFeedback('')
    setItemError((prev) => (prev?.id === id ? null : prev))
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)))
  }

  const clearProtectedDraftSafely = useCallback(async (): Promise<boolean> => {
    if (!hasProtectedImport || !importStore.saveImport) {
      draftPersistedRef.current = false
      setCleanupFailed(false)
      return true
    }
    setDraftActionBusy('clearing')
    try {
      const ok = await importStore.saveImport(null)
      if (ok) {
        draftPersistedRef.current = false
        setCleanupFailed(false)
        return true
      }
      setCleanupFailed(true)
      return false
    } catch {
      setCleanupFailed(true)
      return false
    } finally {
      setDraftActionBusy(null)
    }
  }, [hasProtectedImport, importStore])

  const applyParsedScanResult = useCallback(
    (
      result: { image: string; lines: string[]; boxes?: RawBox[] },
      options: { preserveSaved: boolean; resetOriginal: boolean },
    ) => {
      const cleanLines = Array.isArray(result.lines) ? result.lines : []
      const cleanBoxes: (RawBox | null)[] = Array.isArray(result.boxes)
        ? result.boxes.map((b) =>
            b &&
            Number.isFinite(b.x) &&
            Number.isFinite(b.y) &&
            Number.isFinite(b.width) &&
            Number.isFinite(b.height)
              ? { x: b.x, y: b.y, width: b.width, height: b.height }
              : null,
          )
        : []
      const parsed = parseOcrLines(cleanLines)
      const nextPending: DraftItem[] = parsed.items.map((p) => ({
        id: newId(),
        lineRefs: p.lineRefs,
        manualBox: null,
        text: p.text,
        date: p.date,
        precision: p.precision,
        riskReason: p.riskReason,
        riskFlags: p.riskFlags,
        dateConfirmed: false,
        visibility: null,
        object: '',
        action: '',
        tagsText: '',
        status: 'pending',
      }))

      setItems((prev) => {
        const keptSaved = options.preserveSaved ? prev.filter((i) => i.status === 'saved') : []
        return [...keptSaved, ...nextPending]
      })
      if (!options.preserveSaved) {
        savedIdsRef.current.clear()
        savedFingerprintsRef.current.clear()
      }
      inFlightIdsRef.current.clear()

      const nextImg = result.image || null
      setImage(nextImg)
      if (options.resetOriginal) setOriginalImage(nextImg)
      setImageSize({ width: 0, height: 0 })
      setSourceLines(cleanLines)
      setRawBoxes(cleanBoxes)
      // 严禁跨页沿用页眉年份：每页严格使用本页解析出的 headerYear
      setHeaderYear(parsed.headerYear)
      setActiveId(nextPending[0]?.id ?? '')
      setExpandedMeta({})
      setShowPaper(true)
      setShowRawLines(false)
      setZoom(1)
      setFullscreen(false)
      setSelectMode(false)
      setDragStart(null)
      setDragCurrent(null)
      setPendingRegion(null)
      setItemError(null)
      setDraftSaveError('')
      setResumeHint('')
      setCorruptDraft(false)
      setConfirmDiscard(false)
      setFeedback(
        nextPending.length === 0
          ? '未识别到文字，可放大原图后框选或手动补录，也可调整后重试'
          : `已按日期拆分为 ${nextPending.length} 条，请逐条核对日期、文字并选择可见范围`,
      )
    },
    [],
  )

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
      if (draftPersistedRef.current) {
        void clearProtectedDraftSafely()
      }
      clearMemorySession()
      applyParsedScanResult(result, { preserveSaved: false, resetOriginal: true })
    } catch (err) {
      if (sessionVersionRef.current !== versionAtStart) return
      const msg =
        err instanceof Error && err.message.trim() ? err.message.trim() : '未能完成识别，请重试或改用手动录入'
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

  // 读取受保护草稿（仅在用户主动点击「继续上次校对」后触发本地认证）
  const handleResumeProtectedDraft = async () => {
    if (draftActionBusy || scanning || savingId) return
    lockedRef.current = false
    setCorruptDraft(false)
    setResumeHint('')
    setScanError('')
    setFeedback('')

    if (hasProtectedImport && importStore.readImport) {
      const versionAtStart = sessionVersionRef.current
      setDraftActionBusy('reading')
      try {
        const raw = await importStore.readImport()
        if (sessionVersionRef.current !== versionAtStart) return
        const existingIds = new Set(entries.map((e) => e.id))
        const parsed = parseImportDraft(raw, existingIds)
        if (!parsed.ok) {
          if (parsed.reason === 'empty') {
            setResumeHint('未找到可续校的草稿，可拍照或从相册开始新校对。')
          } else {
            setCorruptDraft(true)
            setResumeHint('草稿已损坏，无法恢复。可清除后重新开始。')
          }
          return
        }
        const { draft } = parsed
        savedIdsRef.current = new Set([
          ...draft.savedEntryIds,
          ...draft.items.filter((i) => i.status === 'saved').map((i) => i.id),
        ])
        savedFingerprintsRef.current = new Set(draft.savedFingerprints)
        draftPersistedRef.current = true
        setImage(draft.image)
        setOriginalImage(draft.originalImage ?? draft.image)
        setImageSize({ width: 0, height: 0 })
        setSourceLines(draft.sourceLines)
        setRawBoxes(draft.rawBoxes ?? [])
        setHeaderYear(draft.headerYear)
        setItems(
          draft.items.map((it) => ({
            ...it,
            riskFlags: it.riskFlags as RiskFlag[] | undefined,
          })),
        )
        const nextPending = draft.items.find((i) => i.status === 'pending')
        setActiveId(nextPending?.id ?? '')
        setShowPaper(true)
        setShowRawLines(false)
        setZoom(1)
        setFullscreen(false)
        setCleanupFailed(false)
        setDraftSaveError('')
        setFeedback(
          nextPending
            ? `已恢复上次校对进度，剩余 ${draft.items.filter((i) => i.status === 'pending').length} 条待核对`
            : '草稿中的条目均已处理完成',
        )
      } catch {
        if (sessionVersionRef.current !== versionAtStart) return
        // 认证取消或读取失败时保持中性提示，不泄露是否存在草稿
        setResumeHint('未能验证身份或读取草稿，可重试或新建识别。')
      } finally {
        if (sessionVersionRef.current === versionAtStart) {
          setDraftActionBusy(null)
        }
      }
      return
    }

    // 浏览器演示无加密存储时的内存会话续校
    if (memorySession) {
      const s = cloneSession(memorySession)
      savedIdsRef.current = new Set(s.savedEntryIds)
      savedFingerprintsRef.current = new Set(s.savedFingerprints)
      setImage(s.image)
      setOriginalImage(s.originalImage)
      setSourceLines(s.sourceLines)
      setRawBoxes(s.rawBoxes)
      setHeaderYear(s.headerYear)
      setItems(s.items)
      setActiveId(s.items.find((i) => i.status === 'pending')?.id ?? '')
      setFeedback('已恢复暂存草稿（刷新后不保留）')
    } else {
      setResumeHint('当前没有暂存的草稿。')
    }
  }

  // 显式「留作草稿」：优先加密写入账号私密区，失败时必须告知并允许继续校对或放弃
  const handleSaveDraft = async () => {
    if (savingId || draftActionBusy) return
    setDraftSaveError('')
    const currentPayload: MemorySession = {
      image,
      originalImage,
      sourceLines,
      rawBoxes,
      headerYear,
      items,
      savedEntryIds: Array.from(savedIdsRef.current),
      savedFingerprints: Array.from(savedFingerprintsRef.current),
    }

    if (hasProtectedImport && importStore.saveImport) {
      setDraftActionBusy('saving')
      try {
        const serialized = serializeImportDraft(currentPayload)
        const ok = await importStore.saveImport(serialized)
        if (!ok) {
          setDraftSaveError('保存草稿失败，当前内容已保留。')
          return
        }
        draftPersistedRef.current = true
        clearMemorySession()
        app?.notify?.('已加密留作草稿，下次可从识别入口续校')
        onClose()
      } catch {
        setDraftSaveError('保存草稿失败或已取消验证，内容已保留。')
      } finally {
        setDraftActionBusy(null)
      }
      return
    }

    // 浏览器演示降级：仅内存暂存，明确提示不持久化
    memorySession = cloneSession(currentPayload)
    app?.notify?.('网页演示草稿仅暂存当前页面，刷新后清空')
    onClose()
  }

  const handleFinishCleanupIfNeeded = useCallback(
    async (nextItems: DraftItem[]) => {
      const stillPending = nextItems.some((i) => i.status === 'pending')
      if (stillPending) return
      clearMemorySession()
      if (isNative) {
        setImage(null)
        setOriginalImage(null)
        setRawBoxes([])
        setFullscreen(false)
        setSelectMode(false)
        setPendingRegion(null)
        setZoom(1)
      }
      if (draftPersistedRef.current) {
        const cleared = await clearProtectedDraftSafely()
        if (!cleared) {
          setFeedback('已全部处理，但临时草稿未清除，请重试。')
        }
      }
    },
    [clearProtectedDraftSafely],
  )

  const handleAddManual = (manualBox?: NormalizedBox | null) => {
    if (savingId) return
    lockedRef.current = false
    const next = createBlankDraft(manualBox)
    setItems((prev) => [...prev, next])
    setActiveId(next.id)
    setFeedback(manualBox ? '已添加框选补录草稿，请核对日期、文字并选择范围' : '已添加一条空白草稿')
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
      riskReason: precision === 'pending' ? '缺少年份，已设为「待定」' : undefined,
      riskFlags: precision === 'pending' ? ['missing-date'] : undefined,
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
      manualBox: item.manualBox ? { ...item.manualBox } : null,
      text: second,
      date: item.date,
      precision: item.precision,
      riskReason: '拆分后请重新核对日期与归属',
      riskFlags: [],
      dateConfirmed: false,
      visibility: null,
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
        riskFlags: [],
        dateConfirmed: false,
        visibility: null,
        allowDuplicate: false,
      }
      next.splice(idx + 1, 0, secondItem)
      return next
    })
    setActiveId(item.id)
    setFeedback('已拆分为 2 条，请重新核对日期与可见范围')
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
    const mergedRefs = Array.from(new Set([...item.lineRefs, ...nextItem.lineRefs])).sort((a, b) => a - b)
    const mergedBox = getUnionBox([item.manualBox, nextItem.manualBox])
    const sameDate = item.date === nextItem.date && item.precision === nextItem.precision
    const sameVisibility = item.visibility === nextItem.visibility
    const merged: DraftItem = {
      ...item,
      lineRefs: mergedRefs,
      manualBox: mergedRefs.length === 0 ? mergedBox : (item.manualBox ?? nextItem.manualBox ?? null),
      text: [item.text.trim(), nextItem.text.trim()].filter(Boolean).join('；'),
      tagsText: mergedTags,
      // 混合归属不得默认普通：一旦不一致，清空待用户重选
      visibility: sameVisibility ? item.visibility : null,
      riskReason: !sameVisibility
        ? '合并条目可见范围不一致，请重新选择普通或私密并核对日期'
        : sameDate
          ? '已合并相邻条目，请核对日期与归属'
          : '已合并不同日期条目，请核对日期与归属',
      riskFlags: ['multiline'],
      dateConfirmed: false,
      allowDuplicate: false,
    }
    setItemError(null)
    setItems((prev) => prev.filter((x) => x.id !== nextItem.id).map((x) => (x.id === item.id ? merged : x)))
    setActiveId(item.id)
    setFeedback(sameVisibility ? '已合并下一条，请重新核对' : '已合并下一条，请重新选择可见范围并核对')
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

    const fp = buildEntryFingerprint(
      item.precision === 'pending' ? '待定' : item.date,
      cleanText,
      item.visibility,
    )
    if (savedFingerprintsRef.current.has(fp) && !item.allowDuplicate) {
      const message = '本次导入中已保存过相同内容，请跳过或勾选保留'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }

    const dup = findDuplicate(item)
    if (dup && !item.allowDuplicate) {
      const message =
        dup.kind === 'exact'
          ? '目标区已有相同内容，请选择「保留同日不同事件」或「跳过重复」'
          : '目标区已有同日或相似记录，请选择「保留同日不同事件」或「跳过重复」'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }

    const versionAtStart = sessionVersionRef.current
    // 普通记录绝不携带整页链接、邻条文字或私密线索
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
      savedFingerprintsRef.current.add(fp)
      const nextItems = items.map((x) => (x.id === item.id ? { ...x, status: 'saved' as const } : x))
      const nextPending = nextItems.find((x) => x.status === 'pending')
      setItems(nextItems)
      setActiveId(nextPending?.id ?? '')
      setFeedback(`已保存至${item.visibility === 'private' ? '私密区' : '普通区'}`)
      void handleFinishCleanupIfNeeded(nextItems)
    } catch (err) {
      if (sessionVersionRef.current !== versionAtStart) return
      const message =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : '保存未完成，内容已保留，请重试'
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
    const nextItems = items.map((x) => (x.id === item.id ? { ...x, status: 'skipped' as const } : x))
    const nextPending = nextItems.find((x) => x.status === 'pending')
    setItems(nextItems)
    setActiveId(nextPending?.id ?? '')
    setFeedback('已跳过该条，可随时恢复')
    void handleFinishCleanupIfNeeded(nextItems)
  }

  const executeDiscardAndClose = async (closeAfter: boolean) => {
    if (savingId || draftActionBusy) return
    setConfirmDiscard(false)
    if (hasProtectedImport && importStore.saveImport) {
      const ok = await clearProtectedDraftSafely()
      if (!ok) {
        setDraftSaveError('未能清除已保存的草稿，请重试清理。')
        return
      }
    }
    if (closeAfter) {
      wipeAll()
      onClose()
    } else {
      clearMemorySession()
      savedIdsRef.current.clear()
      savedFingerprintsRef.current.clear()
      inFlightIdsRef.current.clear()
      draftPersistedRef.current = false
      setItemError(null)
      setScanError('')
      setConfirmRescan(null)
      setDraftSaveError('')
      setZoom(1)
      setFullscreen(false)
      setExpandedMeta({})
      setSelectMode(false)
      setPendingRegion(null)
      if (isNative) {
        setImage(null)
        setOriginalImage(null)
        setRawBoxes([])
        setHeaderYear(null)
        setSourceLines([])
        setItems([])
        setActiveId('')
        setFeedback('')
      } else {
        const asset = generateSamplePaperAsset(SAMPLE_LINES, '2019 年')
        setImage(asset?.image ?? null)
        setOriginalImage(asset?.image ?? null)
        setRawBoxes(asset?.boxes ?? [])
        setHeaderYear(2019)
        setSourceLines(SAMPLE_LINES.map((l) => l.text))
        const fresh = createSampleDraft()
        setItems(fresh)
        setActiveId(fresh[0].id)
        setFeedback('已重置为样例')
      }
    }
  }

  // ===== 缩放与手势 =====
  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (selectMode) return
    if (e.touches.length === 2) {
      pinchRef.current = { distance: touchDistance(e.touches), startZoom: zoom }
    }
  }

  const handleTouchMove = (e: TouchEvent<HTMLDivElement>) => {
    if (selectMode) return
    if (e.touches.length === 2 && pinchRef.current && pinchRef.current.distance > 0) {
      const scale = touchDistance(e.touches) / pinchRef.current.distance
      setZoom(clampZoom(pinchRef.current.startZoom * scale))
    }
  }

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length < 2) pinchRef.current = null
  }

  const handleToggleDoubleZoom = () => {
    if (selectMode) return
    setZoom((z) => (z > 1 ? 1 : 2))
  }

  // ===== 手动框选补录 =====
  const handleSelectPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectMode) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = relativePointFromEvent(e, e.currentTarget)
    setDragStart(pt)
    setDragCurrent(pt)
  }

  const handleSelectPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectMode || !dragStart) return
    e.preventDefault()
    const pt = relativePointFromEvent(e, e.currentTarget)
    setDragCurrent(pt)
  }

  const handleSelectPointerUp = async (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectMode || !dragStart || !dragCurrent || !image) return
    e.preventDefault()
    const rect = normalizeRect(dragStart, dragCurrent)
    setDragStart(null)
    setDragCurrent(null)
    if (!isMeaningfulBox(rect)) {
      setFeedback('框选范围太小，请拖出一个稍大的矩形')
      return
    }
    try {
      const preview = await cropNormalizedRegion(image, rect, 1200)
      setPendingRegion({ box: rect, preview })
      setSelectMode(false)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '无法截取所选区域')
    }
  }

  const handleRecognizeRegion = async () => {
    if (!pendingRegion || scanning) return
    const { box, preview } = pendingRegion
    if (!isNative) {
      // 浏览器演示：创建关联该框选区域的补录草稿
      setPendingRegion(null)
      const draft = createBlankDraft(box)
      draft.text = '（演示）已截取选区，仅供体验'
      setItems((prev) => [...prev, draft])
      setActiveId(draft.id)
      setFeedback('已添加框选补录草稿（仅演示）')
      return
    }
    const versionAtStart = sessionVersionRef.current
    setScanning('region')
    setScanError('')
    try {
      const res = await native('scanImage', { image: preview })
      if (sessionVersionRef.current !== versionAtStart) return
      const cleanLines = Array.isArray(res?.lines) ? res.lines.filter((s) => s.trim()) : []
      setPendingRegion(null)
      if (cleanLines.length === 0) {
        handleAddManual(box)
        setFeedback('所选区域未识别到文字，已创建带定位的手动补录草稿')
        return
      }
      const parsed = parseOcrLines(cleanLines)
      const added: DraftItem[] =
        parsed.items.length > 0
          ? parsed.items.map((p) => ({
              id: newId(),
              lineRefs: [],
              manualBox: box,
              text: p.text,
              date: p.date,
              precision: p.precision,
              riskReason: p.riskReason || '框选补录，请核对日期、文字与可见范围',
              riskFlags: p.riskFlags,
              dateConfirmed: false,
              visibility: null,
              object: '',
              action: '',
              tagsText: '',
              status: 'pending',
            }))
          : [
              {
                ...createBlankDraft(box),
                text: cleanLines.join('\n'),
              },
            ]
      setItems((prev) => [...prev, ...added])
      setActiveId(added[0].id)
      setFeedback(`已从框选区域补录 ${added.length} 条，请核对后保存`)
    } catch (err) {
      if (sessionVersionRef.current !== versionAtStart) return
      setPendingRegion(null)
      handleAddManual(box)
      setFeedback(
        isUnsupportedScanImageError(err)
          ? '暂不支持局部重识别，已保留选区供手动填写'
          : '区域识别未完成，已创建带定位的手动补录草稿',
      )
    } finally {
      if (sessionVersionRef.current === versionAtStart) {
        setScanning(null)
      }
    }
  }

  // ===== 图像调整（裁切 / 旋转 / 透视校正） =====
  const openAdjustModal = (tab: AdjustTab = 'crop') => {
    if (!image) return
    setAdjustWorkingImage(image)
    setAdjustHistory([])
    setAdjustTab(tab)
    setCropBox(defaultCropBox())
    setQuarterTurns(0)
    setFineDegrees(0)
    setQuad(defaultQuad())
    setAdjustError('')
    setAdjustOpen(true)
  }

  const bakeCurrentAdjustTab = async (): Promise<string> => {
    if (!adjustWorkingImage) throw new Error('没有可调整的图片')
    if (adjustTab === 'rotate') {
      if (quarterTurns === 0 && Math.abs(fineDegrees) < 0.05) return adjustWorkingImage
      return rotateImage(adjustWorkingImage, quarterTurns, fineDegrees)
    }
    if (adjustTab === 'crop') {
      if (cropBox.x <= 0.005 && cropBox.y <= 0.005 && cropBox.width >= 0.99 && cropBox.height >= 0.99) {
        return adjustWorkingImage
      }
      return cropNormalizedRegion(adjustWorkingImage, cropBox)
    }
    if (!isValidConvexQuad(quad)) {
      throw new Error('四角位置交叉或范围太小，请拖动四个角点围住纸页')
    }
    return perspectiveWarpImage(adjustWorkingImage, quad)
  }

  const hasCurrentTabChange =
    adjustTab === 'rotate'
      ? quarterTurns !== 0 || Math.abs(fineDegrees) >= 0.05
      : adjustTab === 'crop'
        ? cropBox.x > 0.005 || cropBox.y > 0.005 || cropBox.width < 0.99 || cropBox.height < 0.99
        : true

  const handleBakeStep = async () => {
    if (!adjustWorkingImage || adjustBusy) return
    setAdjustBusy(true)
    setAdjustError('')
    try {
      const next = await bakeCurrentAdjustTab()
      if (next !== adjustWorkingImage) {
        setAdjustHistory((h) => [...h, adjustWorkingImage])
        setAdjustWorkingImage(next)
        setQuarterTurns(0)
        setFineDegrees(0)
        setCropBox(defaultCropBox())
        setQuad(defaultQuad())
      }
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : '图像调整失败，请重试')
    } finally {
      setAdjustBusy(false)
    }
  }

  const handleSwitchAdjustTab = (nextTab: AdjustTab) => {
    if (nextTab === adjustTab || adjustBusy) return
    setAdjustError('')
    setAdjustTab(nextTab)
  }

  const handleCommitAdjust = async (rescan: boolean) => {
    if (!adjustWorkingImage || adjustBusy) return
    setAdjustBusy(true)
    setAdjustError('')
    try {
      const finalImg = hasCurrentTabChange ? await bakeCurrentAdjustTab() : adjustWorkingImage
      setAdjustOpen(false)
      setImage(finalImg)
      setImageSize({ width: 0, height: 0 })
      // 图像已改变，旧的行坐标不再准确，先清掉避免误高亮
      setRawBoxes([])
      setZoom(1)

      if (!rescan) {
        setFeedback('已应用图像调整；如需更新行定位请重识别或使用框选补录')
        return
      }

      if (!isNative) {
        setFeedback('已应用调整（网页演示不执行重识别）')
        return
      }

      const versionAtStart = sessionVersionRef.current
      setScanning('adjust')
      setScanError('')
      try {
        const res = await native('scanImage', { image: finalImg })
        if (sessionVersionRef.current !== versionAtStart) return
        applyParsedScanResult(
          { image: res?.image || finalImg, lines: res?.lines ?? [], boxes: res?.boxes },
          { preserveSaved: true, resetOriginal: false },
        )
        setFeedback('已按调整后的纸页重新识别，已保存记录不受影响')
      } catch (err) {
        if (sessionVersionRef.current !== versionAtStart) return
        setFeedback(
          isUnsupportedScanImageError(err)
            ? '暂不支持重识别，已保留调整后的图片'
            : '调整后重识别未完成，已保留调整后图片与原有草稿',
        )
      } finally {
        if (sessionVersionRef.current === versionAtStart) {
          setScanning(null)
        }
      }
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : '图像调整失败，请重试')
    } finally {
      setAdjustBusy(false)
    }
  }

  const handleAdjustPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = adjustDragRef.current
    const el = adjustStageRef.current
    if (!drag || !el) return
    e.preventDefault()
    const pt = relativePointFromEvent(e, el)

    if (drag.kind === 'quad') {
      setQuad((prev) => {
        const next: Quad = [{ ...prev[0] }, { ...prev[1] }, { ...prev[2] }, { ...prev[3] }]
        next[drag.index] = pt
        return next
      })
      return
    }

    if (drag.kind === 'crop-move') {
      const dx = pt.x - drag.startPoint.x
      const dy = pt.y - drag.startPoint.y
      const nx = Math.min(1 - drag.startBox.width, Math.max(0, drag.startBox.x + dx))
      const ny = Math.min(1 - drag.startBox.height, Math.max(0, drag.startBox.y + dy))
      setCropBox({ ...drag.startBox, x: nx, y: ny })
      return
    }

    const s = drag.start
    const minSize = 0.1
    let left = s.x
    let top = s.y
    let right = s.x + s.width
    let bottom = s.y + s.height
    if (drag.corner === 'nw' || drag.corner === 'sw') left = Math.min(right - minSize, pt.x)
    if (drag.corner === 'ne' || drag.corner === 'se') right = Math.max(left + minSize, pt.x)
    if (drag.corner === 'nw' || drag.corner === 'ne') top = Math.min(bottom - minSize, pt.y)
    if (drag.corner === 'sw' || drag.corner === 'se') bottom = Math.max(top + minSize, pt.y)
    setCropBox({
      x: clamp01(left),
      y: clamp01(top),
      width: clamp01(right - left),
      height: clamp01(bottom - top),
    })
  }

  const endAdjustDrag = () => {
    adjustDragRef.current = null
  }

  const renderZoomToolbar = () => (
    <div className="ocr-zoom-bar" role="group" aria-label="原图缩放与工具">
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
      <button
        type="button"
        className={`ocr-btn ocr-btn--subtle${selectMode ? ' ocr-btn--active' : ''}`}
        aria-pressed={selectMode}
        onClick={() => {
          setSelectMode((v) => !v)
          setDragStart(null)
          setDragCurrent(null)
          if (!selectMode) setFeedback('在原图上拖动框选漏识别的文字区域')
        }}
      >
        <SquareDashedMousePointer size={14} aria-hidden="true" />
        <span>{selectMode ? '退出框选' : '框选补录'}</span>
      </button>
    </div>
  )

  const renderImageStage = (stageKey: 'inline' | 'full') => {
    if (!image) return null
    const draftRect = dragStart && dragCurrent ? normalizeRect(dragStart, dragCurrent) : null
    const activeLineSet = new Set(activeItem?.lineRefs ?? [])

    return (
      <div
        ref={stageKey === 'inline' ? stageRef : undefined}
        className={`ocr-image-stage${selectMode ? ' ocr-image-stage--selecting' : ''}`}
        style={{ width: `${zoom * 100}%` }}
      >
        <img
          src={image}
          alt={isNative ? '待校对的纸质笔记原图' : '旧笔记样例纸页'}
          className="ocr-image"
          draggable={false}
          onLoad={(e) => {
            const img = e.currentTarget
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setImageSize({ width: img.naturalWidth, height: img.naturalHeight })
            }
          }}
        />

        {/* 行坐标定位框 */}
        <div className="ocr-box-layer" aria-label="原图行定位框">
          {normalizedBoxes.map((box, idx) => {
            if (!box) return null
            const lineNo = idx + 1
            const linked = items.filter((it) => it.lineRefs.includes(lineNo))
            const isActive = activeLineSet.has(lineNo)
            const allDone = linked.length > 0 && linked.every((it) => it.status !== 'pending')
            if (linked.length === 0 && !isActive) return null
            return (
              <button
                key={`line-${lineNo}`}
                type="button"
                className={`ocr-line-box${isActive ? ' ocr-line-box--active' : ''}${allDone ? ' ocr-line-box--done' : ''}`}
                style={{
                  left: `${box.x * 100}%`,
                  top: `${box.y * 100}%`,
                  width: `${box.width * 100}%`,
                  height: `${box.height * 100}%`,
                }}
                aria-label={`定位到第 ${lineNo} 行`}
                aria-pressed={isActive}
                onClick={(e) => {
                  e.stopPropagation()
                  const target = linked.find((it) => it.status === 'pending') ?? linked[0]
                  if (target) focusItem(target.id, { scrollCard: true })
                }}
              />
            )
          })}

          {/* 手动框选补录条目对应框 */}
          {items.map((item) => {
            if (!item.manualBox) return null
            const box = item.manualBox
            const isActive = activeId === item.id
            const done = item.status !== 'pending'
            return (
              <button
                key={`manual-${item.id}`}
                type="button"
                className={`ocr-line-box ocr-line-box--manual${isActive ? ' ocr-line-box--active' : ''}${done ? ' ocr-line-box--done' : ''}`}
                style={{
                  left: `${box.x * 100}%`,
                  top: `${box.y * 100}%`,
                  width: `${box.width * 100}%`,
                  height: `${box.height * 100}%`,
                }}
                aria-label="定位到手动框选区域"
                aria-pressed={isActive}
                onClick={(e) => {
                  e.stopPropagation()
                  focusItem(item.id, { scrollCard: true })
                }}
              />
            )
          })}
        </div>

        {/* 手动框选交互层 */}
        {selectMode && (
          <div
            className="ocr-select-layer"
            aria-label="拖动框选补录区域"
            onPointerDown={handleSelectPointerDown}
            onPointerMove={handleSelectPointerMove}
            onPointerUp={(e) => void handleSelectPointerUp(e)}
            onPointerCancel={() => {
              setDragStart(null)
              setDragCurrent(null)
            }}
          >
            {draftRect && (
              <div
                className="ocr-select-rect"
                style={{
                  left: `${draftRect.x * 100}%`,
                  top: `${draftRect.y * 100}%`,
                  width: `${draftRect.width * 100}%`,
                  height: `${draftRect.height * 100}%`,
                }}
              />
            )}
          </div>
        )}
      </div>
    )
  }

  const renderPendingRegionCard = () => {
    if (!pendingRegion) return null
    return (
      <div className="ocr-region-card" role="dialog" aria-label="确认框选区域">
        <div className="ocr-note-head">
          <span className="ocr-note-header-label">已框选补录区域</span>
          <button
            type="button"
            className="ocr-btn ocr-btn--link"
            onClick={() => {
              setPendingRegion(null)
              setSelectMode(true)
            }}
          >
            重选
          </button>
        </div>
        <div className="ocr-region-preview">
          <img src={pendingRegion.preview} alt="框选区域预览" />
        </div>
        <div className="ocr-actions-row">
          <button
            type="button"
            className="ocr-btn ocr-btn--primary"
            disabled={Boolean(scanning)}
            onClick={() => void handleRecognizeRegion()}
          >
            <ScanLine size={16} aria-hidden="true" />
            <span>{scanning === 'region' ? '正在识别…' : isNative ? '识别并补录' : '添加到草稿'}</span>
          </button>
          <button
            type="button"
            className="ocr-btn"
            disabled={Boolean(scanning)}
            onClick={() => {
              handleAddManual(pendingRegion.box)
              setPendingRegion(null)
            }}
          >
            直接手填
          </button>
          <button
            type="button"
            className="ocr-btn ocr-btn--subtle"
            disabled={Boolean(scanning)}
            onClick={() => setPendingRegion(null)}
          >
            取消
          </button>
        </div>
      </div>
    )
  }

  const renderImageCard = () => {
    if (!image) {
      if (!isNative) return renderSamplePaperFallback()
      return null
    }
    return (
      <section className="ocr-note-card" aria-label={isNative ? '待校对原图' : '旧笔记样例'}>
        <div className="ocr-note-head">
          <div className="ocr-note-head-left">
            <span className="ocr-note-header-label">{isNative ? '纸页原图' : '纸页样例（仅演示）'}</span>
            {headerYear !== null && <span className="ocr-sample-tag">页眉：{headerYear}</span>}
          </div>
          <div className="ocr-note-head-actions">
            <button type="button" className="ocr-btn ocr-btn--link" onClick={() => openAdjustModal('crop')}>
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>调整</span>
            </button>
            <button type="button" className="ocr-btn ocr-btn--link" onClick={() => setFullscreen(true)}>
              <Maximize2 size={14} aria-hidden="true" />
              <span>全屏</span>
            </button>
            <button type="button" className="ocr-btn ocr-btn--link" onClick={() => setShowPaper((v) => !v)}>
              {showPaper ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
              <span>{showPaper ? '收起' : '展开'}</span>
            </button>
          </div>
        </div>

        {showPaper ? (
          <>
            {renderZoomToolbar()}
            <div
              ref={viewportRef}
              className={`ocr-image-viewport${selectMode ? ' ocr-image-viewport--selecting' : ''}`}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onDoubleClick={handleToggleDoubleZoom}
            >
              {renderImageStage('inline')}
            </div>
            <p className="ocr-note-hint">
              {selectMode
                ? '拖动框选漏条或局部区域，松开后可识别或手动补录'
                : normalizedBoxes.some(Boolean)
                  ? '点选图中框或条目可定位，双击或双指缩放'
                  : '双击或双指缩放，可用「框选补录」添加漏条'}
            </p>
          </>
        ) : (
          <p className="ocr-note-hint">
            {activeItem?.manualBox
              ? '当前对应手动框选区域'
              : activeItem && activeItem.lineRefs.length > 0
                ? `当前对应${formatLineRefs(activeItem.lineRefs)}`
                : '已收起原图'}
          </p>
        )}

        {renderPendingRegionCard()}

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
              <span>{showRawLines ? '收起识别原文' : `查看识别原文（${sourceLines.length} 行）`}</span>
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
                        if (target) focusItem(target.id, { scrollImage: true, scrollCard: true })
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

  const renderSamplePaperFallback = () => (
    <section className="ocr-note-card" aria-label="旧笔记样例">
      <div className="ocr-note-head">
        <span className="ocr-note-header-label">纸页样例（仅演示）</span>
        <button type="button" className="ocr-btn ocr-btn--link" onClick={() => setShowPaper((v) => !v)}>
          {showPaper ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
          <span>{showPaper ? '收起整页' : '查看整页'}</span>
        </button>
      </div>
      {showPaper && (
        <div className="ocr-note-paper">
          <div className="ocr-note-margin">
            <span>页眉：2019 年</span>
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
                  if (target) focusItem(target.id, { scrollCard: true })
                }}
              >
                <span className="ocr-note-num">{line.lineNo}.</span>
                <span>{line.text}</span>
              </button>
            )
          })}
        </div>
      )}
    </section>
  )

  const renderFullscreenViewer = () => {
    if (!fullscreen || !image) return null
    return (
      <div className="ocr-fullscreen" role="dialog" aria-modal="true" aria-label="原图全屏缩放">
        <div className="ocr-fullscreen-top">
          <span className="ocr-fullscreen-title">原图对照</span>
          <div className="ocr-note-head-actions">
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              onClick={() => {
                setFullscreen(false)
                openAdjustModal('crop')
              }}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>调整</span>
            </button>
            <button type="button" className="ocr-btn ocr-btn--subtle" onClick={() => setFullscreen(false)}>
              <X size={16} aria-hidden="true" />
              <span>关闭</span>
            </button>
          </div>
        </div>
        <div className="ocr-fullscreen-controls">{renderZoomToolbar()}</div>
        <div
          ref={fullscreenViewportRef}
          className={`ocr-fullscreen-viewport${selectMode ? ' ocr-image-viewport--selecting' : ''}`}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onDoubleClick={handleToggleDoubleZoom}
        >
          {renderImageStage('full')}
        </div>
        {pendingRegion && <div className="ocr-fullscreen-sheet">{renderPendingRegionCard()}</div>}
      </div>
    )
  }

  const renderAdjustModal = () => {
    if (!adjustOpen || !adjustWorkingImage) return null
    const quadValid = isValidConvexQuad(quad)
    const quadPointsStr = quad.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')
    const canRestoreOriginal =
      Boolean(originalImage) &&
      (adjustWorkingImage !== originalImage || adjustHistory.length > 0 || hasCurrentTabChange)

    return (
      <div className="ocr-fullscreen" role="dialog" aria-modal="true" aria-label="调整纸页原图">
        <div className="ocr-fullscreen-top">
          <span className="ocr-fullscreen-title">调整原图</span>
          <button
            type="button"
            className="ocr-btn ocr-btn--subtle"
            disabled={adjustBusy}
            onClick={() => setAdjustOpen(false)}
          >
            <X size={16} aria-hidden="true" />
            <span>取消</span>
          </button>
        </div>

        <div className="ocr-adjust-tabs">
          <div className="ocr-segmented" role="tablist" aria-label="调整模式">
            {(
              [
                ['crop', '裁切', Crop],
                ['rotate', '旋转', RotateCw],
                ['perspective', '透视校正', ScanLine],
              ] as const
            ).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={adjustTab === mode}
                disabled={adjustBusy}
                className={`ocr-seg-btn${adjustTab === mode ? ' ocr-seg-btn--active' : ''}`}
                onClick={() => handleSwitchAdjustTab(mode)}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="ocr-adjust-canvas-wrap">
          <div
            ref={adjustStageRef}
            className="ocr-adjust-stage"
            onPointerMove={handleAdjustPointerMove}
            onPointerUp={endAdjustDrag}
            onPointerCancel={endAdjustDrag}
          >
            <img
              src={adjustWorkingImage}
              alt="待调整纸页预览"
              className="ocr-adjust-image"
              draggable={false}
              style={
                adjustTab === 'rotate'
                  ? { transform: `rotate(${quarterTurns * 90 + fineDegrees}deg)` }
                  : undefined
              }
            />

            {adjustTab === 'rotate' && <div className="ocr-rotate-grid" aria-hidden="true" />}

            {adjustTab === 'crop' && (
              <div className="ocr-crop-overlay">
                <div
                  className="ocr-crop-box"
                  style={{
                    left: `${cropBox.x * 100}%`,
                    top: `${cropBox.y * 100}%`,
                    width: `${cropBox.width * 100}%`,
                    height: `${cropBox.height * 100}%`,
                  }}
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    if (!adjustStageRef.current) return
                    adjustStageRef.current.setPointerCapture(e.pointerId)
                    adjustDragRef.current = {
                      kind: 'crop-move',
                      startPoint: relativePointFromEvent(e, adjustStageRef.current),
                      startBox: { ...cropBox },
                    }
                  }}
                >
                  {(['nw', 'ne', 'se', 'sw'] as const).map((corner) => (
                    <button
                      key={corner}
                      type="button"
                      className={`ocr-crop-handle ocr-crop-handle--${corner}`}
                      aria-label={`拖动${corner}裁切角`}
                      onPointerDown={(e) => {
                        e.stopPropagation()
                        if (!adjustStageRef.current) return
                        adjustStageRef.current.setPointerCapture(e.pointerId)
                        adjustDragRef.current = {
                          kind: 'crop-corner',
                          corner,
                          start: { ...cropBox },
                        }
                      }}
                    />
                  ))}
                </div>
              </div>
            )}

            {adjustTab === 'perspective' && (
              <div className="ocr-quad-overlay">
                <svg className="ocr-quad-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
                  <polygon
                    points={quadPointsStr}
                    className={`ocr-quad-poly${quadValid ? '' : ' ocr-quad-poly--invalid'}`}
                  />
                </svg>
                {quad.map((pt, i) => (
                  <button
                    key={QUAD_LABELS[i]}
                    type="button"
                    className="ocr-quad-handle"
                    style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                    aria-label={`拖动${QUAD_LABELS[i]}角点`}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      if (!adjustStageRef.current) return
                      adjustStageRef.current.setPointerCapture(e.pointerId)
                      adjustDragRef.current = { kind: 'quad', index: i }
                    }}
                  >
                    <span>{i + 1}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="ocr-adjust-controls">
          {adjustTab === 'rotate' && (
            <div className="ocr-adjust-row">
              <button
                type="button"
                className="ocr-btn ocr-btn--subtle"
                onClick={() => setQuarterTurns((t) => (t + 3) % 4)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>左转 90°</span>
              </button>
              <button
                type="button"
                className="ocr-btn ocr-btn--subtle"
                onClick={() => setQuarterTurns((t) => (t + 1) % 4)}
              >
                <RotateCw size={14} aria-hidden="true" />
                <span>右转 90°</span>
              </button>
              <label className="ocr-angle-slider">
                <span>微调 {fineDegrees > 0 ? `+${fineDegrees}` : fineDegrees}°</span>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.5}
                  value={fineDegrees}
                  onChange={(e) => setFineDegrees(Number(e.target.value))}
                />
              </label>
            </div>
          )}

          {adjustTab === 'crop' && (
            <div className="ocr-adjust-row">
              <span className="ocr-note-hint">拖动四角裁边，或拖动框内移动选区</span>
              <button
                type="button"
                className="ocr-btn ocr-btn--subtle"
                onClick={() => setCropBox({ x: 0, y: 0, width: 1, height: 1 })}
              >
                重置整页
              </button>
            </div>
          )}

          {adjustTab === 'perspective' && (
            <div className="ocr-adjust-row">
              <span className="ocr-note-hint">
                {quadValid
                  ? '拖动四角对齐纸页边缘'
                  : '四角交叉或范围过小，请重新拖动角点围住纸页'}
              </span>
              <button
                type="button"
                className="ocr-btn ocr-btn--subtle"
                onClick={() => setQuad(defaultQuad())}
              >
                重置四角
              </button>
            </div>
          )}

          {adjustError && (
            <div className="ocr-error-box" role="alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{adjustError}</span>
            </div>
          )}

          <div className="ocr-actions-row">
            {adjustHistory.length > 0 && (
              <button
                type="button"
                className="ocr-btn ocr-btn--subtle"
                disabled={adjustBusy}
                onClick={() => {
                  const prev = adjustHistory[adjustHistory.length - 1]
                  setAdjustHistory((h) => h.slice(0, -1))
                  setAdjustWorkingImage(prev)
                }}
              >
                <Undo2 size={14} aria-hidden="true" />
                <span>撤销</span>
              </button>
            )}
            {canRestoreOriginal && (
              <button
                type="button"
                className="ocr-btn ocr-btn--subtle"
                disabled={adjustBusy}
                onClick={() => {
                  if (originalImage) {
                    setAdjustWorkingImage(originalImage)
                    setAdjustHistory([])
                    setQuarterTurns(0)
                    setFineDegrees(0)
                    setCropBox(defaultCropBox())
                    setQuad(defaultQuad())
                    setAdjustError('')
                  }
                }}
              >
                还原原图
              </button>
            )}
            {hasCurrentTabChange && (
              <button
                type="button"
                className="ocr-btn ocr-btn--subtle"
                disabled={adjustBusy || (adjustTab === 'perspective' && !quadValid)}
                onClick={() => void handleBakeStep()}
              >
                暂存此步
              </button>
            )}
          </div>

          <div className="ocr-actions-row">
            <button
              type="button"
              className="ocr-btn"
              disabled={adjustBusy || (adjustTab === 'perspective' && !quadValid)}
              onClick={() => void handleCommitAdjust(false)}
            >
              仅应用图片
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--primary"
              disabled={adjustBusy || (adjustTab === 'perspective' && !quadValid)}
              onClick={() => void handleCommitAdjust(true)}
            >
              <ScanLine size={16} aria-hidden="true" />
              <span>{adjustBusy ? '处理中…' : isNative ? '应用并重识别' : '应用调整'}</span>
            </button>
          </div>
          <p className="ocr-footer-hint">调整均在本机完成，图片不会上传。</p>
        </div>
      </div>
    )
  }

  // 原生端空态：禁止预塞样例，且不在普通区自动泄露是否存在加密草稿
  if (isNative && !image && items.length === 0) {
    return (
      <div className="ocr-root">
        <section className="ocr-capture-card" aria-label="获取纸质笔记">
          <div className="ocr-capture-icon">
            <Camera size={28} aria-hidden="true" />
          </div>
          <h3 className="ocr-capture-title">拍摄或选择笔记页</h3>
          <p className="ocr-capture-desc">
            图片仅在本机识别，不会上传或写入相册。核对并选择可见范围后才会保存。
          </p>
          {scanError && (
            <div className="ocr-error-box" role="alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{scanError}</span>
            </div>
          )}
          {resumeHint && (
            <div className="ocr-resume-hint" role="status">
              <span>{resumeHint}</span>
              {corruptDraft && (
                <button
                  type="button"
                  className="ocr-btn ocr-btn--subtle"
                  disabled={Boolean(draftActionBusy)}
                  onClick={() => void clearProtectedDraftSafely()}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>清除损坏草稿</span>
                </button>
              )}
            </div>
          )}
          <div className="ocr-capture-actions">
            <button
              type="button"
              className="ocr-btn ocr-btn--primary ocr-btn--block"
              disabled={Boolean(scanning) || Boolean(draftActionBusy)}
              onClick={() => requestScan('camera')}
            >
              <Camera size={18} aria-hidden="true" />
              <span>{scanning === 'camera' ? '正在识别…' : '拍照识别'}</span>
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--soft ocr-btn--block"
              disabled={Boolean(scanning) || Boolean(draftActionBusy)}
              onClick={() => requestScan('photos')}
            >
              <ImageIcon size={18} aria-hidden="true" />
              <span>{scanning === 'photos' ? '正在识别…' : '从相册选择'}</span>
            </button>
            {(hasProtectedImport || !isNative) && (
              <button
                type="button"
                className="ocr-btn ocr-btn--block"
                disabled={Boolean(scanning) || Boolean(draftActionBusy)}
                onClick={() => void handleResumeProtectedDraft()}
              >
                <Lock size={16} aria-hidden="true" />
                <span>{draftActionBusy === 'reading' ? '读取中…' : '继续上次校对'}</span>
              </button>
            )}
          </div>
          <button
            type="button"
            className="ocr-btn ocr-btn--link"
            disabled={Boolean(scanning) || Boolean(draftActionBusy)}
            onClick={() => handleAddManual()}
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
    <div className="ocr-root" data-private-draft={hasSensitiveDraft ? '1' : undefined}>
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
          <div className="ocr-rescan-actions">
            <span className="ocr-sample-tag">样例（仅演示）</span>
            <button
              type="button"
              className="ocr-btn ocr-btn--link"
              disabled={Boolean(draftActionBusy)}
              onClick={() => void handleResumeProtectedDraft()}
            >
              <Lock size={12} aria-hidden="true" />
              <span>续校</span>
            </button>
          </div>
        )}
        <span className="ocr-progress">
          待核对 {pendingItems.length} · 已存 {savedCount} · 跳过 {skippedCount}
        </span>
      </div>

      {confirmRescan && confirmRescan !== 'adjust-rescan' && (
        <div className="ocr-dup-box" role="alertdialog" aria-label="确认更换纸页">
          <div className="ocr-dup-title">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>当前还有 {pendingItems.length} 条未核对</span>
          </div>
          <p className="ocr-dup-excerpt">换页将清空当前未保存的草稿与原图；已经保存的记录不受影响。</p>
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

      {confirmDiscard && (
        <div className="ocr-dup-box" role="alertdialog" aria-label="确认放弃草稿">
          <div className="ocr-dup-title">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>确认放弃当前未完成的校对草稿？</span>
          </div>
          <p className="ocr-dup-excerpt">将清除暂存的图片与未确认条目，已保存的记录不受影响。</p>
          <div className="ocr-actions-row">
            <button type="button" className="ocr-btn" onClick={() => setConfirmDiscard(false)}>
              继续校对
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--danger"
              disabled={Boolean(draftActionBusy)}
              onClick={() => void executeDiscardAndClose(isNative)}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>确认放弃并清理</span>
            </button>
          </div>
        </div>
      )}

      {draftSaveError && (
        <div className="ocr-error-box ocr-error-box--col" role="alert">
          <div className="ocr-error-line">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{draftSaveError}</span>
          </div>
          <div className="ocr-actions-row">
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              disabled={Boolean(draftActionBusy)}
              onClick={() => void handleSaveDraft()}
            >
              重试保存
            </button>
            <button type="button" className="ocr-btn ocr-btn--subtle" onClick={() => setDraftSaveError('')}>
              继续校对
            </button>
            <button
              type="button"
              className="ocr-btn ocr-btn--link"
              onClick={() => {
                wipeAll()
                onClose()
              }}
            >
              放弃并退出
            </button>
          </div>
        </div>
      )}

      {resumeHint && (
        <div className="ocr-resume-hint" role="status">
          <span>{resumeHint}</span>
        </div>
      )}

      {scanError && (
        <div className="ocr-error-box" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{scanError}</span>
        </div>
      )}

      {renderImageCard()}

      {feedback && (
        <p className="ocr-feedback" role="status" aria-live="polite">
          {feedback}
        </p>
      )}

      {items.length === 0 ? (
        <div className="ocr-done-card">
          <ImageIcon size={24} aria-hidden="true" />
          <p className="ocr-done-title">未识别到文字</p>
          <p className="ocr-done-desc">可框选补录、手填或调整后重试。</p>
          <div className="ocr-actions-row ocr-actions-row--fill">
            <button type="button" className="ocr-btn ocr-btn--primary" onClick={() => handleAddManual()}>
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
            已保存 {savedCount} 条，跳过 {skippedCount} 条。
            {cleanupFailed ? '临时草稿尚未清除，请重试。' : '临时图片与草稿已清理。'}
          </p>
          {cleanupFailed && (
            <button
              type="button"
              className="ocr-btn ocr-btn--subtle"
              disabled={Boolean(draftActionBusy)}
              onClick={() => void clearProtectedDraftSafely()}
            >
              重试清理草稿
            </button>
          )}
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
              <button type="button" className="ocr-btn" onClick={() => void executeDiscardAndClose(false)}>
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
                        focusItem(item.id, { scrollImage: true })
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
            const hasLoc = Boolean(item.manualBox) || item.lineRefs.some((n) => normalizedBoxes[n - 1])
            const flagLabels = (item.riskFlags ?? []).map(getRiskFlagLabel).filter(Boolean)

            return (
              <article
                key={item.id}
                ref={(el) => {
                  if (el) cardRefs.current.set(item.id, el)
                  else cardRefs.current.delete(item.id)
                }}
                className={`ocr-item${isActive ? ' ocr-item--active' : ''}`}
                onClick={() => focusItem(item.id, { scrollImage: true })}
              >
                <div className="ocr-item-head">
                  <span className="ocr-index">
                    条目 {idx + 1}（{item.manualBox ? '框选区域' : formatLineRefs(item.lineRefs)}）
                  </span>
                  <div className="ocr-item-head-right">
                    {hasLoc && (
                      <button
                        type="button"
                        className="ocr-btn ocr-btn--link"
                        onClick={(e) => {
                          e.stopPropagation()
                          setShowPaper(true)
                          focusItem(item.id, { scrollImage: true })
                        }}
                      >
                        定位
                      </button>
                    )}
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
                </div>

                {flagLabels.length > 0 && !item.dateConfirmed && (
                  <div className="ocr-flag-row">
                    {flagLabels.map((label) => (
                      <span key={label} className="ocr-flag-chip">
                        {label}
                      </span>
                    ))}
                  </div>
                )}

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
                    <span className="ocr-date-value">{formatDateLabel(item.date, item.precision)}</span>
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
                      将保存为「待定」，不自动填充日期。
                    </div>
                  )}
                </div>

                <div className="ocr-field-group">
                  <label className="ocr-label" htmlFor={`ocr-text-${item.id}`}>
                    识别文字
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
                    {item.visibility === null && <span className="ocr-required-tag">未选择</span>}
                  </span>
                  <div className="ocr-segmented" role="group" aria-label="可见范围">
                    <button
                      type="button"
                      disabled={busy}
                      className={`ocr-seg-btn${item.visibility === 'ordinary' ? ' ocr-seg-btn--active' : ''}`}
                      aria-pressed={item.visibility === 'ordinary'}
                      onClick={() => updateItem(item.id, { visibility: 'ordinary', allowDuplicate: false })}
                    >
                      <BookOpen size={14} aria-hidden="true" />
                      <span>普通</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className={`ocr-seg-btn${item.visibility === 'private' ? ' ocr-seg-btn--active' : ''}`}
                      aria-pressed={item.visibility === 'private'}
                      onClick={() => updateItem(item.id, { visibility: 'private', allowDuplicate: false })}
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
                          ? vaultUnlocked
                            ? '将保存至私密区'
                            : '保存时将验证本人身份写入私密区'
                          : '网页演示不含加密，刷新后清空'}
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
                    onClick={() => setExpandedMeta((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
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
                        当前{item.visibility === 'private' ? '私密区' : '普通区'}
                        {duplicate.kind === 'exact'
                          ? '已有相同记录'
                          : duplicate.kind === 'similar'
                            ? '已有相似记录'
                            : '已有同日记录'}
                      </span>
                    </div>
                    <p className="ocr-dup-excerpt">
                      {duplicate.entry.date}：{duplicate.entry.text}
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
            disabled={Boolean(savingId) || Boolean(draftActionBusy)}
            onClick={() => void handleSaveDraft()}
          >
            <Save size={14} aria-hidden="true" />
            <span>{draftActionBusy === 'saving' ? '保存草稿中…' : '留作草稿'}</span>
          </button>
          <button
            type="button"
            className="ocr-btn ocr-btn--subtle"
            disabled={Boolean(savingId)}
            onClick={() => handleAddManual()}
          >
            <Plus size={14} aria-hidden="true" />
            <span>补一条</span>
          </button>
          <button
            type="button"
            className="ocr-btn ocr-btn--link"
            disabled={Boolean(savingId) || Boolean(draftActionBusy)}
            onClick={() => setConfirmDiscard(true)}
          >
            放弃草稿
          </button>
          <p className="ocr-footer-hint">
            {hasProtectedImport
              ? '验证身份后，草稿会加密保存在本机私密区，不参与搜索或同步。'
              : '未确认条目仅暂留当前页面，不会参与搜索或同步。'}
          </p>
        </div>
      )}

      {renderFullscreenViewer()}
      {renderAdjustModal()}
    </div>
  )
}

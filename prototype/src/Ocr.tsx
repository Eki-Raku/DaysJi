import {
  useLayoutEffect,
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
  Calendar,
  LockOpen,
  Camera,
  Check,
  Ellipsis,
  PencilLine,
  ChevronRight,
  Tags,
  List,
  Crop,
  Image as ImageIcon,
  Lock,
  Maximize2,
  Merge,
  Plus,
  RotateCcw,
  RotateCw,
  ScanLine,
  Scissors,
  SlidersHorizontal,
  SquareDashedMousePointer,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { Entry } from './types'
import { isNative, native, scanPage, type Photo } from './native'
import { useApp } from './store'
import {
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
import {
  buildOcrProgressSignature,
  canProbePrivateDuplicate,
  findDuplicateInScopedEntries,
  getOcrExitAction,
  type OcrDuplicateMatch,
} from './composerLogic'
import { Sheet } from './ui'
import { RecordRow } from './RecordRow'
import { PaperPreview, dateLabel, ReviewDateDrawer, ReviewDrawer } from './PhotoReview'
import './ocr.css'
import './photo-review.css'
import PhotoStart from './PhotoStart'
import { Enhancement, PhotoAssist } from './PhotoAssist'
import { photoService, type Reading } from './photoAi'
import type { PhotoEdit } from './photoTask'

type ReviewPanel = 'edit' | 'more' | 'date' | 'metadata' | 'list' | 'transcript'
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

type DuplicateMatch = OcrDuplicateMatch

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
      riskReason: '年份借用页眉 2019，含多件事，建议核对或拆分',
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
      riskReason: '年份借用页眉 2019，请核对日期',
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
      riskReason: '未识别到日期，已设为待定',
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

// Preview and persistence must use exactly the same text, tags, date and scope.
function asEntry(item: DraftItem): Entry {
  return {
    id: item.id,
    date: item.precision === 'pending' ? '待定' : item.date,
    time: '',
    text: item.text.trim(),
    tags: parseTags(item.tagsText),
    object: item.object.trim(),
    action: item.action.trim(),
    private: item.visibility === 'private' ? true : undefined,
    source: isNative ? '纸页识别' : '纸页校对样例',
  }
}

function createBlankDraft(manualBox?: NormalizedBox | null): DraftItem {
  return {
    id: newId(),
    lineRefs: [],
    manualBox: manualBox ?? null,
    text: '',
    date: '待定',
    precision: 'pending',
    riskReason: manualBox ? '请核对日期、文字并选择范围' : '请填写日期、文字并选择范围',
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

function Ocr({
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
  const [enhance, setEnhance] = useState(false)
  const assistBack = useRef<{ requestClose: () => void }>(null)
  const [editingPage, editPage] = useState<PhotoEdit>()
  const { task, clear: clearTask } = app.photoTask
  const [panel, setPanel] = useState<ReviewPanel>()
  const reviewScroll = useRef<HTMLDivElement>(null)
  const service = photoService(app.journal)
  const enhanced = !!service && enhance && !vaultUnlocked
  useEffect(() => {
    if (!service || vaultUnlocked) {
      editPage(undefined)
      setEnhance(false)
    }
  }, [service, vaultUnlocked])

  const [sampleAsset] = useState(() => (isNative ? null : generateSamplePaperAsset(SAMPLE_LINES, '2019 年')))
  const [initialSampleItems] = useState<DraftItem[]>(() => (isNative ? [] : createSampleDraft()))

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
  const [items, setItems] = useState<DraftItem[]>(() => initialSampleItems)
  const [activeId, setActiveId] = useState<string>(() => (isNative ? '' : (initialSampleItems[0]?.id ?? '')))
  const [zoom, setZoom] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)

  // 识别与保存状态
  const [scanning, setScanning] = useState<ScanSource | 'adjust' | 'region' | null>(null)
  const [scanError, setScanError] = useState('')
  const [confirmRescan, setConfirmRescan] = useState<ScanSource | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [itemError, setItemError] = useState<{ id: string; message: string } | null>(null)
  const [feedback, setFeedback] = useState('')

  // 受保护续校草稿状态（不在普通区自动读取或显示存在性）
  const [draftActionBusy, setDraftActionBusy] = useState<'reading' | 'saving' | 'clearing' | null>(null)
  const [draftSaveError, setDraftSaveError] = useState('')
  const [corruptDraft, setCorruptDraft] = useState(false)
  const [cleanupFailed, setCleanupFailed] = useState(false)
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false)
  const [resumeHint, setResumeHint] = useState('')
  // 仅在用户主动通过认证后暂存本次对目标私密区的查重命中；锁定时立即销毁
  const [verifiedPrivateDup, setVerifiedPrivateDup] = useState<Record<string, DuplicateMatch>>({})
  const [checkingPrivateId, setCheckingPrivateId] = useState<string | null>(null)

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
  const persistedSignatureRef = useRef<string | null>(
    isNative
      ? null
      : buildOcrProgressSignature({
          image: sampleAsset?.image ?? null,
          headerYear: 2019,
          items: initialSampleItems,
        }),
  )
  const authedByOcrRef = useRef(false)
  const journal = useRef(app.journal)
  journal.current = app.journal
  const inFlightIdsRef = useRef<Set<string>>(new Set())
  const pinchRef = useRef<{ distance: number; startZoom: number } | null>(null)
  const lockedRef = useRef(false)
  const fullscreenViewportRef = useRef<HTMLDivElement | null>(null)
  const adjustStageRef = useRef<HTMLDivElement | null>(null)
  const adjustDragRef = useRef<
    | { kind: 'quad'; index: number }
    | { kind: 'crop-corner'; corner: 'nw' | 'ne' | 'se' | 'sw'; start: NormalizedBox }
    | { kind: 'crop-move'; startPoint: Point; startBox: NormalizedBox }
    | null
  >(null)

  const pendingItems = useMemo(() => items.filter((i) => i.status === 'pending'), [items])
  const savedCount = useMemo(() => items.filter((i) => i.status === 'saved').length, [items])
  const skippedCount = useMemo(() => items.filter((i) => i.status === 'skipped').length, [items])

  const progressSignature = useMemo(
    () => buildOcrProgressSignature({ image, headerYear, items }),
    [image, headerYear, items],
  )
  const hasUnsavedProgress = useMemo(() => {
    const dirty = progressSignature !== persistedSignatureRef.current
    if (!dirty) return false
    if (pendingItems.length > 0) return true
    return isNative && Boolean(image) && savedCount === 0 && skippedCount === 0
  }, [progressSignature, pendingItems.length, image, savedCount, skippedCount])

  const normalizedBoxes = useMemo(
    () => normalizeBoxes(rawBoxes, imageSize.width, imageSize.height),
    [rawBoxes, imageSize.width, imageSize.height],
  )

  const activeItem = items.find((i) => i.id === activeId && i.status === 'pending') ?? pendingItems[0]
  const effectiveActiveId = activeItem?.id ?? ''

  // 确保存在待核对条目时始终有当前高亮条目
  useEffect(() => {
    if (effectiveActiveId && activeId !== effectiveActiveId) {
      setActiveId(effectiveActiveId)
    }
  }, [activeId, effectiveActiveId])

  const hasSensitiveDraft = useMemo(
    () =>
      Boolean(image && isNative) || items.some((i) => i.status === 'pending' && i.visibility === 'private'),
    [image, items],
  )

  const wipeAll = useCallback(() => {
    editPage(undefined)
    setPanel(undefined)
    setEnhance(false)
    sessionVersionRef.current += 1
    lockedRef.current = true
    authedByOcrRef.current = false
    clearMemorySession()
    savedIdsRef.current.clear()
    savedFingerprintsRef.current.clear()
    inFlightIdsRef.current.clear()
    draftPersistedRef.current = false
    persistedSignatureRef.current = null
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
    setZoom(1)
    setFullscreen(false)
    setScanning(null)
    setScanError('')
    setConfirmRescan(null)
    setSavingId(null)
    setCheckingPrivateId(null)
    setItemError(null)
    setFeedback('')
    setDraftActionBusy(null)
    setDraftSaveError('')
    setCorruptDraft(false)
    setCleanupFailed(false)
    setExitConfirmOpen(false)
    setVerifiedPrivateDup({})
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

  // 若仅为查重私密目标而临时解锁，退出校对页时立即重新锁定
  useEffect(() => {
    return () => {
      if (authedByOcrRef.current && !vaultUnlocked) {
        authedByOcrRef.current = false
        void journal.current.lock()
      }
    }
  }, [vaultUnlocked])

  // 监听原生锁定/后台事件，立即销毁内存原图、裁片与草稿
  useEffect(() => {
    const handleLock = () => {
      wipeAll()
    }
    window.addEventListener('daysji-lock', handleLock)
    return () => window.removeEventListener('daysji-lock', handleLock)
  }, [wipeAll])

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

  useLayoutEffect(() => {
    const viewport = reviewScroll.current
    const row = viewport?.querySelector<HTMLElement>('.review-entry[data-current]')
    if (!viewport || !row) return
    const area = viewport.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    if (rect.top < area.top || rect.bottom > area.bottom) {
      viewport.scrollTop += rect.top - area.top - 8
    }
  }, [effectiveActiveId])

  useLayoutEffect(() => {
    if (!fullscreen || !activeItem) return
    const box = getUnionBox(getItemBoxes(activeItem))
    const vp = fullscreenViewportRef.current
    if (!box || !vp) return
    vp.scrollTop = Math.max(
      0,
      (box.y + Math.min(0.12, box.height / 2)) * vp.scrollHeight - vp.clientHeight / 2,
    )
    vp.scrollLeft = Math.max(0, (box.x + box.width / 2) * vp.scrollWidth - vp.clientWidth / 2)
  }, [fullscreen, effectiveActiveId, getItemBoxes])

  const isPrivateProbeAllowed = canProbePrivateDuplicate({
    vaultUnlocked,
    journalUnlocked: Boolean(app?.journal?.isUnlocked?.()),
  })

  const findDuplicate = useCallback(
    (item: DraftItem): DuplicateMatch | undefined => {
      if (item.visibility === null) return undefined
      if (item.precision === 'pending' || item.date === '待定' || !item.date) return undefined
      const wantPrivate = item.visibility === 'private'
      // 绝不在锁定时探测私密目标区；仅在本人验证成功后使用已认证查重结果或已解锁列表
      if (wantPrivate) {
        if (
          !canProbePrivateDuplicate({ vaultUnlocked, journalUnlocked: Boolean(app?.journal?.isUnlocked?.()) })
        ) {
          return undefined
        }
        if (verifiedPrivateDup[item.id]) return verifiedPrivateDup[item.id]
        const privatePool = vaultUnlocked
          ? entries
          : (app?.journal?.get?.()?.data?.entries ?? []).filter((entry) => Boolean(entry.private))
        return findDuplicateInScopedEntries(item, privatePool, isSimilarEntryText)
      }
      return findDuplicateInScopedEntries(item, entries, isSimilarEntryText)
    },
    [app, entries, vaultUnlocked, verifiedPrivateDup],
  )

  const handleCheckPrivateDuplicate = async (item: DraftItem) => {
    if (savingId || checkingPrivateId || item.visibility !== 'private') return
    if (item.precision === 'pending' || item.date === '待定' || !item.date) return
    const versionAtStart = sessionVersionRef.current
    setCheckingPrivateId(item.id)
    setItemError((prev) => (prev?.id === item.id ? null : prev))
    try {
      if (!vaultUnlocked && !app?.journal?.isUnlocked?.()) {
        if (typeof app?.authenticate !== 'function') {
          setFeedback('当前无法验证身份')
          return
        }
        const ok = await app.authenticate()
        if (sessionVersionRef.current !== versionAtStart) return
        if (!ok || !app?.journal?.isUnlocked?.()) {
          setFeedback('未完成身份验证')
          return
        }
        authedByOcrRef.current = true
      }
      const privatePool = vaultUnlocked
        ? entries
        : (app?.journal?.get?.()?.data?.entries ?? []).filter((entry) => Boolean(entry.private))
      const dup = findDuplicateInScopedEntries(item, privatePool, isSimilarEntryText)
      if (dup) {
        setVerifiedPrivateDup((prev) => ({ ...prev, [item.id]: dup }))
        setFeedback('私密区已有同日或相似记录，请核对后保存或跳过')
      } else {
        setVerifiedPrivateDup((prev) => {
          const next = { ...prev }
          delete next[item.id]
          return next
        })
        setFeedback('私密区暂无相似记录')
      }
    } catch {
      if (sessionVersionRef.current === versionAtStart) {
        setFeedback('未完成身份验证')
      }
    } finally {
      if (sessionVersionRef.current === versionAtStart) {
        setCheckingPrivateId((curr) => (curr === item.id ? null : curr))
      }
    }
  }

  const updateItem = (id: string, patch: Partial<DraftItem>) => {
    setFeedback('')
    setItemError((prev) => (prev?.id === id ? null : prev))
    if (
      patch.visibility === 'ordinary' ||
      patch.visibility === null ||
      patch.date !== undefined ||
      patch.precision !== undefined ||
      patch.text !== undefined
    ) {
      setVerifiedPrivateDup((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
    }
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
      options: { preserveSaved: boolean; resetOriginal: boolean; readings?: Reading[] },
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
      // A whole-page response already contains separate records. Never append
      // a local OCR pass or send the saved, resumed or previously edited draft.
      const nextPending: DraftItem[] =
        options.readings?.map((row) => ({
          ...createBlankDraft(),
          text: row.text,
          tagsText: row.tags.join('、'),
          ...(row.date ? { date: row.date, precision: 'day' as const } : {}),
          riskReason: undefined,
          riskFlags: [],
        })) ??
        parsed.items.map((p) => ({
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
        if (!options.resetOriginal && prev.some((item) => item.visibility === 'private')) {
          // Re-recognizing an adjusted page loses the original line mapping. Keep it
          // local, even if no text was found, until the user classifies the new drafts.
          const derived = nextPending.length ? nextPending : [createBlankDraft()]
          return [...keptSaved, ...derived.map((item) => ({ ...item, visibility: 'private' as const }))]
        }
        return [...keptSaved, ...nextPending]
      })
      if (!options.preserveSaved) {
        savedIdsRef.current.clear()
        savedFingerprintsRef.current.clear()
      }
      inFlightIdsRef.current.clear()
      persistedSignatureRef.current = null
      setVerifiedPrivateDup({})

      const nextImg = result.image || null
      setImage(nextImg)
      if (options.resetOriginal) setOriginalImage(nextImg)
      setImageSize({ width: 0, height: 0 })
      setSourceLines(cleanLines)
      setRawBoxes(cleanBoxes)
      // 严禁跨页沿用页眉年份：每页严格使用本页解析出的 headerYear
      setHeaderYear(parsed.headerYear)
      setActiveId(nextPending[0]?.id ?? '')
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
      setFeedback('')
    },
    [],
  )

  // Only the user reopening the photo sheet can take the result. It must
  // never navigate over a different page or write any records by itself.
  useLayoutEffect(() => {
    if (!task || task.status === 'running' || vaultUnlocked || lockedRef.current || !service) return
    if (task.status === 'failed') {
      setEnhance(true)
      editPage(task.edit)
    } else {
      applyParsedScanResult(
        { image: task.image, lines: [] },
        { preserveSaved: false, resetOriginal: true, readings: task.rows },
      )
    }
    clearTask()
  }, [task, clearTask, service, vaultUnlocked, applyParsedScanResult])

  const runScan = async (source: ScanSource) => {
    if (!isNative || scanning || savingId || checkingPrivateId || draftActionBusy) return
    lockedRef.current = false
    const versionAtStart = sessionVersionRef.current
    setScanning(source)
    setScanError('')
    setFeedback('')
    setConfirmRescan(null)
    try {
      // The Android picker rejects open vault sessions. Wait for native
      // acknowledgement before leaving this page, including after a duplicate check.
      if (!vaultUnlocked && (authedByOcrRef.current || journal.current.isUnlocked())) {
        if (!(await journal.current.lock())) throw Error('未能锁定私密区，请重试')
        if (sessionVersionRef.current !== versionAtStart) return
        authedByOcrRef.current = false
        setVerifiedPrivateDup({})
      }
      const result = await scanPage(source, enhanced)
      if (sessionVersionRef.current !== versionAtStart) return
      if (!result) {
        setFeedback('已取消取图')
        return
      }
      if (draftPersistedRef.current) {
        const cleared = await clearProtectedDraftSafely()
        if (sessionVersionRef.current !== versionAtStart) return
        if (!cleared) throw Error('旧草稿尚未清除，已保留原内容，请重试')
      }
      clearMemorySession()
      if (enhanced) {
        if (!result.image) throw Error('未能读取照片，请重试')
        if (photoService(app.journal.get()) !== service) throw Error('AI 服务已变化，请重新选择照片')
        editPage({ source: result.image })
      } else {
        applyParsedScanResult(result, { preserveSaved: false, resetOriginal: true })
      }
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
    if (!isNative || scanning || savingId || checkingPrivateId || draftActionBusy) return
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
    setEnhance(false)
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
            setResumeHint('暂无未完成的校对草稿。')
          } else {
            setCorruptDraft(true)
            setResumeHint('草稿已损坏，清除后可重新开始。')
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
        const restoredItems: DraftItem[] = draft.items.map((it) => ({
          ...it,
          riskFlags: it.riskFlags as RiskFlag[] | undefined,
        }))
        persistedSignatureRef.current = buildOcrProgressSignature({
          image: draft.image,
          headerYear: draft.headerYear,
          items: restoredItems,
        })
        setImage(draft.image)
        setOriginalImage(draft.originalImage ?? draft.image)
        setImageSize({ width: 0, height: 0 })
        setSourceLines(draft.sourceLines)
        setRawBoxes(draft.rawBoxes ?? [])
        setHeaderYear(draft.headerYear)
        setItems(restoredItems)
        const nextPending = draft.items.find((i) => i.status === 'pending')
        setActiveId(nextPending?.id ?? '')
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
        setResumeHint('未能读取草稿，请重试或重新拍照。')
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
      persistedSignatureRef.current = buildOcrProgressSignature({
        image: s.image,
        headerYear: s.headerYear,
        items: s.items,
      })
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

  // 显式「留作草稿」：优先加密写入账号私密区，失败时必须告知并保留全部当前内容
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
        persistedSignatureRef.current = progressSignature
        setExitConfirmOpen(false)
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
    persistedSignatureRef.current = progressSignature
    setExitConfirmOpen(false)
    app?.notify?.('网页演示草稿仅暂存当前页面，刷新后清空')
    onClose()
  }

  const requestClose = useCallback(() => {
    if (editingPage) {
      assistBack.current?.requestClose()
      return
    }
    if (panel) {
      setPanel(panel === 'date' ? 'edit' : undefined)
      return
    }
    if (pendingRegion) {
      setPendingRegion(null)
      return
    }
    if (adjustOpen) {
      if (!adjustBusy) setAdjustOpen(false)
      return
    }
    if (fullscreen) {
      setFullscreen(false)
      return
    }
    if (selectMode) {
      setSelectMode(false)
      setDragStart(null)
      setDragCurrent(null)
      return
    }
    if (confirmRescan) {
      setConfirmRescan(null)
      return
    }
    if (exitConfirmOpen) {
      if (!draftActionBusy) setExitConfirmOpen(false)
      return
    }

    const action = getOcrExitAction({
      isBusy: Boolean(savingId || scanning || draftActionBusy || checkingPrivateId),
      hasUnsavedProgress,
    })
    if (action === 'blocked-busy') {
      setFeedback('正在处理中，请稍候')
      return
    }
    if (action === 'confirm') {
      setDraftSaveError('')
      setExitConfirmOpen(true)
      return
    }
    onClose()
  }, [
    editingPage,
    panel,
    pendingRegion,
    adjustOpen,
    adjustBusy,
    fullscreen,
    selectMode,
    confirmRescan,
    exitConfirmOpen,
    draftActionBusy,
    savingId,
    scanning,
    checkingPrivateId,
    hasUnsavedProgress,
    onClose,
  ])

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
    if (manualBox && items.some((item) => item.visibility === 'private')) next.visibility = 'private'
    setItems((prev) => [...prev, next])
    setActiveId(next.id)
    setFeedback('')
    setFullscreen(false)
    setPanel('edit')
    setItemError(null)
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
      visibility: item.visibility === 'private' ? 'private' : null,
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
        visibility: item.visibility === 'private' ? 'private' : null,
        allowDuplicate: false,
      }
      next.splice(idx + 1, 0, secondItem)
      return next
    })
    setActiveId(item.id)
    setFeedback('')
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
      // A derived draft inherits its most restrictive source until explicitly reclassified.
      visibility:
        item.visibility === 'private' || nextItem.visibility === 'private'
          ? 'private'
          : sameVisibility
            ? item.visibility
            : null,
      riskReason: !sameVisibility
        ? '合并后请重新选择可见范围并核对日期'
        : sameDate
          ? '已合并相邻条目，请核对日期'
          : '已合并不同日期条目，请核对日期',
      riskFlags: ['multiline'],
      dateConfirmed: false,
      allowDuplicate: false,
    }
    setItemError(null)
    setItems((prev) => prev.filter((x) => x.id !== nextItem.id).map((x) => (x.id === item.id ? merged : x)))
    setActiveId(item.id)
    setFeedback('')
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
      const message = '请先确认日期'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }
    if (item.visibility === null) {
      const message = '请先选择可见范围：普通或私密'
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

    const versionAtStart = sessionVersionRef.current

    // 目标为私密区且当前处于锁定时：先验证身份，再按目标私密区查重，绝不在锁定时探测
    if (
      item.visibility === 'private' &&
      !item.allowDuplicate &&
      item.precision !== 'pending' &&
      item.date !== '待定' &&
      !canProbePrivateDuplicate({ vaultUnlocked, journalUnlocked: Boolean(app?.journal?.isUnlocked?.()) })
    ) {
      if (isNative && typeof app?.authenticate === 'function') {
        setSavingId(item.id)
        setItemError(null)
        try {
          const verified = await app.authenticate()
          if (sessionVersionRef.current !== versionAtStart) return
          if (!verified || !app?.journal?.isUnlocked?.()) {
            const message = '未完成身份验证，条目尚未保存'
            setItemError({ id: item.id, message })
            setFeedback(message)
            return
          }
          authedByOcrRef.current = true
          const privatePool = (app?.journal?.get?.()?.data?.entries ?? []).filter((entry) =>
            Boolean(entry.private),
          )
          const privDup = findDuplicateInScopedEntries(item, privatePool, isSimilarEntryText)
          if (privDup) {
            setVerifiedPrivateDup((prev) => ({ ...prev, [item.id]: privDup }))
            const message =
              privDup.kind === 'exact'
                ? '私密区已有相同内容，可保留或跳过重复'
                : '私密区已有同日或相似记录，可保留或跳过重复'
            setItemError({ id: item.id, message })
            setFeedback(message)
            return
          }
        } catch {
          if (sessionVersionRef.current !== versionAtStart) return
          const message = '未完成身份验证，条目尚未保存'
          setItemError({ id: item.id, message })
          setFeedback(message)
          return
        } finally {
          if (sessionVersionRef.current === versionAtStart) {
            setSavingId((curr) => (curr === item.id ? null : curr))
          }
        }
      }
    }

    const dup = findDuplicate(item)
    if (dup && !item.allowDuplicate) {
      const message =
        dup.kind === 'exact' ? '已有相同记录，可保留或跳过重复' : '已有同日或相似记录，可保留或跳过重复'
      setItemError({ id: item.id, message })
      setFeedback(message)
      return
    }

    // 普通记录绝不携带整页链接、邻条文字或私密线索
    const entry = asEntry(item)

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
      setFeedback('')
      await handleFinishCleanupIfNeeded(nextItems)
      if (
        !nextPending &&
        nextItems.every((row) => row.status === 'saved') &&
        !draftPersistedRef.current &&
        sessionVersionRef.current === versionAtStart
      )
        onClose()
    } catch (err) {
      if (sessionVersionRef.current !== versionAtStart) return
      const message =
        err instanceof Error && err.message.trim() ? err.message.trim() : '保存未完成，内容已保留，请重试'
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
    setFeedback('')
    void handleFinishCleanupIfNeeded(nextItems)
  }

  const executeDiscardAndClose = async (closeAfter: boolean) => {
    if (savingId || draftActionBusy) return
    setExitConfirmOpen(false)
    if (hasProtectedImport && importStore.saveImport && draftPersistedRef.current) {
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
      setVerifiedPrivateDup({})
      setItemError(null)
      setScanError('')
      setConfirmRescan(null)
      setDraftSaveError('')
      setZoom(1)
      setFullscreen(false)
      setSelectMode(false)
      setPendingRegion(null)
      if (isNative) {
        persistedSignatureRef.current = null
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
        persistedSignatureRef.current = buildOcrProgressSignature({
          image: asset?.image ?? null,
          headerYear: 2019,
          items: fresh,
        })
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
      draft.text = '（演示）选区补录样例'
      setItems((prev) => [...prev, draft])
      setActiveId(draft.id)
      setFullscreen(false)
      setFeedback('已添加选区草稿（演示）')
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
        setFeedback('选区未识别到文字，已创建草稿供手填')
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
              riskReason: p.riskReason || '请核对日期、文字并选择范围',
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
      if (items.some((item) => item.visibility === 'private')) {
        for (const item of added) item.visibility = 'private'
      }
      setItems((prev) => [...prev, ...added])
      setActiveId(added[0].id)
      setFullscreen(false)
      setFeedback(`已从选区补录 ${added.length} 条，请核对后保存`)
    } catch (err) {
      if (sessionVersionRef.current !== versionAtStart) return
      setPendingRegion(null)
      handleAddManual(box)
      setFeedback(
        isUnsupportedScanImageError(err)
          ? '当前不支持局部识别，已创建草稿供手填'
          : '选区识别未完成，已创建草稿供手填',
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
        setFeedback('已应用图片调整')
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
        setFeedback('已重新识别，已保存记录不受影响')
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
      <div className="ocr-zoom-group">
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
        {zoom > 1 && (
          <button type="button" className="ocr-btn ocr-btn--subtle" onClick={() => setZoom(1)}>
            还原
          </button>
        )}
      </div>
      <button
        type="button"
        className={`ocr-btn ocr-btn--subtle${selectMode ? ' ocr-btn--active' : ''}`}
        aria-pressed={selectMode}
        onClick={() => {
          setSelectMode((v) => !v)
          setDragStart(null)
          setDragCurrent(null)
          setFeedback('')
        }}
      >
        <SquareDashedMousePointer size={14} aria-hidden="true" />
        <span>{selectMode ? '退出框选' : '框选补录'}</span>
      </button>
    </div>
  )

  const renderImageStage = () => {
    if (!image) return null
    const draftRect = dragStart && dragCurrent ? normalizeRect(dragStart, dragCurrent) : null
    const activeLineSet = new Set(activeItem?.lineRefs ?? [])

    return (
      <div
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
                  if (target?.status === 'pending') setActiveId(target.id)
                }}
              />
            )
          })}

          {/* 手动框选补录条目对应框 */}
          {items.map((item) => {
            if (!item.manualBox) return null
            const box = item.manualBox
            const isActive = effectiveActiveId === item.id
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
                  if (item.status === 'pending') setActiveId(item.id)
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
          {renderImageStage()}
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
          <div className="ocr-segmented" role="group" aria-label="调整模式">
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
                aria-pressed={adjustTab === mode}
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
                      aria-label={`拖动${{ nw: '左上', ne: '右上', sw: '左下', se: '右下' }[corner]}裁切角`}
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
            <div className="ocr-adjust-row ocr-adjust-row--end">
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
            <div className={`ocr-adjust-row${quadValid ? ' ocr-adjust-row--end' : ''}`}>
              {!quadValid && (
                <span className="ocr-note-hint ocr-note-hint--danger">四角交叉或范围过小，请重新调整</span>
              )}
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
                应用此步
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
        </div>
      </div>
    )
  }

  const capture = !image && items.length === 0
  const busy = !!(savingId || scanning || draftActionBusy || checkingPrivateId)
  const closePanel = () => setPanel(undefined)
  const dismissExit = () => {
    if (!draftActionBusy) setExitConfirmOpen(false)
  }
  const accept = (page: Photo) => {
    if (!enhanced || !editingPage || service !== photoService(app.journal.get())) return
    applyParsedScanResult(page, { preserveSaved: false, resetOriginal: true })
    editPage(undefined)
    setEnhance(false)
  }
  if (task?.status === 'running') {
    return (
      <Sheet title="照片识别" onClose={onClose}>
        <div className="photo-progress">
          <span className="photo-scan-icon" aria-hidden><ScanLine /></span>
          <h3 role="status">正在识别整页…</h3>
          <button className="primary full" onClick={onClose}>收起</button>
          <button className="ocr-discard" onClick={() => {
            clearTask()
            onClose()
          }}>放弃本次结果</button>
        </div>
      </Sheet>
    )
  }
  if (enhanced && editingPage) {
    return (
      <Sheet title="编辑照片" onClose={requestClose}>
        <PhotoAssist
          back={assistBack}
          edit={editingPage}
          minimize={onClose}
          accept={accept}
          close={() => editPage(undefined)}
        />
      </Sheet>
    )
  }
  if (isNative && capture) {
    return (
      <Sheet title="照片识别" onClose={requestClose}>
        <div className="ocr-root ocr-root--capture" data-enhanced={enhanced || undefined}>
          <div className="ocr-scroll ocr-scroll--capture">
            <PhotoStart
              scanning={scanning === 'camera' || scanning === 'photos' ? scanning : null}
              busy={!!scanning || !!draftActionBusy}
              canResume={hasProtectedImport}
              reading={draftActionBusy === 'reading'}
              scan={requestScan}
              resume={handleResumeProtectedDraft}
              manual={() => {
                setEnhance(false)
                handleAddManual()
              }}
              enhanced={enhanced}
              enhance={
                !vaultUnlocked && (
                  <Enhancement enabled={enhanced} toggle={() => setEnhance(!enhance)} busy={busy} />
                )
              }
              notices={
                <>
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

                  {feedback && (
                    <p className="ocr-feedback" role="status">
                      {feedback}
                    </p>
                  )}
                </>
              }
            />
          </div>
        </div>
      </Sheet>
    )
  }

  const item = activeItem
  const activePos = item ? pendingItems.indexOf(item) : -1
  const canMerge = item && pendingItems[activePos + 1]
  // A fresh scan is entered from the ordinary area. A protected draft always
  // keeps its explicit scope. Approval is the only action that commits a row.
  const candidate = item && { ...item, visibility: item.visibility ?? ('ordinary' as const) }
  const duplicate = candidate && !candidate.allowDuplicate && findDuplicate(candidate)
  const dateHint =
    item &&
    !item.dateConfirmed &&
    item.precision !== 'pending' &&
    (item.riskFlags?.includes('suspect-date')
      ? '日期存疑'
      : item.riskFlags?.includes('borrowed-year')
        ? '年份来自上文'
        : '')
  const error = (itemError?.id === item?.id && itemError?.message) || scanError || draftSaveError
  const pick = (next: DraftItem) => {
    if (busy || next.status === 'saved') return
    if (next.status === 'skipped') updateItem(next.id, { status: 'pending' })
    setFeedback('')
    setActiveId(next.id)
    closePanel()
  }
  const chooseDate = (date: string, precision: DatePrecision) => {
    if (!item) return
    updateItem(item.id, {
      date,
      precision,
      dateConfirmed: true,
      allowDuplicate: false,
      riskReason: undefined,
    })
    setPanel('edit')
  }
  const more = !!item || !!skippedCount || !!image
  const header = more ? (
    <button
      className="icon"
      type="button"
      aria-label="更多操作"
      disabled={busy}
      onClick={() => setPanel('more')}
    >
      <Ellipsis />
    </button>
  ) : null
  const rescan = confirmRescan
  const overlay = !!(panel || fullscreen || adjustOpen || exitConfirmOpen || rescan)
  return (
    <Sheet title={item ? '识别结果' : '照片识别'} onClose={requestClose} right={header}>
      <div className="ocr-root review-page" data-private-draft={hasSensitiveDraft ? '1' : undefined}>
        <div className="review-main" inert={overlay}>
          <div className="review-scroll" ref={reviewScroll}>
            {image && (
              <PaperPreview
                image={image}
                box={item ? getUnionBox(getItemBoxes(item)) : null}
                open={() => setFullscreen(true)}
                loaded={(width, height) => setImageSize({ width, height })}
              />
            )}
            {item && candidate ? (
              <section className="today-feed review-feed" aria-label="待确认记录">
                <div className="review-caption">
                  <h2>
                    待确认 <span>{pendingItems.length}</span>
                  </h2>
                  {savedCount + skippedCount > 0 && (
                    <button type="button" className="link" onClick={() => setPanel('list')}>
                      已处理 {savedCount + skippedCount} 条 <ChevronRight size={16} />
                    </button>
                  )}
                </div>
                {pendingItems.map((row) => {
                  const selected = row.id === item.id
                  const record = asEntry(row)
                  return (
                    <article key={row.id} className="review-entry" data-current={selected || undefined}>
                      <RecordRow
                        entry={record}
                        disabled={busy}
                        aria-current={selected || undefined}
                        onClick={() => (selected ? setPanel('edit') : pick(row))}
                      />
                      {selected && (
                        <div className="review-decision">
                          {!!dateHint && <small className="review-hint">{dateHint}</small>}
                          {duplicate && (
                            <div className="review-match">
                              <strong>
                                {duplicate.kind === 'exact'
                                  ? '已有相同记录'
                                  : duplicate.kind === 'similar'
                                    ? '已有相似记录'
                                    : '当天还有一条记录'}
                              </strong>
                              <p>{duplicate.entry.text}</p>
                            </div>
                          )}
                          {(error || feedback) && !duplicate && (
                            <p className="review-feedback" role={error ? 'alert' : 'status'}>
                              {error || feedback}
                            </p>
                          )}
                          <div className="review-tools">
                            <button
                              type="button"
                              className="review-scope"
                              aria-pressed={!!record.private}
                              disabled={busy}
                              onClick={() =>
                                updateItem(item.id, {
                                  visibility: record.private ? 'ordinary' : 'private',
                                  allowDuplicate: false,
                                })
                              }
                            >
                              {record.private ? <Lock size={16} /> : <LockOpen size={16} />}
                              {record.private ? '私密' : '普通'}
                            </button>
                            <button type="button" disabled={busy} onClick={() => setPanel('edit')}>
                              <PencilLine size={16} />
                              编辑
                            </button>
                            <button type="button" disabled={busy} onClick={() => handleSkipItem(item)}>
                              跳过
                            </button>
                            <button
                              className="primary"
                              type="button"
                              disabled={busy || !record.text}
                              onClick={() =>
                                void handleSaveItem({
                                  ...candidate,
                                  dateConfirmed: true,
                                  allowDuplicate: !!duplicate || candidate.allowDuplicate,
                                })
                              }
                            >
                              <Check size={18} aria-hidden />
                              {savingId === item.id ? '保存中…' : duplicate ? '仍然保留' : '通过'}
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  )
                })}
              </section>
            ) : items.length ? (
              <section className="review-complete">
                <Check size={30} aria-hidden />
                <h3>校对完成</h3>
                <p>
                  已保存 {savedCount} 条{skippedCount > 0 && '，跳过 ' + skippedCount + ' 条'}
                </p>
                {skippedCount > 0 && (
                  <button type="button" onClick={() => setPanel('list')}>
                    查看跳过的条目
                  </button>
                )}
                {cleanupFailed && (
                  <button
                    type="button"
                    className="ocr-discard"
                    disabled={busy}
                    onClick={() => void clearProtectedDraftSafely()}
                  >
                    重试清理草稿
                  </button>
                )}
              </section>
            ) : (
              <section className="review-complete">
                <ScanLine size={30} aria-hidden />
                <h3>未识别到文字</h3>
                <button type="button" disabled={busy} onClick={() => setFullscreen(true)}>
                  调整原图或框选补录
                </button>
              </section>
            )}
          </div>
          {!item && (
            <footer className="review-footer">
              {error && <p role="alert">{error}</p>}
              <div className="review-actions">
                {isNative ? (
                  <button
                    type="button"
                    className="soft"
                    disabled={busy}
                    onClick={() => requestScan('camera')}
                  >
                    {items.length ? '再拍一页' : '重拍'}
                  </button>
                ) : (
                  <button className="soft" type="button" onClick={() => void executeDiscardAndClose(false)}>
                    再试一遍
                  </button>
                )}
                <button
                  className="primary"
                  disabled={busy}
                  type="button"
                  onClick={() => (items.length ? onClose() : handleAddManual())}
                >
                  {items.length ? '完成' : '手动补一条'}
                </button>
              </div>
            </footer>
          )}
        </div>

        {panel === 'edit' && item && (
          <ReviewDrawer title="编辑记录" close={closePanel}>
            <button
              type="button"
              className="review-date-label"
              aria-label={'修改日期，' + dateLabel(item.date, item.precision)}
              onClick={() => setPanel('date')}
            >
              <Calendar size={18} />
              {dateLabel(item.date, item.precision)}
              <ChevronRight size={16} />
            </button>
            <textarea
              className="ocr-textarea"
              aria-label="正文"
              value={item.text}
              rows={5}
              placeholder="写下这条记录"
              onChange={(e) =>
                updateItem(item.id, {
                  text: e.target.value,
                  allowDuplicate: false,
                })
              }
            />
            <label className="review-meta">
              标签
              <input
                className="ocr-input"
                placeholder="多个标签用顿号分隔"
                value={item.tagsText}
                onChange={(e) => updateItem(item.id, { tagsText: e.target.value })}
              />
            </label>
            <button className="primary full" type="button" onClick={closePanel}>
              完成
            </button>
          </ReviewDrawer>
        )}
        {panel === 'more' && (
          <ReviewDrawer title="更多操作" close={closePanel}>
            <div className="review-menu">
              {item && (
                <>
                  {item.visibility === 'private' &&
                    !isPrivateProbeAllowed &&
                    isNative &&
                    item.precision !== 'pending' &&
                    item.date && (
                      <button
                        type="button"
                        onClick={() => {
                          closePanel()
                          void handleCheckPrivateDuplicate(item)
                        }}
                      >
                        <Lock />
                        验证后查重
                      </button>
                    )}
                  <button type="button" onClick={() => setPanel('metadata')}>
                    <Tags />
                    对象和动作
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closePanel()
                      handleSplit(item)
                    }}
                  >
                    <Scissors />
                    拆分这条
                  </button>
                  {canMerge && (
                    <button
                      type="button"
                      onClick={() => {
                        closePanel()
                        handleMergeNext(item)
                      }}
                    >
                      <Merge />
                      合并下一条
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  closePanel()
                  handleAddManual()
                }}
              >
                <Plus />
                补一条
              </button>
              {!!sourceLines.length && (
                <button type="button" onClick={() => setPanel('transcript')}>
                  <List />
                  识别原文
                </button>
              )}
              {image && (
                <button
                  type="button"
                  onClick={() => {
                    closePanel()
                    setFullscreen(true)
                  }}
                >
                  <Maximize2 />
                  查看整页
                </button>
              )}
              {isNative ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      closePanel()
                      requestScan('camera')
                    }}
                  >
                    <Camera />
                    重拍
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closePanel()
                      requestScan('photos')
                    }}
                  >
                    <ImageIcon />
                    相册
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    closePanel()
                    void handleResumeProtectedDraft()
                  }}
                >
                  <Lock />
                  续校
                </button>
              )}
            </div>
          </ReviewDrawer>
        )}
        {panel === 'date' && item && (
          <ReviewDateDrawer item={item} close={() => setPanel('edit')} save={chooseDate} />
        )}
        {panel === 'metadata' && item && (
          <ReviewDrawer title="对象和动作" close={closePanel}>
            {(
              [
                ['object', '对象', '人或物'],
                ['action', '动作', '做了什么'],
              ] as const
            ).map(([key, label, placeholder]) => (
              <label key={key} className="review-meta">
                {label}
                <input
                  className="ocr-input"
                  placeholder={placeholder}
                  value={item[key]}
                  onChange={(e) => updateItem(item.id, { [key]: e.target.value })}
                />
              </label>
            ))}
            <button type="button" className="primary full" onClick={closePanel}>
              完成
            </button>
          </ReviewDrawer>
        )}
        {panel === 'list' && (
          <ReviewDrawer title="全部条目" close={closePanel}>
            <div className="review-index">
              {items.map((row, idx) => (
                <button
                  key={row.id}
                  type="button"
                  disabled={row.status === 'saved'}
                  aria-current={row === item || undefined}
                  onClick={() => pick(row)}
                >
                  <span>{idx + 1}</span>
                  <span>{row.text || '空白条目'}</span>
                  {row.status !== 'pending' && <small>{row.status === 'saved' ? '已保存' : '恢复'}</small>}
                </button>
              ))}
            </div>
          </ReviewDrawer>
        )}
        {panel === 'transcript' && (
          <ReviewDrawer title="识别原文" close={closePanel}>
            <div className="review-index">
              {sourceLines.map((line, idx) => {
                const linked = pendingItems.find((it) => it.lineRefs.includes(idx + 1))
                return (
                  line.trim() && (
                    <button
                      type="button"
                      key={idx}
                      aria-current={linked === item || undefined}
                      disabled={!linked}
                      onClick={() => linked && pick(linked)}
                    >
                      <span>{idx + 1}</span>
                      <span>{line}</span>
                    </button>
                  )
                )
              })}
            </div>
          </ReviewDrawer>
        )}
        {rescan && (
          <ReviewDrawer title="更换照片？" close={() => setConfirmRescan(null)} alert>
            <p>未保存的 {pendingItems.length} 条会被替换。</p>
            <button
              type="button"
              className="primary full"
              data-dialog-focus
              onClick={() => setConfirmRescan(null)}
            >
              继续校对
            </button>
            <button type="button" className="ocr-discard" onClick={() => void runScan(rescan)}>
              {rescan === 'camera' ? '继续重拍' : '继续选图'}
            </button>
          </ReviewDrawer>
        )}
        {exitConfirmOpen && (
          <ReviewDrawer title="尚未完成校对" alert close={dismissExit} busy={!!draftActionBusy}>
            <p>
              {pendingItems.length ? '还有 ' + pendingItems.length + ' 条未保存。' : '这张照片还未处理。'}
            </p>
            {draftSaveError && <p role="alert">{draftSaveError}</p>}
            <button
              type="button"
              className="primary full"
              data-dialog-focus
              disabled={busy}
              onClick={dismissExit}
            >
              继续校对
            </button>
            <button
              type="button"
              className="soft full"
              disabled={busy}
              onClick={() => void handleSaveDraft()}
            >
              {draftActionBusy === 'saving' ? '正在保存…' : draftSaveError ? '重试留作草稿' : '留作草稿'}
            </button>
            <button
              type="button"
              className="ocr-discard"
              disabled={busy}
              onClick={() => {
                if (draftSaveError && draftPersistedRef.current) {
                  wipeAll()
                  onClose()
                } else void executeDiscardAndClose(true)
              }}
            >
              {draftSaveError && draftPersistedRef.current ? '保留原草稿并退出' : '放弃进度并退出'}
            </button>
          </ReviewDrawer>
        )}
        {renderFullscreenViewer()}
        {renderAdjustModal()}
      </div>
    </Sheet>
  )
}

export default Ocr

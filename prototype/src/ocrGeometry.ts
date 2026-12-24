export type RawBox = {
  x: number
  y: number
  width: number
  height: number
}

/** 归一化矩形坐标，范围 [0, 1]，相对于原图宽高。 */
export type NormalizedBox = {
  x: number
  y: number
  width: number
  height: number
}

export type Point = {
  x: number
  y: number
}

export type Quad = [Point, Point, Point, Point] // [左上, 右上, 右下, 左下]，归一化 [0, 1]

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function isValidRawBox(box: RawBox | undefined | null): box is RawBox {
  if (!box) return false
  return (
    Number.isFinite(box.x) &&
    Number.isFinite(box.y) &&
    Number.isFinite(box.width) &&
    Number.isFinite(box.height) &&
    box.width > 0 &&
    box.height > 0
  )
}

/**
 * 将原生 OCR 返回的 line boxes 统一归一化为 [0, 1] 比例坐标。
 * 兼容两类宿主返回值：
 * 1. 已归一化坐标（iOS Vision 等，x/y/w/h 均在 [0, 1] 范围）
 * 2. 像素坐标（Android ML Kit / Canvas 等，需要配合图片宽高换算）
 */
export function normalizeBoxes(
  rawBoxes: (RawBox | undefined | null)[] | undefined,
  imgWidth: number,
  imgHeight: number,
): (NormalizedBox | null)[] {
  if (!Array.isArray(rawBoxes) || rawBoxes.length === 0) return []
  const validBoxes = rawBoxes.filter(isValidRawBox)
  if (validBoxes.length === 0) return rawBoxes.map(() => null)

  const looksNormalized = validBoxes.every(
    (b) =>
      b.x >= -0.05 &&
      b.y >= -0.05 &&
      b.width <= 1.05 &&
      b.height <= 1.05 &&
      b.x + b.width <= 1.1 &&
      b.y + b.height <= 1.1,
  )

  const scaleX = looksNormalized ? 1 : imgWidth > 0 ? imgWidth : 0
  const scaleY = looksNormalized ? 1 : imgHeight > 0 ? imgHeight : 0
  if (scaleX <= 0 || scaleY <= 0) return rawBoxes.map(() => null)

  return rawBoxes.map((b) => {
    if (!isValidRawBox(b)) return null
    const x = clamp01(b.x / scaleX)
    const y = clamp01(b.y / scaleY)
    const right = clamp01((b.x + b.width) / scaleX)
    const bottom = clamp01((b.y + b.height) / scaleY)
    const width = right - x
    const height = bottom - y
    if (width <= 0.001 || height <= 0.001) return null
    return { x, y, width, height }
  })
}

export function normalizeRect(p1: Point, p2: Point): NormalizedBox {
  const x = clamp01(Math.min(p1.x, p2.x))
  const y = clamp01(Math.min(p1.y, p2.y))
  const right = clamp01(Math.max(p1.x, p2.x))
  const bottom = clamp01(Math.max(p1.y, p2.y))
  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
  }
}

export function isMeaningfulBox(box: NormalizedBox | null | undefined, minW = 0.03, minH = 0.02): boolean {
  if (!box) return false
  return box.width >= minW && box.height >= minH
}

export function getUnionBox(boxes: (NormalizedBox | null | undefined)[]): NormalizedBox | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let found = false
  for (const b of boxes) {
    if (!b || b.width <= 0 || b.height <= 0) continue
    found = true
    minX = Math.min(minX, b.x)
    minY = Math.min(minY, b.y)
    maxX = Math.max(maxX, b.x + b.width)
    maxY = Math.max(maxY, b.y + b.height)
  }
  if (!found) return null
  return {
    x: clamp01(minX),
    y: clamp01(minY),
    width: clamp01(maxX - minX),
    height: clamp01(maxY - minY),
  }
}

export function defaultCropBox(): NormalizedBox {
  return { x: 0.04, y: 0.04, width: 0.92, height: 0.92 }
}

export function defaultQuad(): Quad {
  return [
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 },
  ]
}

export function fullQuad(): Quad {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ]
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

/** 校验四角四边形是否严格凸且面积足够（避免透视畸变反转或自交）。 */
export function isValidConvexQuad(quad: Quad): boolean {
  let sign = 0
  let area2 = 0
  for (let i = 0; i < 4; i++) {
    const o = quad[i]
    const a = quad[(i + 1) % 4]
    const b = quad[(i + 2) % 4]
    const c = cross(o, a, b)
    if (Math.abs(c) < 1e-4) return false
    const s = c > 0 ? 1 : -1
    if (sign === 0) sign = s
    else if (sign !== s) return false
    area2 += o.x * a.y - a.x * o.y
  }
  return Math.abs(area2) * 0.5 >= 0.02
}

/** 估算透视校正后的目标矩形宽高（像素）。 */
export function estimateQuadOutputSize(quad: Quad, imgWidth: number, imgHeight: number, maxSide = 1800) {
  const px = quad.map((p) => ({ x: p.x * imgWidth, y: p.y * imgHeight }))
  const dist = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
  const topW = dist(px[0], px[1])
  const bottomW = dist(px[3], px[2])
  const leftH = dist(px[0], px[3])
  const rightH = dist(px[1], px[2])
  let width = Math.max(16, Math.round(Math.max(topW, bottomW)))
  let height = Math.max(16, Math.round(Math.max(leftH, rightH)))
  const longest = Math.max(width, height)
  if (longest > maxSide) {
    const scale = maxSide / longest
    width = Math.max(16, Math.round(width * scale))
    height = Math.max(16, Math.round(height * scale))
  }
  return { width, height }
}

/**
 * 求解 8x8 线性方程组，得到从目标矩形 [0..dstW, 0..dstH] 映射回源图四边形的 3x3 单应矩阵 H (h22=1)。
 * 返回长度为 8 的数组 [h00, h01, h02, h10, h11, h12, h20, h21]。
 */
export function computeHomography(
  src: [Point, Point, Point, Point],
  dst: [Point, Point, Point, Point],
): number[] | null {
  const A: number[][] = []
  const b: number[] = []
  for (let i = 0; i < 4; i++) {
    const sx = src[i].x
    const sy = src[i].y
    const dx = dst[i].x
    const dy = dst[i].y
    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy])
    b.push(dx)
    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy])
    b.push(dy)
  }
  // 高斯消元（部分主元）
  const n = 8
  const M = A.map((row, i) => [...row, b[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row
    }
    if (Math.abs(M[pivot][col]) < 1e-10) return null
    if (pivot !== col) {
      const tmp = M[col]
      M[col] = M[pivot]
      M[pivot] = tmp
    }
    const div = M[col][col]
    for (let j = col; j <= n; j++) M[col][j] /= div
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = M[row][col]
      if (Math.abs(factor) < 1e-12) continue
      for (let j = col; j <= n; j++) M[row][j] -= factor * M[col][j]
    }
  }
  return M.map((row) => row[n])
}

export function applyHomography(H: number[], x: number, y: number): Point | null {
  const denom = H[6] * x + H[7] * y + 1
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-8) return null
  return {
    x: (H[0] * x + H[1] * y + H[2]) / denom,
    y: (H[3] * x + H[4] * y + H[5]) / denom,
  }
}

export function buildEntryFingerprint(
  date: string,
  text: string,
  visibility: 'ordinary' | 'private',
): string {
  const normText = text.replace(/[\s\u3000]+/g, '').trim()
  return `${visibility}|${date}|${normText}`
}

export function isSimilarEntryText(a: string, b: string): boolean {
  const na = a.replace(/[\s\u3000，。；、！？,.!?]/g, '').toLowerCase()
  const nb = b.replace(/[\s\u3000，。；、！？,.!?]/g, '').toLowerCase()
  if (!na || !nb) return false
  if (na === nb) return true
  const shorter = na.length <= nb.length ? na : nb
  const longer = na.length <= nb.length ? nb : na
  if (shorter.length >= 4 && longer.includes(shorter)) return true
  // 简易 2-gram 重合度
  if (shorter.length >= 4) {
    const gramsA = new Set<string>()
    for (let i = 0; i < shorter.length - 1; i++) gramsA.add(shorter.slice(i, i + 2))
    let hit = 0
    for (const g of gramsA) {
      if (longer.includes(g)) hit++
    }
    if (gramsA.size > 0 && hit / gramsA.size >= 0.7) return true
  }
  return false
}

export const IMPORT_DRAFT_VERSION = 1

export type PersistedDraftItem = {
  id: string
  lineRefs: number[]
  manualBox?: NormalizedBox | null
  text: string
  date: string
  precision: 'day' | 'month' | 'pending'
  riskReason?: string
  riskFlags?: string[]
  dateConfirmed: boolean
  visibility: 'ordinary' | 'private' | null
  object: string
  action: string
  tagsText: string
  status: 'pending' | 'saved' | 'skipped'
  allowDuplicate?: boolean
}

export type PersistedImportDraft = {
  version: number
  savedAt: string
  image: string | null
  originalImage?: string | null
  sourceLines: string[]
  rawBoxes?: (RawBox | null)[]
  headerYear: number | null
  items: PersistedDraftItem[]
  savedEntryIds: string[]
  savedFingerprints: string[]
}

export function serializeImportDraft(draft: Omit<PersistedImportDraft, 'version' | 'savedAt'>): string {
  // 若当前图与原图一致，不重复存储两份图片数据，降低加密写入体积
  const originalImage =
    draft.originalImage && draft.originalImage !== draft.image ? draft.originalImage : null
  const payload: PersistedImportDraft = {
    version: IMPORT_DRAFT_VERSION,
    savedAt: new Date().toISOString(),
    image: draft.image,
    originalImage,
    sourceLines: draft.sourceLines,
    rawBoxes: draft.rawBoxes,
    headerYear: draft.headerYear,
    items: draft.items,
    savedEntryIds: Array.from(new Set(draft.savedEntryIds)),
    savedFingerprints: Array.from(new Set(draft.savedFingerprints)),
  }
  return JSON.stringify(payload)
}

function isValidBoxOrNull(value: unknown): value is NormalizedBox | null {
  if (value === null || value === undefined) return true
  if (typeof value !== 'object') return false
  const b = value as Record<string, unknown>
  return (
    typeof b.x === 'number' &&
    typeof b.y === 'number' &&
    typeof b.width === 'number' &&
    typeof b.height === 'number' &&
    Number.isFinite(b.x) &&
    Number.isFinite(b.y) &&
    Number.isFinite(b.width) &&
    Number.isFinite(b.height)
  )
}

/** 安全反序列化受保护续校草稿；若已存在已入库 ID，则强制标记为 saved 防止重启重复入库。 */
export function parseImportDraft(
  raw: string | null,
  existingEntryIds?: ReadonlySet<string>,
): { ok: true; draft: PersistedImportDraft } | { ok: false; reason: 'empty' | 'corrupt' } {
  if (!raw || !raw.trim()) return { ok: false, reason: 'empty' }
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedImportDraft>
    if (!parsed || typeof parsed !== 'object' || parsed.version !== IMPORT_DRAFT_VERSION) {
      return { ok: false, reason: 'corrupt' }
    }
    if (!Array.isArray(parsed.items) || !Array.isArray(parsed.sourceLines)) {
      return { ok: false, reason: 'corrupt' }
    }
    const savedEntryIds = Array.isArray(parsed.savedEntryIds)
      ? parsed.savedEntryIds.filter((s): s is string => typeof s === 'string')
      : []
    const savedFingerprints = Array.isArray(parsed.savedFingerprints)
      ? parsed.savedFingerprints.filter((s): s is string => typeof s === 'string')
      : []
    const savedIdSet = new Set(savedEntryIds)
    const items: PersistedDraftItem[] = []
    for (const rawItem of parsed.items) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const it = rawItem as Partial<PersistedDraftItem>
      if (typeof it.id !== 'string' || typeof it.text !== 'string' || typeof it.date !== 'string') {
        continue
      }
      const precision =
        it.precision === 'day' || it.precision === 'month' || it.precision === 'pending'
          ? it.precision
          : 'pending'
      const visibility = it.visibility === 'ordinary' || it.visibility === 'private' ? it.visibility : null
      let status: 'pending' | 'saved' | 'skipped' =
        it.status === 'saved' || it.status === 'skipped' ? it.status : 'pending'
      if (savedIdSet.has(it.id) || existingEntryIds?.has(it.id)) {
        status = 'saved'
      }
      items.push({
        id: it.id,
        lineRefs: Array.isArray(it.lineRefs)
          ? it.lineRefs.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0)
          : [],
        manualBox: isValidBoxOrNull(it.manualBox) ? (it.manualBox ?? null) : null,
        text: it.text,
        date: it.date,
        precision,
        riskReason: typeof it.riskReason === 'string' ? it.riskReason : undefined,
        riskFlags: Array.isArray(it.riskFlags)
          ? it.riskFlags.filter((f): f is string => typeof f === 'string')
          : undefined,
        dateConfirmed: Boolean(it.dateConfirmed),
        visibility,
        object: typeof it.object === 'string' ? it.object : '',
        action: typeof it.action === 'string' ? it.action : '',
        tagsText: typeof it.tagsText === 'string' ? it.tagsText : '',
        status,
        allowDuplicate: Boolean(it.allowDuplicate),
      })
    }
    const image = typeof parsed.image === 'string' ? parsed.image : null
    const originalImage =
      typeof parsed.originalImage === 'string' && parsed.originalImage ? parsed.originalImage : image
    const rawBoxes = Array.isArray(parsed.rawBoxes)
      ? parsed.rawBoxes.map((b) => (isValidBoxOrNull(b) && b ? b : null))
      : undefined
    return {
      ok: true,
      draft: {
        version: IMPORT_DRAFT_VERSION,
        savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
        image,
        originalImage,
        sourceLines: parsed.sourceLines.filter((s): s is string => typeof s === 'string'),
        rawBoxes,
        headerYear: typeof parsed.headerYear === 'number' ? parsed.headerYear : null,
        items,
        savedEntryIds,
        savedFingerprints,
      },
    }
  } catch {
    return { ok: false, reason: 'corrupt' }
  }
}

/** Run only inside an authenticated snapshot. Never expose vault IDs beyond matching rows. */
export function reconcileImport(raw: string | undefined, entries: readonly { id: string; private?: boolean }[]) {
  if (!raw) return raw
  const parsed = parseImportDraft(raw)
  if (!parsed.ok) return raw
  const byId = new Map(entries.map((e) => [e.id, e]))
  const { draft } = parsed
  const saved = new Set(draft.savedEntryIds)
  let changed = false
  for (const item of draft.items) {
    const match = byId.get(item.id)
    if (!match) continue
    if (item.status !== 'saved' || !saved.has(item.id) || (match.private && item.visibility !== 'private')) {
      changed = true
      item.status = 'saved'
      if (match.private) item.visibility = 'private'
      saved.add(item.id)
    }
  }
  if (!changed) return raw
  if (!draft.items.some((item) => item.status === 'pending')) return undefined
  return JSON.stringify({ ...draft, savedEntryIds: [...saved] })
}

export function isUnsupportedScanImageError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /不支持|未实现|unknown|unsupported|not implemented|invalid op|scanImage/i.test(msg)
}

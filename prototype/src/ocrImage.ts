import {
  applyHomography,
  clamp01,
  computeHomography,
  estimateQuadOutputSize,
  isValidConvexQuad,
  type NormalizedBox,
  type Quad,
} from './ocrGeometry'

const MAX_OUTPUT_SIDE = 1800
const OUTPUT_MIME = 'image/jpeg'
const OUTPUT_QUALITY = 0.88

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('无法读取图片，请重试或重新选图'))
    img.src = src
  })
}

function fitWithin(width: number, height: number, maxSide: number) {
  const longest = Math.max(width, height)
  if (longest <= maxSide)
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) }
  const scale = maxSide / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** 本地旋转（支持 90° 步进 + ±15° 微调校平），不上传任何图像。 */
export async function rotateImage(
  src: string,
  quarterTurns: number,
  fineDegrees = 0,
  maxSide = MAX_OUTPUT_SIDE,
): Promise<string> {
  const totalDeg = quarterTurns * 90 + fineDegrees
  if (Math.abs(totalDeg % 360) < 0.01) return src
  const img = await loadImageElement(src)
  const rad = (totalDeg * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  const rawW = img.naturalWidth * cos + img.naturalHeight * sin
  const rawH = img.naturalWidth * sin + img.naturalHeight * cos
  const { width, height } = fitWithin(rawW, rawH, maxSide)
  const scale = width / rawW

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境无法处理图片')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.translate(width / 2, height / 2)
  ctx.rotate(rad)
  ctx.scale(scale, scale)
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
  return canvas.toDataURL(OUTPUT_MIME, OUTPUT_QUALITY)
}

/** 本地裁切归一化矩形区域 [0, 1]，用于原图裁边和手动框选补录。 */
export async function cropNormalizedRegion(
  src: string,
  box: NormalizedBox,
  maxSide = MAX_OUTPUT_SIDE,
): Promise<string> {
  const img = await loadImageElement(src)
  const sx = Math.floor(clamp01(box.x) * img.naturalWidth)
  const sy = Math.floor(clamp01(box.y) * img.naturalHeight)
  const sw = Math.max(8, Math.round(clamp01(box.width) * img.naturalWidth))
  const sh = Math.max(8, Math.round(clamp01(box.height) * img.naturalHeight))
  const safeW = Math.min(sw, img.naturalWidth - sx)
  const safeH = Math.min(sh, img.naturalHeight - sy)
  if (safeW < 4 || safeH < 4) throw new Error('裁切区域太小，请重新调整')

  const { width, height } = fitWithin(safeW, safeH, maxSide)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前环境无法处理图片')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(img, sx, sy, safeW, safeH, 0, 0, width, height)
  return canvas.toDataURL(OUTPUT_MIME, OUTPUT_QUALITY)
}

/** 本地透视校正：将四角凸四边形拉直为矩形，使用双线性插值保持文字清晰。 */
export async function perspectiveWarpImage(src: string, quad: Quad, maxSide = 1600): Promise<string> {
  if (!isValidConvexQuad(quad)) {
    throw new Error('四角位置交叉或区域过小，请拖动四个角点围住纸页')
  }
  const img = await loadImageElement(src)
  const srcCanvas = document.createElement('canvas')
  const srcFit = fitWithin(img.naturalWidth, img.naturalHeight, maxSide)
  srcCanvas.width = srcFit.width
  srcCanvas.height = srcFit.height
  const srcCtx = srcCanvas.getContext('2d')
  if (!srcCtx) throw new Error('当前环境无法处理图片')
  srcCtx.drawImage(img, 0, 0, srcFit.width, srcFit.height)
  const srcData = srcCtx.getImageData(0, 0, srcFit.width, srcFit.height)

  const outSize = estimateQuadOutputSize(quad, srcFit.width, srcFit.height, maxSide)
  const dstW = outSize.width
  const dstH = outSize.height

  const srcPts: Quad = [
    { x: quad[0].x * (srcFit.width - 1), y: quad[0].y * (srcFit.height - 1) },
    { x: quad[1].x * (srcFit.width - 1), y: quad[1].y * (srcFit.height - 1) },
    { x: quad[2].x * (srcFit.width - 1), y: quad[2].y * (srcFit.height - 1) },
    { x: quad[3].x * (srcFit.width - 1), y: quad[3].y * (srcFit.height - 1) },
  ]
  const dstPts: Quad = [
    { x: 0, y: 0 },
    { x: dstW - 1, y: 0 },
    { x: dstW - 1, y: dstH - 1 },
    { x: 0, y: dstH - 1 },
  ]

  // 反向映射：目标像素 (dx, dy) -> 源图坐标 (sx, sy)
  const invH = computeHomography(dstPts, srcPts)
  if (!invH) throw new Error('无法计算透视变换，请重新调整四角')

  const dstCanvas = document.createElement('canvas')
  dstCanvas.width = dstW
  dstCanvas.height = dstH
  const dstCtx = dstCanvas.getContext('2d')
  if (!dstCtx) throw new Error('当前环境无法处理图片')
  const dstData = dstCtx.createImageData(dstW, dstH)

  const sp = srcData.data
  const dp = dstData.data
  const maxX = srcFit.width - 1
  const maxY = srcFit.height - 1

  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const mapped = applyHomography(invH, x, y)
      const di = (y * dstW + x) * 4
      if (!mapped || mapped.x < 0 || mapped.y < 0 || mapped.x > maxX || mapped.y > maxY) {
        dp[di] = 255
        dp[di + 1] = 255
        dp[di + 2] = 255
        dp[di + 3] = 255
        continue
      }
      const x0 = Math.floor(mapped.x)
      const y0 = Math.floor(mapped.y)
      const x1 = Math.min(maxX, x0 + 1)
      const y1 = Math.min(maxY, y0 + 1)
      const fx = mapped.x - x0
      const fy = mapped.y - y0

      const i00 = (y0 * srcFit.width + x0) * 4
      const i10 = (y0 * srcFit.width + x1) * 4
      const i01 = (y1 * srcFit.width + x0) * 4
      const i11 = (y1 * srcFit.width + x1) * 4

      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy

      dp[di] = sp[i00] * w00 + sp[i10] * w10 + sp[i01] * w01 + sp[i11] * w11
      dp[di + 1] = sp[i00 + 1] * w00 + sp[i10 + 1] * w10 + sp[i01 + 1] * w01 + sp[i11 + 1] * w11
      dp[di + 2] = sp[i00 + 2] * w00 + sp[i10 + 2] * w10 + sp[i01 + 2] * w01 + sp[i11 + 2] * w11
      dp[di + 3] = 255
    }
  }

  dstCtx.putImageData(dstData, 0, 0)
  return dstCanvas.toDataURL(OUTPUT_MIME, OUTPUT_QUALITY)
}

export type SamplePaperAsset = {
  image: string
  boxes: NormalizedBox[]
  width: number
  height: number
}

/** 离线生成浏览器演示用旧笔记纸页图及对应精确行坐标，零外部依赖。 */
export function generateSamplePaperAsset(
  lines: { lineNo: number; text: string }[],
  header = '2019 年',
): SamplePaperAsset | null {
  if (typeof document === 'undefined') return null
  const width = 760
  const height = 420
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  // 纸页背景
  ctx.fillStyle = '#fdfaf2'
  ctx.fillRect(0, 0, width, height)

  // 左侧装订竖线
  ctx.strokeStyle = '#e6c8c0'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(64, 0)
  ctx.lineTo(64, height)
  ctx.stroke()

  // 横线
  ctx.strokeStyle = '#dde4ee'
  ctx.lineWidth = 1.5
  for (let y = 78; y < height - 24; y += 64) {
    ctx.beginPath()
    ctx.moveTo(28, y)
    ctx.lineTo(width - 28, y)
    ctx.stroke()
  }

  // 页眉年份
  ctx.fillStyle = '#526073'
  ctx.font = '600 22px "Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", sans-serif'
  ctx.fillText(`页眉：${header}`, 82, 54)
  ctx.fillStyle = '#8b97a8'
  ctx.font = '500 18px "PingFang SC", system-ui, sans-serif'
  ctx.fillText('仅样例 · 非真实识别', width - 220, 54)

  // 行内容与精确归一化坐标
  const boxes: NormalizedBox[] = []
  ctx.fillStyle = '#182638'
  ctx.font = '500 26px "Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", sans-serif'
  const startY = 126
  const rowGap = 64

  lines.forEach((line, idx) => {
    const baselineY = startY + idx * rowGap
    const label = `${line.text}`
    ctx.fillText(label, 82, baselineY)
    const measured = Math.min(width - 110, Math.max(180, ctx.measureText(label).width + 20))
    boxes.push({
      x: 74 / width,
      y: (baselineY - 34) / height,
      width: (measured + 12) / width,
      height: 46 / height,
    })
  })

  // 角落手写备注（供演示手动框选补录）
  ctx.fillStyle = '#526073'
  ctx.font = '500 20px "Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", sans-serif'
  const marginY = startY + lines.length * rowGap + 18
  ctx.fillText('角注：钥匙备了一份放书房抽屉', 82, Math.min(height - 30, marginY))

  return {
    image: canvas.toDataURL('image/png'),
    boxes,
    width,
    height,
  }
}

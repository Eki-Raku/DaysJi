// Port of KnowMyShare mobile/shared/src/commonMain/kotlin/kms/ui/PhotoMask.kt
// (8e9f257). View coordinates are separate from the complete output page.
export type Point = { x: number; y: number }
export type Size = { width: number; height: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export const maxPhotoBytes = 4 * 1024 * 1024

export function pngBytes(png: string) {
  const encoded = png.length - 'data:image/png;base64,'.length
  return (encoded / 4) * 3 - (png.endsWith('==') ? 2 : png.endsWith('=') ? 1 : 0)
}

function encodePage(canvas: HTMLCanvasElement) {
  const png = canvas.toDataURL('image/png')
  if (!png.startsWith('data:image/png;base64,iVBORw0KGgo')) throw new Error('PNG encoding failed')
  return png
}

export function photoOutputSize({ width, height }: Size): Size {
  if (width <= 0 || height <= 0) throw new Error('Invalid photo size')
  const scale = Math.min(1, 1800 / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export class PhotoView {
  private readonly image: Size
  readonly frame: Size
  readonly zoom: number
  readonly scale: number
  readonly origin: Point

  constructor(image: Size, frame: Size, zoom = 1, pan: Point = { x: 0, y: 0 }) {
    this.image = image
    this.frame = frame
    this.zoom = zoom
    this.scale = this.scaleFor(frame)
    const origin = (space: number, pixels: number, shift: number) => {
      const gap = space - pixels * this.scale
      return gap >= 0 ? gap / 2 : clamp(gap / 2 + shift, gap, 0)
    }
    this.origin = {
      x: origin(frame.width, image.width, pan.x),
      y: origin(frame.height, image.height, pan.y),
    }
  }

  private scaleFor(frame: Size) {
    return Math.min(frame.width / this.image.width, frame.height / this.image.height) * this.zoom
  }

  toImage(point: Point): Point {
    return { x: (point.x - this.origin.x) / this.scale, y: (point.y - this.origin.y) / this.scale }
  }

  inFrame(next: Size): PhotoView {
    if (this.frame.width === next.width && this.frame.height === next.height) return this
    if (this.scale === 0 || this.zoom === 1) return new PhotoView(this.image, next)
    const center = this.toImage({ x: this.frame.width / 2, y: this.frame.height / 2 })
    const scale = this.scaleFor(next)
    return new PhotoView(this.image, next, this.zoom, {
      x: (this.image.width / 2 - center.x) * scale,
      y: (this.image.height / 2 - center.y) * scale,
    })
  }

  transform(focus: Point, movement: Point, factor: number): PhotoView {
    if (!this.scale) return this
    const zoom = clamp(this.zoom * factor, 1, 5)
    const scale = (this.scale * zoom) / this.zoom
    const anchor = this.toImage(focus)
    return new PhotoView(this.image, this.frame, zoom, {
      x: focus.x + movement.x - this.frame.width / 2 + (this.image.width / 2 - anchor.x) * scale,
      y: focus.y + movement.y - this.frame.height / 2 + (this.image.height / 2 - anchor.y) * scale,
    })
  }
}

export function photoCanvas(size: Size, alpha = true): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d', { alpha })
  if (!ctx) throw new Error('Canvas is unavailable')
  return ctx
}

function mosaicColor(x: number, y: number): string {
  const light = (x + y) % 2 !== 0
  const grain = (x * 7 + y * 13) % 4 < 2
  if (light) return grain ? '#d2daf0' : '#c2cce6'
  return grain ? '#98a4c2' : '#8996b8'
}

export class PhotoMask {
  readonly size: Size
  private readonly unit: number
  private readonly cell: number
  private readonly columns: number
  private readonly rows: number
  private readonly texture: CanvasRenderingContext2D
  private cells: Uint8Array
  private before?: Uint8Array
  private readonly history: Uint8Array[] = []
  private covered = 0

  constructor(size: Size) {
    this.size = size
    this.unit = Math.min(size.width, size.height) / 720
    this.cell = Math.max(1, Math.round(12 * this.unit), Math.ceil(Math.max(size.width, size.height) / 256))
    this.columns = Math.ceil(size.width / this.cell)
    this.rows = Math.ceil(size.height / this.cell)
    this.cells = new Uint8Array(this.columns * this.rows)
    this.texture = photoCanvas({ width: this.columns, height: this.rows })
  }

  get canUndo() {
    return this.history.length > 0
  }
  get dirty() {
    return this.covered > 0
  }

  private writeCell(index: number, target: number) {
    const x = index % this.columns
    const y = Math.floor(index / this.columns)
    this.covered += target - this.cells[index]
    this.cells[index] = target
    if (target) {
      this.texture.fillStyle = mosaicColor(x, y)
      this.texture.fillRect(x, y, 1, 1)
    } else {
      this.texture.clearRect(x, y, 1, 1)
    }
  }

  private restoreCells(target: Uint8Array) {
    for (let index = 0; index < this.cells.length; index++) {
      if (this.cells[index] !== target[index]) this.writeCell(index, target[index])
    }
    this.cells = target
  }

  stroke(from: Point, to: Point, diameter: number, erase: boolean): boolean {
    const radius = Math.max(0.5, (diameter * this.unit) / 2)
    const dx = to.x - from.x
    const dy = to.y - from.y
    const steps = Math.ceil(Math.hypot(dx, dy) / (radius * 0.45))
    const target = erase ? 0 : 1
    let changed = false
    for (let step = 0; step <= steps; step++) {
      const t = steps ? step / steps : 0
      const x = from.x + dx * t
      const y = from.y + dy * t
      const left = Math.max(0, Math.trunc((x - radius) / this.cell))
      const right = Math.min(this.columns - 1, Math.trunc((x + radius) / this.cell))
      const top = Math.max(0, Math.trunc((y - radius) / this.cell))
      const bottom = Math.min(this.rows - 1, Math.trunc((y + radius) / this.cell))
      for (let row = top; row <= bottom; row++) {
        for (let column = left; column <= right; column++) {
          const index = row * this.columns + column
          if (this.cells[index] === target) continue
          const edgeX = clamp(x, column * this.cell, Math.min(this.size.width, (column + 1) * this.cell))
          const edgeY = clamp(y, row * this.cell, Math.min(this.size.height, (row + 1) * this.cell))
          if ((x - edgeX) ** 2 + (y - edgeY) ** 2 > radius ** 2) continue
          this.before ??= this.cells.slice()
          this.writeCell(index, target)
          changed = true
        }
      }
    }
    return changed
  }

  finish(commit: boolean) {
    if (!this.before) return
    const initial = this.before
    this.before = undefined
    if (!commit) {
      this.restoreCells(initial)
    } else {
      if (this.history.length === 30) this.history.shift()
      this.history.push(initial)
    }
  }

  undo() {
    if (!this.before && this.canUndo) this.restoreCells(this.history.pop()!)
  }

  draw(ctx: CanvasRenderingContext2D, image: CanvasImageSource) {
    const { width, height } = this.size
    ctx.save()
    try {
      ctx.beginPath()
      ctx.rect(0, 0, width, height)
      ctx.clip()
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(image, 0, 0, width, height)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(this.texture.canvas, 0, 0, this.columns * this.cell, this.rows * this.cell)
    } finally {
      ctx.restore()
    }
  }

  renderPng(image: CanvasImageSource): string {
    if (this.before) throw new Error('Unfinished photo stroke')
    const ctx = photoCanvas(this.size, false)
    try {
      this.draw(ctx, image)
      // Re-encode only the composited pixels, including the source page outside the viewport.
      const png = encodePage(ctx.canvas)
      const bytes = pngBytes(png)
      if (bytes <= maxPhotoBytes) return png
      // Camera noise can make a full-resolution PNG exceed the bridge limit.
      // Resize the already opaque composite only, never re-read the source.
      const scale = Math.sqrt(maxPhotoBytes * 0.85 / bytes)
      const width = Math.max(1, Math.round(this.size.width * scale))
      const height = Math.max(1, Math.round(this.size.height * scale))
      const small = photoCanvas({ width, height }, false)
      try {
        small.drawImage(ctx.canvas, 0, 0, width, height)
        return encodePage(small.canvas)
      } finally {
        small.canvas.width = 0
      }
    } finally {
      ctx.canvas.width = 0
    }
  }
}

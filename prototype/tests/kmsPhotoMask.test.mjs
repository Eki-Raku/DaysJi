import assert from 'node:assert/strict'
import test from 'node:test'
import { PhotoMask, PhotoView, photoCanvas, photoOutputSize } from '../src/kmsPhotoMask.ts'

// Cases ported from KMS mobile/shared/src/roomTest/kotlin/kms/ui/PhotoMaskTest.kt (8e9f257).
// The in-memory Canvas double checks geometry, coverage and draw calls in Node.
const point = (x, y) => ({ x, y })
const size = { width: 145, height: 193 }
const white = 0xffffff
const red = 0xff0000
const green = 0x00ff00
const blue = 0x0000ff
const transparent = -1
const png = 'data:image/png;base64,iVBORw0KGgo='

class Raster {
  constructor(canvas, options) {
    this.canvas = canvas
    this.options = options
    this.pixels = new Int32Array(canvas.width * canvas.height).fill(transparent)
    this.state = { x: 0, y: 0, scale: 1, clip: [0, 0, canvas.width, canvas.height] }
    this.stack = []
    this.drawCalls = []
    this.fillStyle = '#000000'
  }

  at(x, y) { return this.pixels[y * this.canvas.width + x] }
  save() { this.stack.push({ ...this.state, fillStyle: this.fillStyle, smoothing: this.imageSmoothingEnabled }) }
  restore() {
    this.state = this.stack.pop()
    this.fillStyle = this.state.fillStyle
    this.imageSmoothingEnabled = this.state.smoothing
  }

  beginPath() {}
  rect(x, y, width, height) { this.path = this.bounds(x, y, width, height) }
  clip() { this.state.clip = this.path }
  setView({ origin, scale }) { Object.assign(this.state, { ...origin, scale }) }

  bounds(x, y, width, height) {
    const { x: left, y: top, scale, clip } = this.state
    return [Math.max(clip[0], Math.ceil(left + x * scale - .5)),
      Math.max(clip[1], Math.ceil(top + y * scale - .5)),
      Math.min(clip[2], Math.ceil(left + (x + width) * scale - .5)),
      Math.min(clip[3], Math.ceil(top + (y + height) * scale - .5))]
  }

  each(x, y, width, height, paint) {
    const [left, top, right, bottom] = this.bounds(x, y, width, height)
    for (let py = top; py < bottom; py++) {
      for (let px = left; px < right; px++) {
        const color = paint(px, py)
        if (color !== undefined) this.pixels[py * this.canvas.width + px] = color
      }
    }
  }

  fillRect(x, y, width, height) {
    this.drawCalls.push('fill')
    const color = Number.parseInt(this.fillStyle.slice(1), 16)
    this.each(x, y, width, height, () => color)
  }

  clearRect(x, y, width, height) { this.each(x, y, width, height, () => transparent) }

  drawImage(image, x, y, width, height) {
    this.drawCalls.push(this.imageSmoothingEnabled ? 'filtered' : 'nearest')
    const { x: left, y: top, scale } = this.state
    this.each(x, y, width, height, (px, py) => {
      const sx = Math.floor(((px + .5 - left) / scale - x) * image.width / width)
      const sy = Math.floor(((py + .5 - top) / scale - y) * image.height / height)
      const color = image.context.at(sx, sy)
      return color === transparent ? undefined : color
    })
  }
}

let encode

test.beforeEach(() => {
  encode = () => png
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas')
      return {
        getContext(type, options) {
          assert.equal(type, '2d')
          return this.context ??= new Raster(this, options)
        },
        toDataURL(type) { return encode(this.context, type) },
      }
    },
  }
})

test.afterEach(() => { delete globalThis.document })

function solid(color, dimensions = size) {
  const ctx = photoCanvas(dimensions)
  ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`
  ctx.fillRect(0, 0, dimensions.width, dimensions.height)
  return ctx.canvas
}

function draw(mask, source, dimensions = mask.size, view) {
  const ctx = photoCanvas(dimensions)
  if (view) ctx.setView(view)
  mask.draw(ctx, source)
  return ctx
}

test('全图尺寸、图层对齐及最后一像素不受源颜色影响', () => {
  const mask = new PhotoMask(size)
  const source = solid(red)
  assert.equal(draw(mask, source).at(0, 0), red)
  mask.stroke(point(0, 0), point(144, 192), 28, false)
  mask.finish(true)
  const redPage = draw(mask, source)
  const bluePage = draw(mask, solid(blue))
  for (let y = 0; y < size.height; y++) {
    const x = Math.floor(y * 3 / 4)
    assert.notEqual(redPage.at(x, y), red)
    assert.equal(redPage.at(x, y), bluePage.at(x, y))
  }
  assert.equal(redPage.at(0, 0), 0x98a4c2)
  assert.equal(redPage.at(0, 192), red)
  assert.equal(bluePage.at(0, 192), blue)
  assert.equal(source.context.at(144, 192), red)
  assert.deepEqual(redPage.drawCalls, ['fill', 'filtered', 'nearest'])
  const padded = draw(mask, source, { width: 151, height: 201 })
  assert.equal(padded.at(145, 192), transparent)
  assert.equal(padded.at(144, 193), transparent)
})

test('大图只等比例缩小遮盖后的完整画面，边角和不透明遮盖保留', () => {
  const mask = new PhotoMask(size)
  mask.stroke(point(0, 0), point(30, 30), 64, false)
  mask.finish(true)
  let attempts = 0
  encode = (ctx) => {
    if (++attempts === 1) return png + 'A'.repeat(6 * 1024 * 1024)
    const { width, height } = ctx.canvas
    assert.ok(width < size.width && height < size.height)
    assert.ok(Math.abs(width / height - size.width / size.height) < .01)
    assert.notEqual(ctx.at(0, 0), red)
    assert.equal(ctx.at(width - 1, height - 1), red)
    assert.equal(ctx.options.alpha, false)
    return png
  }
  assert.equal(mask.renderPng(solid(red)), png)
  assert.equal(attempts, 2)
})

test('橡皮擦只影响对应色块并逐笔撤销', () => {
  const mask = new PhotoMask(size)
  const source = solid(green)
  const center = point(70, 70)
  mask.stroke(point(20, 70), center, 64, false)
  mask.stroke(center, point(120, 70), 64, false)
  mask.finish(true)
  const covered = draw(mask, source)
  mask.stroke(center, center, 10, true)
  mask.finish(true)
  const erased = draw(mask, source)
  assert.equal(erased.at(70, 70), green)
  assert.notEqual(erased.at(70, 75), green)
  assert.equal(erased.at(25, 70), covered.at(25, 70))
  mask.undo()
  assert.deepEqual(draw(mask, source).pixels, covered.pixels)
  mask.undo()
  assert.equal(mask.dirty, false)
  assert.equal(mask.canUndo, false)
})

test('未结束的笔划禁发，双指接管回滚，空擦不占撤销', () => {
  const mask = new PhotoMask(size)
  const source = solid(blue)
  const from = point(48, 48)
  mask.stroke(from, from, 36, true)
  mask.finish(true)
  assert.equal(mask.canUndo, false)
  mask.stroke(from, point(90, 100), 28, false)
  mask.stroke(point(90, 100), point(123, 130), 28, false)
  assert.throws(() => mask.renderPng(source), /Unfinished/)
  mask.finish(false)
  assert.equal(mask.canUndo, false)
  assert.equal(mask.dirty, false)
  assert.equal(draw(mask, source).at(48, 48), blue)
  mask.stroke(from, from, 28, false)
  mask.finish(true)
  const committed = draw(mask, source)
  mask.stroke(from, from, 36, true)
  assert.throws(() => mask.renderPng(source), /Unfinished/)
  mask.finish(false)
  assert.deepEqual(draw(mask, source).pixels, committed.pixels)
})

test('历史只保留 30 笔，擦掉所有遮盖后可撤销', () => {
  const mask = new PhotoMask(size)
  const p = point(48, 48)
  for (let i = 0; i < 32; i++) {
    mask.stroke(p, p, 28, i % 2 === 1)
    mask.finish(true)
  }
  assert.equal(mask.dirty, false)
  mask.undo()
  assert.equal(mask.dirty, true)
  for (let i = 1; i < 30; i++) {
    assert.equal(mask.canUndo, true)
    mask.undo()
  }
  assert.equal(mask.canUndo, false)
})

test('缩放跟随焦点，平移有边界，全图恢复原像素坐标', () => {
  const fit = new PhotoView({ width: 720, height: 960 }, { width: 400, height: 480 })
  assert.deepEqual(fit.origin, point(20, 0))
  const focus = point(160, 200)
  const zoomed = fit.transform(focus, point(12, -8), 2)
  assert.deepEqual(zoomed.toImage(point(172, 192)), point(280, 400))
  const edge = zoomed.transform(focus, point(9999, -9999), 4)
  assert.equal(edge.zoom, 5)
  assert.deepEqual(edge.origin, point(0, -1920))
  const reset = edge.transform(focus, point(0, 0), .1)
  assert.equal(reset.zoom, 1)
  assert.deepEqual(reset.toImage(focus), fit.toImage(focus))
})

test('改画框尺寸保留原图中心，缩放预览与整页输出共用遮盖坐标', () => {
  const frame = { width: 360, height: 480 }
  const fit = new PhotoView({ width: 720, height: 960 }, frame)
  const zoomed = fit.transform(point(180, 240), point(40, -60), 2)
  const smaller = zoomed.inFrame({ width: 360, height: 360 })
  assert.deepEqual(smaller.toImage(point(180, 180)), zoomed.toImage(point(180, 240)))
  assert.deepEqual(smaller.inFrame(frame).origin, zoomed.origin)
  assert.deepEqual(zoomed.inFrame({ width: 0, height: 0 }).origin, point(0, 0))

  const mask = new PhotoMask(size)
  const source = solid(red)
  const view = new PhotoView(size, size).transform(point(50, 80), point(10, 20), 2)
  const mapped = view.toImage(point(60, 100))
  mask.stroke(mapped, mapped, 28, false)
  mask.finish(true)
  const shown = draw(mask, source, size, view)
  const full = draw(mask, source)
  assert.notEqual(full.at(50, 80), red)
  assert.equal(full.at(144, 192), red)
  for (let y = 70; y <= 90; y++) {
    for (let x = 40; x <= 60; x++) assert.equal(shown.at(2 * x - 40, 2 * y - 60), full.at(x, y))
  }
})

test('未编辑的源图也经不透明整页 PNG 合成，空编码和异常均拒绝', () => {
  assert.deepEqual(photoOutputSize({ width: 3024, height: 4032 }), { width: 1350, height: 1800 })
  assert.deepEqual(photoOutputSize({ width: 4032, height: 3024 }), { width: 1800, height: 1350 })
  assert.deepEqual(photoOutputSize(size), size)
  const source = photoCanvas(size)
  source.fillStyle = '#ff0000'
  source.fillRect(144, 192, 1, 1)
  const mask = new PhotoMask(size)
  encode = (ctx, type) => {
    assert.equal(type, 'image/png')
    assert.equal(ctx.options.alpha, false)
    assert.equal(ctx.canvas.width, size.width)
    assert.equal(ctx.canvas.height, size.height)
    assert.equal(ctx.at(0, 0), white)
    assert.equal(ctx.at(144, 192), red)
    assert.deepEqual(ctx.drawCalls, ['fill', 'filtered', 'nearest'])
    return png
  }
  assert.equal(mask.renderPng(source.canvas), png)
  encode = () => 'data:,'
  assert.throws(() => mask.renderPng(source.canvas), /encoding failed/)
  encode = () => { throw new Error('Encoder unavailable') }
  assert.throws(() => mask.renderPng(source.canvas), /Encoder unavailable/)
})

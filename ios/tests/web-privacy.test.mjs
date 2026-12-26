import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// Run with node --test ios/tests/web-privacy.test.mjs. No app runtime is needed.
const source = readFileSync(new URL('../DaysJi/App.swift', import.meta.url), 'utf8').replace(/\r\n?/g, '\n')
const script = source.match(/private static let waitForSafeFrame = """\n([\s\S]*?)\n\s*"""/)[1]
const runScript = new (Object.getPrototypeOf(async function () {}).constructor)(
  'event', 'window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame',
  'setTimeout', 'clearTimeout', script,
)

function webPage(initialElements, hasBridge = true) {
  const elements = new Set(initialElements)
  const events = []
  const window = hasBridge ? { daysjiEvent: (event) => events.push(event) } : {}
  const document = { querySelector: (selector) => selector.split(',').find((item) => elements.has(item)) }
  const frames = new Map()
  let frameId = 0
  let timer
  return {
    elements,
    events,
    run: (event) => runScript(event, window, document,
      (callback) => { frames.set(++frameId, callback); return frameId },
      (id) => frames.delete(id),
      (callback) => { timer = callback },
      () => { timer = undefined },
    ),
    paint() {
      const current = [...frames.values()]
      frames.clear()
      current.forEach((callback) => callback())
    },
    expire() { timer() },
    get pendingFrames() { return frames.size },
  }
}

test('background and foreground each require two consecutive safe frames', async () => {
  const page = webPage(['[data-vault]', '[data-page="ocr"]', '.photo-tab'])
  const background = page.run('background')
  assert.deepEqual(page.events, ['background'])
  page.paint()
  page.elements.delete('[data-vault]')
  page.elements.delete('[data-page="ocr"]')
  page.paint()
  assert.equal(page.pendingFrames, 1)
  page.elements.clear()
  page.paint()
  page.elements.add('[data-private-draft]')
  page.paint()
  page.elements.clear()
  page.paint()
  assert.equal(page.pendingFrames, 1)
  page.paint()
  assert.equal(await background, true)

  const foreground = page.run('foreground')
  assert.deepEqual(page.events, ['background', 'foreground'])
  page.paint()
  assert.equal(page.pendingFrames, 1)
  page.paint()
  assert.equal(await foreground, true)
})

test('missing web bridge or retained paper review fails closed', async () => {
  const missingBridge = webPage([], false)
  assert.equal(await missingBridge.run('background'), false)

  const page = webPage(['[data-page="ocr"]'])
  const pending = page.run('background')
  page.paint()
  page.expire()
  assert.equal(await pending, false)
  assert.equal(page.pendingFrames, 0)
  assert.deepEqual(page.events, ['background'])
})

test('foreground vault lock leaves the photo flow in place', async () => {
  const page = webPage(['[data-vault]', '[data-page="ocr"]', '[data-private-draft]'])
  const locked = page.run('lock')
  page.paint()
  page.elements.delete('[data-vault]')
  page.paint()
  page.paint()
  assert.equal(await locked, true)
  assert.deepEqual(page.events, [])
  assert.ok(page.elements.has('[data-page="ocr"]'))
})

function body(start, next) {
  const offset = source.indexOf(start)
  const end = source.indexOf(next, offset + start.length)
  assert.ok(offset >= 0 && end > offset, `Missing source section: ${start}`)
  return source.slice(offset, end)
}

test('cold start and temporary loss of focus use the same visual and accessibility gate', () => {
  assert.match(source, /sceneWillResignActive[^\n]*book\?\.resignActive\(\)/)
  assert.match(source, /private var sceneActive = false/)
  assert.match(source, /private var pageReady = false/)
  assert.match(body('override func viewDidLoad', 'func webView('), /updatePrivacyCover\(\)[\s\S]*loadFileURL/)
  assert.match(body('private var canRevealPage', 'private func updatePrivacyCover'),
    /pageReady && sceneActive && protectedDataAvailable/)
  assert.match(body('private func updatePrivacyCover', 'func resignActive'),
    /covered = !canRevealPage \|\| safeFrame != nil[\s\S]*if covered \{ browser\.accessibilityElementsHidden = true \}[\s\S]*veil\.isHidden = !covered[\s\S]*if !covered \{ browser\.accessibilityElementsHidden = false \}/)
  const inactive = body('func resignActive', 'func suspend')
  assert.match(inactive, /sceneActive = false[\s\S]*safeFrameCheck = nil[\s\S]*updatePrivacyCover\(\)/)
  // Recents can return directly without sceneDidEnterBackground. Keep an in-flight
  // authentication prompt alive, but revoke an already open vault on focus loss.
  assert.match(inactive, /updatePrivacyCover\(\)[\s\S]*if vaultUnlocked && recordExport == nil \{ lockForBackground\(\) \}/)
  assert.doesNotMatch(inactive, /cancelScan|invalidateExportAuthorization/)
  assert.match(body('case "unlock":', 'case "lock":'), /try await store\.unlockBook\(\)[\s\S]*vaultUnlocked = true/)
  assert.match(body('private func invalidateExportAuthorization', 'private func exportRecords'), /vaultUnlocked = false/)
})

test('device lock and true background revoke authorization and require a current safe frame', () => {
  assert.match(source, /sceneDidEnterBackground[^\n]*book\?\.suspend\(\)/)
  assert.match(body('func suspend', 'private func lockForBackground'), /protectedDataAvailable = false\n\s*lockForBackground\(\)/)
  const background = body('private func lockForBackground', 'func resume')
  assert.match(background, /safeFrame = \.background[\s\S]*safeFrameCheck = nil[\s\S]*updatePrivacyCover\(\)/)
  assert.match(background, /cancelScan\(\)[\s\S]*invalidateExportAuthorization\(\)[\s\S]*await store\.lock\(\)/)
  const resume = body('private func revealWhenSafe', 'private func waitForSafePaint')
  assert.match(resume, /await pendingLock\?\.value[\s\S]*await self\.waitForSafePaint\(safeFrame\.rawValue\)/)
  assert.match(resume, /waitForSafePaint\("foreground"\)\n\s*guard self\.safeFrameCheck == check, self\.canRevealPage/)
  assert.match(resume, /guard safe else \{[\s\S]*return\n\s*\}[\s\S]*self\.safeFrame = nil[\s\S]*self\.updatePrivacyCover\(\)/)
  assert.match(body('case "unlock":', 'case "lock":'),
    /try await store\.unlockBook\(\)\n\s*guard attempt == vaultGeneration, !backgrounded[\s\S]*reply\(id, value:/)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatLineRefs,
  getRiskFlagLabel,
  isDateValid,
  parseOcrLines,
  parseTags,
  splitTextInTwo,
} from '../src/ocrParse.ts'
import {
  applyHomography,
  buildEntryFingerprint,
  computeHomography,
  defaultQuad,
  estimateQuadOutputSize,
  getUnionBox,
  isMeaningfulBox,
  isSimilarEntryText,
  isUnsupportedScanImageError,
  isValidConvexQuad,
  normalizeBoxes,
  normalizeRect,
  parseImportDraft,
  serializeImportDraft,
} from '../src/ocrGeometry.ts'

test('F03/B02: 页眉年份借用、跨行、涂改与缺年待定隔离', () => {
  const page1 = parseOcrLines([
    '2019 年',
    '3.16 看房；河畔路两室采光不错',
    '4.20 签约，准备下月搬家',
    '物业留了钥匙，待月底复核',
    '？/？ 体检复查~~看不清~~',
  ])
  assert.equal(page1.headerYear, 2019)
  assert.equal(page1.items.length, 3)

  assert.equal(page1.items[0].date, '2019-03-16')
  assert.equal(page1.items[0].precision, 'day')
  assert.ok(page1.items[0].riskFlags.includes('borrowed-year'))
  assert.ok(page1.items[0].riskFlags.includes('multi-clause'))

  assert.equal(page1.items[1].date, '2019-04-20')
  assert.deepEqual(page1.items[1].lineRefs, [3, 4])
  assert.ok(page1.items[1].riskFlags.includes('multiline'))
  assert.ok(page1.items[1].text.includes('物业留了钥匙'))

  assert.equal(page1.items[2].date, '待定')
  assert.equal(page1.items[2].precision, 'pending')
  assert.ok(page1.items[2].riskFlags.includes('correction'))

  // 再导入无年份页：绝不继承上一页年份，也绝不使用今天/拍摄日补齐
  const page2 = parseOcrLines(['3.16 净水器换滤芯', '2.30 无效日期'])
  assert.equal(page2.headerYear, null)
  assert.equal(page2.items[0].date, '待定')
  assert.equal(page2.items[0].precision, 'pending')
  assert.ok(page2.items[0].riskFlags.includes('missing-date'))
  assert.equal(page2.items[1].date, '待定')
  assert.ok(page2.items[1].riskFlags.includes('missing-date'))

  // 疑似非法日期标记
  const suspect = parseOcrLines(['13/12 疑似错写日期', '2019/02/30 闰日错误'])
  assert.equal(suspect.items[0].date, '待定')
  assert.ok(suspect.items[0].riskFlags.includes('suspect-date'))
  assert.equal(suspect.items[1].date, '待定')
  assert.ok(suspect.items[1].riskFlags.includes('suspect-date'))
  assert.equal(getRiskFlagLabel('borrowed-year'), '借用页眉年份')
  assert.equal(getRiskFlagLabel('correction'), '疑似涂改')
})

test('F03: 日期校验、拆合与行号文案', () => {
  assert.equal(isDateValid('2024-02-29', 'day'), true)
  assert.equal(isDateValid('2025-02-29', 'day'), false)
  assert.equal(isDateValid('2019-04', 'month'), true)
  assert.equal(isDateValid('2019-13', 'month'), false)
  assert.equal(isDateValid('待定', 'pending'), true)
  assert.equal(isDateValid('2019-04-01', 'pending'), false)

  assert.deepEqual(splitTextInTwo('看房；采光不错'), ['看房', '采光不错'])
  assert.equal(splitTextInTwo('短'), null)
  assert.deepEqual(parseTags('住房、健康，住房 家庭'), ['住房', '健康', '家庭'])
  assert.equal(formatLineRefs([]), '手动录入')
  assert.equal(formatLineRefs([2]), '第 2 行')
  assert.equal(formatLineRefs([2, 3, 4]), '第 2–4 行')
  assert.equal(formatLineRefs([1, 3]), '第 1、3 行')
})

test('F03: normalizeBoxes 兼容归一化坐标、像素坐标与缺失回退', () => {
  assert.deepEqual(normalizeBoxes(undefined, 1000, 500), [])
  assert.deepEqual(normalizeBoxes([], 1000, 500), [])

  // iOS Vision 风格归一化 [0, 1]
  const norm = normalizeBoxes([{ x: 0.1, y: 0.2, width: 0.6, height: 0.08 }], 800, 600)
  assert.equal(norm.length, 1)
  assert.ok(Math.abs(norm[0].x - 0.1) < 1e-6)
  assert.ok(Math.abs(norm[0].width - 0.6) < 1e-6)

  // Android ML Kit 风格像素坐标
  const px = normalizeBoxes(
    [{ x: 100, y: 50, width: 500, height: 40 }, null, { x: 0, y: 0, width: 0, height: 20 }],
    1000,
    500,
  )
  assert.ok(Math.abs(px[0].x - 0.1) < 1e-6)
  assert.ok(Math.abs(px[0].y - 0.1) < 1e-6)
  assert.ok(Math.abs(px[0].width - 0.5) < 1e-6)
  assert.ok(Math.abs(px[0].height - 0.08) < 1e-6)
  assert.equal(px[1], null)
  assert.equal(px[2], null)

  // 像素坐标但缺少图片宽高时安全返回 null
  assert.deepEqual(normalizeBoxes([{ x: 100, y: 50, width: 500, height: 40 }], 0, 0), [null])

  const rect = normalizeRect({ x: 0.7, y: 0.5 }, { x: 0.2, y: 0.1 })
  assert.ok(Math.abs(rect.x - 0.2) < 1e-6)
  assert.ok(Math.abs(rect.y - 0.1) < 1e-6)
  assert.ok(Math.abs(rect.width - 0.5) < 1e-6)
  assert.ok(Math.abs(rect.height - 0.4) < 1e-6)
  assert.equal(isMeaningfulBox(rect), true)
  assert.equal(isMeaningfulBox({ x: 0.1, y: 0.1, width: 0.01, height: 0.01 }), false)

  const union = getUnionBox([
    { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
    { x: 0.2, y: 0.5, width: 0.5, height: 0.1 },
  ])
  assert.ok(Math.abs(union.x - 0.1) < 1e-6)
  assert.ok(Math.abs(union.y - 0.2) < 1e-6)
  assert.ok(Math.abs(union.width - 0.6) < 1e-6)
  assert.ok(Math.abs(union.height - 0.4) < 1e-6)
})

test('F03: 四角凸校验与透视单应变换精度', () => {
  const quad = defaultQuad()
  assert.equal(isValidConvexQuad(quad), true)

  // 自交四边形必须拒绝
  const bowtie = [
    { x: 0.1, y: 0.1 },
    { x: 0.9, y: 0.9 },
    { x: 0.9, y: 0.1 },
    { x: 0.1, y: 0.9 },
  ]
  assert.equal(isValidConvexQuad(bowtie), false)

  const size = estimateQuadOutputSize(quad, 1000, 800, 1600)
  assert.ok(size.width > 800 && size.width <= 1600)
  assert.ok(size.height > 600 && size.height <= 1600)

  const dst = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 80 },
    { x: 0, y: 80 },
  ]
  const src = [
    { x: 12, y: 18 },
    { x: 210, y: 8 },
    { x: 220, y: 170 },
    { x: 4, y: 162 },
  ]
  const H = computeHomography(dst, src)
  assert.ok(H)
  for (let i = 0; i < 4; i++) {
    const mapped = applyHomography(H, dst[i].x, dst[i].y)
    assert.ok(Math.abs(mapped.x - src[i].x) < 1e-5)
    assert.ok(Math.abs(mapped.y - src[i].y) < 1e-5)
  }
})

test('F03: 受保护草稿序列化、续校防重与损坏防护', () => {
  const raw = serializeImportDraft({
    image: 'data:image/jpeg;base64,AAA',
    originalImage: 'data:image/jpeg;base64,AAA',
    sourceLines: ['2019 年', '3.16 看房'],
    rawBoxes: [null, { x: 0.1, y: 0.2, width: 0.5, height: 0.08 }],
    headerYear: 2019,
    items: [
      {
        id: 'item-1',
        lineRefs: [2],
        text: '看房',
        date: '2019-03-16',
        precision: 'day',
        dateConfirmed: true,
        visibility: 'ordinary',
        object: '河畔路',
        action: '看房',
        tagsText: '住房',
        status: 'pending',
      },
      {
        id: 'item-2',
        lineRefs: [],
        manualBox: { x: 0.2, y: 0.6, width: 0.4, height: 0.1 },
        text: '钥匙放抽屉',
        date: '待定',
        precision: 'pending',
        dateConfirmed: false,
        visibility: null,
        object: '',
        action: '',
        tagsText: '',
        status: 'pending',
      },
    ],
    savedEntryIds: ['item-1'],
    savedFingerprints: [buildEntryFingerprint('2019-03-16', '看房', 'ordinary')],
  })

  // 未修改时不应重复存储两份 base64
  const obj = JSON.parse(raw)
  assert.equal(obj.originalImage, null)

  // 恢复时 item-1 必须被强制标记 saved（即使草稿里写的是 pending），绝不重复入库
  const parsed = parseImportDraft(raw, new Set(['existing-id']))
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.draft.items[0].status, 'saved')
    assert.equal(parsed.draft.items[1].status, 'pending')
    assert.deepEqual(parsed.draft.items[1].manualBox, { x: 0.2, y: 0.6, width: 0.4, height: 0.1 })
    assert.equal(parsed.draft.originalImage, 'data:image/jpeg;base64,AAA')
  }

  // 空值与损坏数据安全拒绝
  assert.deepEqual(parseImportDraft(null), { ok: false, reason: 'empty' })
  assert.deepEqual(parseImportDraft('   '), { ok: false, reason: 'empty' })
  assert.deepEqual(parseImportDraft('{not-json'), { ok: false, reason: 'corrupt' })
  assert.deepEqual(parseImportDraft('{"version":99,"items":[],"sourceLines":[]}'), {
    ok: false,
    reason: 'corrupt',
  })

  // 相似文本与旧版 scanImage 错误识别
  assert.equal(isSimilarEntryText('河畔路看房，采光不错', '河畔路看房采光不错'), true)
  assert.equal(isSimilarEntryText('完全无关的一件事', '河畔路看房'), false)
  assert.equal(isUnsupportedScanImageError(new Error('unsupported op: scanImage')), true)
  assert.equal(isUnsupportedScanImageError(new Error('当前版本不支持')), true)
  assert.equal(isUnsupportedScanImageError(new Error('网络超时')), false)
})

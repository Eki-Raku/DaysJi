import assert from 'node:assert/strict'
import test from 'node:test'
import { parseOcrLines } from '../src/ocrParse.ts'

test('同一纸页按日期分条，并标明借用的年份与原始行号', () => {
  const { headerYear, items } = parseOcrLines(['2019年', '3月16日 和小林去看房', '4月20日 在河畔路签了合同'])
  assert.equal(headerYear, 2019)
  assert.deepEqual(items.map(({ date, text, lineRefs }) => [date, text, lineRefs]), [
    ['2019-03-16', '和小林去看房', [2]],
    ['2019-04-20', '在河畔路签了合同', [3]],
  ])
  for (const item of items) assert.match(item.borrowedYearFrom, /2019/)
})

test('缺少年份、无日期或日期非法时保留待定，不代入拍摄日', () => {
  for (const line of ['2月29日 出发', '2025年2月29日 出发', '出发']) {
    const { items } = parseOcrLines([line])
    assert.equal(items[0].precision, 'pending')
    assert.equal(items[0].date, '待定')
    assert.equal(items[0].text, '出发')
  }
})

test('全角闰日标题可带多行正文，年月记录不擅自补日', () => {
  const { items } = parseOcrLines(['２０２４年２月２９日', '抵达', '看房', '2025年4月 试车'])
  assert.deepEqual(items.map(({ date, precision, text, lineRefs }) => [date, precision, text, lineRefs]), [
    ['2024-02-29', 'day', '抵达\n看房', [1, 2, 3]],
    ['2025-04', 'month', '试车', [4]],
  ])
})

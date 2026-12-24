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

test('整页清单按编号和项目符号分条，仅沿用独立日期标题，保留续行和数字', () => {
  const { items } = parseOcrLines([
    'Date: 2024年2月29日', '1. 维修水表', '用了 2.5 小时', '2、取回钥匙',
    '• 和家人确认搬家日期', '3.16 正式搬家', '（1）整理书架', '2. 分类旧书',
  ])
  assert.deepEqual(items.map(i => [i.date, i.text, i.lineRefs]), [
    ['2024-02-29', '维修水表\n用了 2.5 小时', [1, 2, 3]],
    ['2024-02-29', '取回钥匙', [4]],
    ['2024-02-29', '和家人确认搬家日期', [5]],
    ['2024-03-16', '正式搬家', [6]],
    ['待定', '整理书架', [7]],
    ['待定', '分类旧书', [8]],
  ])
})

test('空白日期栏不单独形成记录，不把纸面小数当成编号', () => {
  const { items } = parseOcrLines(['Date:', '1. 买铅笔', '3.50元', '2. 记账'])
  assert.deepEqual(items.map(i => [i.date, i.text]), [['待定', '买铅笔\n3.50元'], ['待定', '记账']])
})

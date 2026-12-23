import assert from 'node:assert/strict'
import test from 'node:test'
import {
  autoKind,
  buildDraftPayload,
  canSaveComposer,
  createComposerSnapshot,
  getLeaveAction,
  hasMeaningfulText,
  isEmptyLegacyDraft,
  isSnapshotDirty,
  isValidEntryDate,
  kind,
  motifLabels,
  motifs,
  parseTags,
  resolveDetailMotif,
  splitObjectItems,
} from '../src/composerLogic.ts'

test('U03: motifs 保持图集顺序且手选图标优先于自动匹配', () => {
  assert.deepEqual(motifs, ['journal', 'alarm', 'camera', 'shoe', 'cup', 'books', 'house', 'boat', 'plant'])
  for (const m of motifs) assert.ok(motifLabels[m])

  assert.equal(autoKind({ text: '今天去跑步', tags: [] }), 'shoe')
  assert.equal(autoKind({ text: '今天读书', tags: [] }), 'books')
  assert.equal(autoKind({ text: '普通日记', tags: [] }), 'journal')

  // 手选纸船后即使正文改成读书仍保持纸船
  assert.equal(kind({ text: '今天去跑步', tags: [], icon: 'boat' }), 'boat')
  assert.equal(kind({ text: '今天读书', tags: [], icon: 'boat' }), 'boat')
  assert.equal(resolveDetailMotif({ text: '往年今日', tags: [], icon: 'plant' }, true), 'plant')
  assert.equal(resolveDetailMotif({ text: '往年今日', tags: [] }, true), 'camera')

  // 切回自动 (icon: undefined) 后重新按内容匹配
  assert.equal(kind({ text: '今天读书', tags: [], icon: undefined }), 'books')
})

test('U01/U02: 空白文本判定、日期校验与内部换行保留', () => {
  assert.equal(hasMeaningfulText(''), false)
  assert.equal(hasMeaningfulText('   \t\n　\u200B  '), false)
  assert.equal(hasMeaningfulText('第一行\n第二行'), true)

  assert.equal(isValidEntryDate('2026-12-23'), true)
  assert.equal(isValidEntryDate('2024-02-29'), true)
  assert.equal(isValidEntryDate('2025-02-29'), false)
  assert.equal(isValidEntryDate('2026-12'), true)
  assert.equal(isValidEntryDate('2026'), true)
  assert.equal(isValidEntryDate('待定'), true)
  assert.equal(isValidEntryDate(''), false)

  assert.equal(canSaveComposer('　\n ', '2026-12-23'), false)
  assert.equal(canSaveComposer('看房', ''), false)
  assert.equal(canSaveComposer('第一行\n\n第二行', '2026-12-23'), true)
})

test('U02: 快照对比与退出决策矩阵', () => {
  const base = createComposerSnapshot(
    {
      text: '',
      date: '2026-12-23',
      object: '',
      action: '',
      important: false,
      private: false,
      icon: undefined,
    },
    '',
    '',
    false,
  )
  // 输入空白/全角空格算未改动
  const blankTyped = createComposerSnapshot(
    {
      text: '  　\n',
      date: '2026-12-23',
      object: '',
      action: '',
      important: false,
      private: false,
      icon: undefined,
    },
    '',
    '',
    false,
  )
  assert.equal(isSnapshotDirty(base, blankTyped), false)
  assert.equal(getLeaveAction({ mode: 'new', dirty: false, hasText: false }), 'close')

  // 改了图标/重要后再改回，回到洁净空态
  const iconPicked = createComposerSnapshot(
    { text: '', date: '2026-12-23', object: '', action: '', important: false, private: false, icon: 'boat' },
    '',
    '',
    false,
  )
  assert.equal(isSnapshotDirty(base, iconPicked), true)
  assert.equal(getLeaveAction({ mode: 'new', dirty: true, hasText: false }), 'confirm-discard-attrs')

  // 新建有正文退出 -> 留稿或放弃
  assert.equal(getLeaveAction({ mode: 'new', dirty: true, hasText: true }), 'confirm-draft-or-discard')
  // 恢复草稿后清空正文 -> 删除草稿确认，不写空草稿
  assert.equal(getLeaveAction({ mode: 'draft', dirty: true, hasText: false }), 'confirm-delete-draft')
  // 恢复草稿未改动 -> 直接关闭
  assert.equal(getLeaveAction({ mode: 'draft', dirty: false, hasText: true }), 'close')
  // 编辑已保存记录 -> 只给放弃更改，绝不删除或变草稿
  assert.equal(getLeaveAction({ mode: 'edit', dirty: true, hasText: false }), 'confirm-discard-edit')
  assert.equal(getLeaveAction({ mode: 'edit', dirty: true, hasText: true }), 'confirm-discard-edit')
  assert.equal(getLeaveAction({ mode: 'edit', dirty: false, hasText: true }), 'close')
})

test('U02/F02: 旧版空草稿识别、草稿载荷与顿号多项标签对象', () => {
  assert.equal(
    isEmptyLegacyDraft({
      id: 'd1',
      date: '2026-12-23',
      time: '10:00',
      text: '  　\n',
      tags: [],
      object: '',
      action: '',
    }),
    true,
  )
  assert.equal(
    isEmptyLegacyDraft({
      id: 'd2',
      date: '2026-12-23',
      time: '10:00',
      text: '',
      tags: [],
      object: '',
      action: '',
      icon: 'cup',
    }),
    false,
  )

  assert.deepEqual(parseTags('维护、净水器，厨房 #日常'), ['维护', '净水器', '厨房', '日常'])
  assert.deepEqual(splitObjectItems('净水器、滤芯，厨房、净水器'), ['净水器', '滤芯', '厨房'])

  const payload = buildDraftPayload(
    {
      id: 'd3',
      date: '2026-12-23',
      time: '12:00',
      text: '  第一行\n第二行  ',
      tags: [],
      object: ' 净水器、厨房 ',
      action: ' 换芯 ',
      icon: 'boat',
    },
    '维护、净水器',
    'chain-1',
    true,
  )
  assert.equal(payload.text, '第一行\n第二行')
  assert.deepEqual(payload.tags, ['维护', '净水器'])
  assert.equal(payload.object, '净水器、厨房')
  assert.equal(payload.action, '换芯')
  assert.equal(payload.icon, 'boat')
  assert.equal(payload.draftChain, 'chain-1')
  assert.equal(payload.draftRemind, true)
})

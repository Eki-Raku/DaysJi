import assert from 'node:assert/strict'
import test from 'node:test'
import {
  autoKind,
  buildDraftPayload,
  canSaveComposer,
  composerTargetsPrivate,
  createComposerSnapshot,
  formatEntryDateLabel,
  getDatePrecision,
  getEditDatePlanImpacts,
  getLeaveAction,
  hasMeaningfulText,
  isEmptyLegacyDraft,
  isFutureEntryDate,
  isSnapshotDirty,
  isUnoccurredText,
  isValidEntryDate,
  kind,
  mergeInferredFields,
  motifLabels,
  motifs,
  parseTags,
  prepareComposerSave,
  resolveDetailMotif,
  splitObjectItems,
  switchDatePrecision,
} from '../src/composerLogic.ts'

test('U03: motifs 保持图集顺序且手选图标优先于自动匹配', () => {
  assert.equal(new Set(motifs).size, 18)
  assert.deepEqual(motifs.slice(0, 9), ['journal', 'alarm', 'camera', 'shoe', 'cup', 'books', 'house', 'boat', 'plant'])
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

test('草稿分区与保存目标独立，往返切换保留原分区关联及提醒', () => {
  const ordinary = {
    id: 'draft', date: '2026-12-23', time: '12:00', text: '测试正文',
    tags: [], object: '', action: '', private: false, source: 'ordinary-source',
  }
  const base = createComposerSnapshot(ordinary, '', 'ordinary-chain', true)
  const selected = { ...ordinary, draftPrivate: true }
  assert.equal(isSnapshotDirty(base, createComposerSnapshot(selected, '', 'ordinary-chain', true)), true)

  const draft = JSON.parse(JSON.stringify(buildDraftPayload(selected, '', 'ordinary-chain', true)))
  assert.equal(draft.private, false)
  assert.equal(composerTargetsPrivate(draft), true)
  assert.equal(draft.source, 'ordinary-source')
  assert.equal(draft.draftChain, 'ordinary-chain')
  assert.equal(draft.draftRemind, true)

  const saved = prepareComposerSave(draft, draft.draftChain, draft.draftRemind)
  assert.deepEqual(saved, { entry: { ...ordinary, private: true, source: undefined }, chain: '', remind: false })

  const switchedBack = { ...draft, draftPrivate: undefined }
  assert.equal(isSnapshotDirty(base, createComposerSnapshot(switchedBack, '', draft.draftChain, draft.draftRemind)), false)
  const restored = prepareComposerSave(switchedBack, draft.draftChain, draft.draftRemind)
  assert.deepEqual(restored, { entry: ordinary, chain: 'ordinary-chain', remind: true })
})

test('既有私密草稿沿用私密分区，选择普通目标也保留加密草稿归属', () => {
  const original = {
    id: 'private-draft', date: '2026-12-23', time: '12:00', text: '测试正文',
    tags: [], object: '', action: '', private: true, source: 'private-source',
  }
  assert.equal(composerTargetsPrivate(original), true)
  const draft = JSON.parse(JSON.stringify(buildDraftPayload({ ...original, draftPrivate: false }, '', 'private-chain', true)))
  assert.equal(draft.private, true)
  assert.equal(composerTargetsPrivate(draft), false)
  assert.deepEqual(prepareComposerSave(draft, draft.draftChain, draft.draftRemind), {
    entry: { ...original, private: false, source: undefined }, chain: '', remind: false,
  })
})

test('P1/F02: 日期精度切换、待定不被当未来、未发生事实识别', () => {
  assert.equal(getDatePrecision('2026-12-23'), 'day')
  assert.equal(getDatePrecision('2026-12'), 'month')
  assert.equal(getDatePrecision('待定'), 'pending')

  // 具体日 <-> 仅年月 <-> 年份待定，不伪造月初或当天
  assert.equal(switchDatePrecision('2026-04-20', 'month'), '2026-04')
  assert.equal(switchDatePrecision('2026-04-20', 'pending'), '待定')
  assert.equal(switchDatePrecision('待定', 'month'), '')
  assert.equal(switchDatePrecision('待定', 'day'), '')
  assert.equal(switchDatePrecision('2026-04', 'day'), '')
  assert.equal(switchDatePrecision('2026-04-20', 'day'), '2026-04-20')

  assert.equal(formatEntryDateLabel('2026-12-23', '2026-12-23'), '今天 · 2026-12-23')
  assert.equal(formatEntryDateLabel('2026-04', '2026-12-23'), '2026-04 · 日期未定')
  assert.equal(formatEntryDateLabel('待定', '2026-12-23'), '年份待定')

  // 回归修复：「待定」在字典序中大于数字日期，绝不能被判定为未来
  assert.equal(isFutureEntryDate('待定', '2026-12-23'), false)
  assert.equal(isFutureEntryDate('2026-12-23', '2026-12-23'), false)
  assert.equal(isFutureEntryDate('2026-12-24', '2026-12-23'), true)
  assert.equal(isFutureEntryDate('2026-12', '2026-12-23'), false)
  assert.equal(isFutureEntryDate('2027-01', '2026-12-23'), true)
  assert.equal(isFutureEntryDate('2026', '2026-12-23'), false)
  assert.equal(isFutureEntryDate('2027', '2026-12-23'), true)

  // 未发生事实识别：拒绝未来意向/否定/失败，但不误伤真实发生记录
  assert.equal(isUnoccurredText('本来打算周五签约，后来没签'), true)
  assert.equal(isUnoccurredText('下个月可能搬家'), true)
  assert.equal(isUnoccurredText('还没换芯'), true)
  assert.equal(isUnoccurredText('净水器换芯失败了'), true)
  assert.equal(isUnoccurredText('90 天后换芯'), true)

  assert.equal(isUnoccurredText('河畔路厨房净水器第一次换芯，90 天后再换'), false)
  assert.equal(isUnoccurredText('厨房净水器又换了一次滤芯。水槽下没弄湿。'), false)
  assert.equal(isUnoccurredText('收到滤芯'), false)
  assert.equal(isUnoccurredText('帮爸妈家的净水器换芯'), false)

  // 精度切换判脏与复原
  const daySnap = createComposerSnapshot(
    { text: '看房', date: '2026-12-23', object: '', action: '', important: false, private: false },
    '',
    '',
    false,
    'day',
  )
  const monthSnap = createComposerSnapshot(
    { text: '看房', date: '2026-12', object: '', action: '', important: false, private: false },
    '',
    '',
    false,
    'month',
  )
  const pendingSnap = createComposerSnapshot(
    { text: '看房', date: '待定', object: '', action: '', important: false, private: false },
    '',
    '',
    false,
    'pending',
  )
  const restoredSnap = createComposerSnapshot(
    { text: '看房', date: '2026-12-23', object: '', action: '', important: false, private: false },
    '',
    '',
    false,
    'day',
  )
  assert.equal(isSnapshotDirty(daySnap, monthSnap), true)
  assert.equal(isSnapshotDirty(daySnap, pendingSnap), true)
  assert.equal(isSnapshotDirty(daySnap, restoredSnap), false)
})

test('P1/F04: mergeInferredFields 采用 inferFields 的 action 且手改优先、排除未发生', () => {
  const inferred = { object: '河畔路厨房净水器', tags: ['维护', '净水器'], action: '换芯' }

  // 全空新建：自动补全 object / tags / action
  assert.deepEqual(
    mergeInferredFields({
      object: '',
      action: '',
      tags: [],
      touched: { tags: false, object: false, action: false },
      inferred,
      isEditing: false,
      enabled: true,
      isUnoccurred: false,
    }),
    { object: '河畔路厨房净水器', action: '换芯', tags: ['维护', '净水器'] },
  )

  // 手改 action 优先，未碰的 object / tags 仍可补全
  assert.deepEqual(
    mergeInferredFields({
      object: '',
      action: '维修',
      tags: [],
      touched: { tags: false, object: false, action: true },
      inferred,
      isEditing: false,
      enabled: true,
      isUnoccurred: false,
    }),
    { object: '河畔路厨房净水器', action: '维修', tags: ['维护', '净水器'] },
  )

  // 手动清空 action（touched=true 且为空）也不再强行回填
  assert.equal(
    mergeInferredFields({
      object: '',
      action: '',
      tags: [],
      touched: { tags: false, object: false, action: true },
      inferred,
      isEditing: false,
      enabled: true,
      isUnoccurred: false,
    }).action,
    '',
  )

  // 未发生事实不自动填 object / action
  assert.deepEqual(
    mergeInferredFields({
      object: '',
      action: '',
      tags: [],
      touched: { tags: false, object: false, action: false },
      inferred,
      isEditing: false,
      enabled: true,
      isUnoccurred: true,
    }),
    { object: '', action: '', tags: ['维护', '净水器'] },
  )

  // 编辑模式绝不覆盖用户原有字段
  assert.deepEqual(
    mergeInferredFields({
      object: '',
      action: '',
      tags: [],
      touched: { tags: false, object: false, action: false },
      inferred,
      isEditing: true,
      enabled: true,
      isUnoccurred: false,
    }),
    { object: '', action: '', tags: [] },
  )
})

test('P1/F02/F06: 修改完成日保存前预览受影响期次、间隔与下次日期', () => {
  const e1 = {
    id: 'c1',
    date: '2026-01-01',
    time: '09:00',
    text: '河畔路厨房净水器第一次换芯',
    tags: ['维护'],
    object: '河畔路厨房净水器',
    action: '换芯',
  }
  const e2 = {
    id: 'c2',
    date: '2026-04-05',
    time: '10:00',
    text: '河畔路厨房净水器第二次换芯',
    tags: ['维护'],
    object: '河畔路厨房净水器',
    action: '换芯',
  }
  const rollingPlan = {
    id: 'p1',
    title: '更换净水器滤芯',
    due: '2026-07-04',
    mode: '滚动',
    n: 90,
    unit: '天',
    anchor: '2026-04-05',
    object: '河畔路厨房净水器',
    action: '换芯',
    source: 'c1',
    completed: ['c1', 'c2'],
  }

  // 把最近一次完成日 04-05 改为 04-07：间隔 94 -> 96 天，下次 07-04 -> 07-06
  const moved = getEditDatePlanImpacts({
    editing: e2,
    nextDate: '2026-04-07',
    nextText: e2.text,
    nextPending: false,
    plans: [rollingPlan],
    entries: [e1, e2],
  })
  assert.equal(moved.length, 1)
  assert.equal(moved[0].previousIntervalDays, 94)
  assert.equal(moved[0].nextIntervalDays, 96)
  assert.equal(moved[0].previousDue, '2026-07-04')
  assert.equal(moved[0].nextDue, '2026-07-06')
  assert.equal(moved[0].blockedReason, undefined)

  // 把滚动完成记录改成仅年月或待定：必须在确认前阻止
  const toMonth = getEditDatePlanImpacts({
    editing: e2,
    nextDate: '2026-04',
    nextText: e2.text,
    nextPending: false,
    plans: [rollingPlan],
    entries: [e1, e2],
  })
  assert.ok(toMonth[0].blockedReason)

  const toPending = getEditDatePlanImpacts({
    editing: e2,
    nextDate: '待定',
    nextText: e2.text,
    nextPending: false,
    plans: [rollingPlan],
    entries: [e1, e2],
  })
  assert.ok(toPending[0].blockedReason)

  // 修改早期完成记录：间隔变化，但最新到期日不变
  const earlyEdited = getEditDatePlanImpacts({
    editing: e1,
    nextDate: '2026-01-05',
    nextText: e1.text,
    nextPending: false,
    plans: [rollingPlan],
    entries: [e1, e2],
  })
  assert.equal(earlyEdited[0].previousIntervalDays, 94)
  assert.equal(earlyEdited[0].nextIntervalDays, 90)
  assert.equal(earlyEdited[0].nextDue, '2026-07-04')
  assert.equal(earlyEdited[0].affectsLatestDue, false)
})

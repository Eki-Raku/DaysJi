import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Lock,
  Merge,
  RotateCcw,
  Save,
  Scissors,
  SkipForward,
  Undo2,
} from 'lucide-react'
import type { Entry } from './types'
import './ocr.css'

type DatePrecision = 'day' | 'month' | 'pending'
type ItemStatus = 'pending' | 'saved' | 'skipped'

type DraftItem = {
  id: string
  lineRef: number
  text: string
  date: string // YYYY-MM-DD | YYYY-MM | 待定
  precision: DatePrecision
  riskReason?: string
  dateConfirmed: boolean
  isPrivate: boolean
  object: string
  action: string
  tagsText: string
  status: ItemStatus
  allowDuplicate?: boolean
}

const SAMPLE_LINES = [
  { lineNo: 1, text: '3/16 净水器换滤芯；厨房角阀有点渗水' },
  { lineNo: 2, text: '4月 体检复查甲状腺，指标正常' },
  { lineNo: 3, text: '？/？ 和老林喝咖啡，聊起明年搬家的打算' },
]

function newId(): string {
  return crypto.randomUUID()
}

function createInitialDraft(): DraftItem[] {
  return [
    {
      id: newId(),
      lineRef: 1,
      text: '净水器换滤芯；厨房角阀有点渗水',
      date: '2025-03-16',
      precision: 'day',
      riskReason: '年份借用页眉「2025」，且含两件事建议核对或拆分',
      dateConfirmed: false,
      isPrivate: false,
      object: '厨房净水器',
      action: '更换',
      tagsText: '居家',
      status: 'pending',
    },
    {
      id: newId(),
      lineRef: 2,
      text: '体检复查甲状腺，指标正常',
      date: '2025-04',
      precision: 'month',
      riskReason: '仅识别到年月（日期未定），建议核对隐私范围',
      dateConfirmed: false,
      isPrivate: true,
      object: '我',
      action: '体检',
      tagsText: '健康',
      status: 'pending',
    },
    {
      id: newId(),
      lineRef: 3,
      text: '和老林喝咖啡，聊起明年搬家的打算',
      date: '待定',
      precision: 'pending',
      riskReason: '缺少年份与日期，已设为「待定」，勿用拍摄日补齐',
      dateConfirmed: false,
      isPrivate: false,
      object: '老林',
      action: '会面',
      tagsText: '朋友',
      status: 'pending',
    },
  ]
}

// 仅保存在内存中的草稿，模拟受保护的导入草稿，不写入磁盘或同步
let memoryDraft: DraftItem[] | null = null

function cloneDraft(items: DraftItem[]): DraftItem[] {
  return items.map((item) => ({ ...item }))
}

function isDateValid(date: string, precision: DatePrecision): boolean {
  if (precision === 'pending') return date === '待定'
  if (precision === 'month') return /^\d{4}-\d{2}$/.test(date)
  return /^\d{4}-\d{2}-\d{2}$/.test(date)
}

function formatDateLabel(date: string, precision: DatePrecision): string {
  if (precision === 'pending' || date === '待定') return '待定（年份待定）'
  if (precision === 'month') return `${date || '未选年月'}（日期未定）`
  return date || '未选日期'
}

function splitTextInTwo(raw: string): [string, string] | null {
  const text = raw.trim()
  if (text.length < 4) return null
  for (const sep of ['；', ';', '\n', '。', '，', ',']) {
    const idx = text.indexOf(sep)
    if (idx > 0 && idx < text.length - 1) {
      const a = text.slice(0, idx).trim()
      const b = text.slice(idx + 1).trim()
      if (a && b) return [a, b]
    }
  }
  const mid = Math.floor(text.length / 2)
  return [text.slice(0, mid).trim(), text.slice(mid).trim()]
}

function parseTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  )
}

export default function Ocr({
  onSave,
  onClose,
  entries,
}: {
  onSave: (e: Entry) => void
  onClose: () => void
  entries: Entry[]
}) {
  const [hasResumePrompt, setHasResumePrompt] = useState<boolean>(
    () => !!memoryDraft && memoryDraft.some((i) => i.status === 'pending'),
  )
  const [items, setItems] = useState<DraftItem[]>(() =>
    memoryDraft && memoryDraft.some((i) => i.status === 'pending')
      ? cloneDraft(memoryDraft)
      : createInitialDraft(),
  )
  const [activeId, setActiveId] = useState<string>(
    () => items.find((i) => i.status === 'pending')?.id ?? '',
  )
  const [expandedMeta, setExpandedMeta] = useState<Record<string, boolean>>({})
  const [showPaper, setShowPaper] = useState(true)
  const [feedback, setFeedback] = useState('')
  const savedIdsRef = useRef<Set<string>>(new Set())

  const pendingItems = useMemo(() => items.filter((i) => i.status === 'pending'), [items])
  const savedCount = useMemo(() => items.filter((i) => i.status === 'saved').length, [items])
  const skippedCount = useMemo(() => items.filter((i) => i.status === 'skipped').length, [items])

  useEffect(() => {
    if (pendingItems.length > 0) {
      memoryDraft = cloneDraft(items)
    } else {
      memoryDraft = null
    }
  }, [items, pendingItems.length])

  const activeItem = items.find((i) => i.id === activeId)

  const findDuplicate = (item: DraftItem): Entry | undefined => {
    if (item.precision === 'pending' || item.date === '待定' || !item.date) return undefined
    return entries.find((entry) => Boolean(entry.private) === item.isPrivate && entry.date === item.date)
  }

  const updateItem = (id: string, patch: Partial<DraftItem>) => {
    setFeedback('')
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)))
  }

  const handlePrecisionChange = (item: DraftItem, precision: DatePrecision) => {
    let nextDate = item.date
    if (precision === 'pending') {
      nextDate = '待定'
    } else if (precision === 'month') {
      nextDate = /^\d{4}-\d{2}/.test(item.date) ? item.date.slice(0, 7) : ''
    } else {
      nextDate = /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : ''
    }
    updateItem(item.id, {
      precision,
      date: nextDate,
      dateConfirmed: precision === 'pending',
      allowDuplicate: false,
      riskReason: precision === 'pending' ? '缺少年份，将保留为「待定」' : undefined,
    })
  }

  const handleSplit = (item: DraftItem) => {
    const parts = splitTextInTwo(item.text)
    if (!parts) {
      setFeedback('文字太短，暂无法拆分')
      return
    }
    const [first, second] = parts
    const secondItem: DraftItem = {
      id: newId(),
      lineRef: item.lineRef,
      text: second,
      date: item.date,
      precision: item.precision,
      riskReason: '拆分后请重新核对日期与归属',
      dateConfirmed: false,
      isPrivate: item.isPrivate,
      object: item.object,
      action: item.action,
      tagsText: item.tagsText,
      status: 'pending',
      allowDuplicate: false,
    }
    setItems((prev) => {
      const idx = prev.findIndex((x) => x.id === item.id)
      if (idx === -1) return prev
      const next = [...prev]
      next[idx] = {
        ...item,
        text: first,
        riskReason: '拆分后请重新核对日期与归属',
        dateConfirmed: false,
        allowDuplicate: false,
      }
      next.splice(idx + 1, 0, secondItem)
      return next
    })
    setActiveId(item.id)
    setFeedback('已拆分为 2 条，请重新核对')
  }

  const handleMergeNext = (item: DraftItem) => {
    const idx = items.findIndex((x) => x.id === item.id)
    const nextIdx = items.findIndex((x, i) => i > idx && x.status === 'pending')
    if (idx === -1 || nextIdx === -1) return
    const nextItem = items[nextIdx]
    const mergedTags = Array.from(
      new Set([...parseTags(item.tagsText), ...parseTags(nextItem.tagsText)]),
    ).join('、')
    const sameDate = item.date === nextItem.date && item.precision === nextItem.precision
    const merged: DraftItem = {
      ...item,
      text: [item.text.trim(), nextItem.text.trim()].filter(Boolean).join('；'),
      tagsText: mergedTags,
      riskReason: sameDate ? '已合并相邻条目，请核对归属' : '已合并不同日期条目，请核对日期与归属',
      dateConfirmed: false,
      allowDuplicate: false,
    }
    setItems((prev) => prev.filter((x) => x.id !== nextItem.id).map((x) => (x.id === item.id ? merged : x)))
    setActiveId(item.id)
    setFeedback('已合并下一条，请重新核对')
  }

  const handleSaveItem = (item: DraftItem) => {
    if (savedIdsRef.current.has(item.id) || item.status === 'saved') return
    const cleanText = item.text.trim()
    if (!cleanText) {
      setFeedback('请先填写正文')
      return
    }
    if (!isDateValid(item.date, item.precision)) {
      setFeedback('请先补全有效日期，或设为「待定」')
      return
    }
    if (!item.dateConfirmed) {
      setFeedback('请先点击「确认日期」完成风险日期核对')
      return
    }
    const dup = findDuplicate(item)
    if (dup && !item.allowDuplicate) {
      setFeedback('当前范围已有同日记录，请选择「保留同日不同事件」或「跳过重复」')
      return
    }
    savedIdsRef.current.add(item.id)
    const entry: Entry = {
      id: item.id,
      date: item.precision === 'pending' ? '待定' : item.date,
      time: '',
      text: cleanText,
      tags: parseTags(item.tagsText),
      object: item.object.trim(),
      action: item.action.trim(),
      private: item.isPrivate ? true : undefined,
      source: '纸页校对样例',
    }
    onSave(entry)
    setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, status: 'saved' } : x)))
    const nextPending = items.find((x) => x.id !== item.id && x.status === 'pending')
    setActiveId(nextPending?.id ?? '')
    setFeedback(`已保存至${item.isPrivate ? '私密区（模拟）' : '普通区'}`)
  }

  const handleSkipItem = (item: DraftItem) => {
    updateItem(item.id, { status: 'skipped' })
    const nextPending = items.find((x) => x.id !== item.id && x.status === 'pending')
    setActiveId(nextPending?.id ?? '')
    setFeedback('已跳过该条，可随时恢复')
  }

  const handlePauseDraft = () => {
    memoryDraft = pendingItems.length > 0 ? cloneDraft(items) : null
    setFeedback('已留作内存草稿，下次打开可继续')
    onClose()
  }

  const handleDiscardAndReset = () => {
    memoryDraft = null
    savedIdsRef.current.clear()
    const fresh = createInitialDraft()
    setItems(fresh)
    setActiveId(fresh[0].id)
    setExpandedMeta({})
    setHasResumePrompt(false)
    setFeedback('已重置为三行示例')
  }

  const handleDiscardAndClose = () => {
    memoryDraft = null
    onClose()
  }

  if (hasResumePrompt) {
    return (
      <div className="ocr-root">
        <div className="ocr-resume-card">
          <div className="ocr-resume-title">
            <RotateCcw size={16} aria-hidden="true" />
            <span>发现未完成的纸页校对草稿</span>
          </div>
          <p className="ocr-resume-desc">
            剩余 {pendingItems.length} 条待核对（已保存 {savedCount} · 已跳过 {skippedCount}
            ）。草稿仅保存在内存，未确认前不会进入搜索或同步。
          </p>
          <div className="ocr-actions-row">
            <button
              type="button"
              className="ocr-btn ocr-btn--primary"
              onClick={() => {
                setHasResumePrompt(false)
                setActiveId(pendingItems[0]?.id ?? '')
              }}
            >
              继续草稿
            </button>
            <button type="button" className="ocr-btn" onClick={handleDiscardAndReset}>
              重新开始
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="ocr-root">
      <div className="ocr-meta-bar">
        <span className="ocr-sample-tag">仅样例 · 文字校对演示</span>
        <span className="ocr-progress">
          待核对 {pendingItems.length} · 已存 {savedCount} · 跳过 {skippedCount}
        </span>
      </div>

      <section className="ocr-note-card" aria-label="旧笔记样例">
        <div className="ocr-note-head">
          <span className="ocr-note-header-label">旧笔记纸页 · 仅样例（非真实识别）</span>
          <button type="button" className="ocr-btn ocr-btn--link" onClick={() => setShowPaper((v) => !v)}>
            {showPaper ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            <span>{showPaper ? '收起整页' : '查看整页'}</span>
          </button>
        </div>

        {showPaper ? (
          <div className="ocr-note-paper">
            <div className="ocr-note-margin">
              <span>页眉：2025</span>
              <span>仅样例</span>
            </div>
            {SAMPLE_LINES.map((line) => {
              const linked = items.filter((it) => it.lineRef === line.lineNo)
              const allDone = linked.length > 0 && linked.every((it) => it.status !== 'pending')
              const isActive = activeItem?.lineRef === line.lineNo
              return (
                <button
                  key={line.lineNo}
                  type="button"
                  className={`ocr-note-line${isActive ? ' ocr-note-line--active' : ''}${allDone ? ' ocr-note-line--done' : ''}`}
                  aria-pressed={isActive}
                  onClick={() => {
                    const target = linked.find((it) => it.status === 'pending') ?? linked[0]
                    if (target) setActiveId(target.id)
                  }}
                >
                  <span className="ocr-note-num">{line.lineNo}.</span>
                  <span>{line.text}</span>
                </button>
              )
            })}
          </div>
        ) : (
          <p className="ocr-note-hint">
            当前对应第 {activeItem?.lineRef ?? 1} 行：{SAMPLE_LINES[(activeItem?.lineRef ?? 1) - 1]?.text}
          </p>
        )}
      </section>

      {feedback && (
        <p className="ocr-feedback" role="status" aria-live="polite">
          {feedback}
        </p>
      )}

      {pendingItems.length === 0 ? (
        <div className="ocr-done-card">
          <Check size={24} aria-hidden="true" />
          <p className="ocr-done-title">本次校对已完成</p>
          <p className="ocr-done-desc">
            已保存 {savedCount} 条，跳过 {skippedCount} 条。残余内存草稿已清理。
          </p>
          <div className="ocr-actions-row">
            <button type="button" className="ocr-btn ocr-btn--primary" onClick={onClose}>
              返回
            </button>
            <button type="button" className="ocr-btn" onClick={handleDiscardAndReset}>
              再试一遍样例
            </button>
          </div>
        </div>
      ) : (
        <div className="ocr-list">
          {items.map((item, idx) => {
            if (item.status !== 'pending') {
              return (
                <div key={item.id} className="ocr-item ocr-item--compact">
                  <div className="ocr-compact-main">
                    <span className="ocr-compact-status">
                      {item.status === 'saved' ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <SkipForward size={14} aria-hidden="true" />
                      )}
                      {item.status === 'saved' ? `已保存 · ${item.isPrivate ? '私密' : '普通'}` : '已跳过'}
                    </span>
                    <span className="ocr-compact-text">
                      {formatDateLabel(item.date, item.precision)} · {item.text}
                    </span>
                  </div>
                  {item.status === 'skipped' && (
                    <button
                      type="button"
                      className="ocr-btn ocr-btn--subtle"
                      onClick={() => {
                        updateItem(item.id, { status: 'pending' })
                        setActiveId(item.id)
                      }}
                    >
                      <Undo2 size={14} aria-hidden="true" />
                      <span>恢复</span>
                    </button>
                  )}
                </div>
              )
            }

            const isActive = activeId === item.id
            const canMergeNext = items.slice(idx + 1).some((x) => x.status === 'pending')
            const duplicate = findDuplicate(item)
            const metaOpen = Boolean(expandedMeta[item.id])

            return (
              <article
                key={item.id}
                className={`ocr-item${isActive ? ' ocr-item--active' : ''}`}
                onClick={() => setActiveId(item.id)}
              >
                <div className="ocr-item-head">
                  <span className="ocr-index">
                    条目 {idx + 1}（对应第 {item.lineRef} 行）
                  </span>
                  {item.dateConfirmed ? (
                    <span className="ocr-ok-badge">
                      <Check size={12} aria-hidden="true" />
                      日期已核对
                    </span>
                  ) : (
                    <span className="ocr-risk-badge">
                      <AlertTriangle size={12} aria-hidden="true" />
                      待核对
                    </span>
                  )}
                </div>

                {(item.riskReason || !item.dateConfirmed) && (
                  <div className="ocr-risk-box">
                    <p className="ocr-risk-note">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>{item.riskReason ?? '请核对日期精度后确认'}</span>
                    </p>
                    {!item.dateConfirmed && (
                      <div>
                        <button
                          type="button"
                          className="ocr-btn ocr-btn--subtle"
                          disabled={!isDateValid(item.date, item.precision)}
                          onClick={(e) => {
                            e.stopPropagation()
                            updateItem(item.id, { dateConfirmed: true, riskReason: undefined })
                          }}
                        >
                          <Check size={14} aria-hidden="true" />
                          <span>确认日期：{formatDateLabel(item.date, item.precision)}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="ocr-date-row">
                  <span className="ocr-label">
                    <span>
                      <Calendar size={12} aria-hidden="true" /> 日期与精度
                    </span>
                    <span className="ocr-date-value">{formatDateLabel(item.date, item.precision)}</span>
                  </span>
                  <div className="ocr-segmented" role="group" aria-label="日期精度">
                    {(
                      [
                        ['day', '具体日期'],
                        ['month', '仅年月'],
                        ['pending', '待定'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={`ocr-seg-btn${item.precision === mode ? ' ocr-seg-btn--active' : ''}`}
                        aria-pressed={item.precision === mode}
                        onClick={() => handlePrecisionChange(item, mode)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {item.precision === 'day' && (
                    <input
                      type="date"
                      className="ocr-input"
                      aria-label="选择具体日期"
                      value={item.date}
                      onChange={(e) =>
                        updateItem(item.id, {
                          date: e.target.value,
                          dateConfirmed: Boolean(e.target.value),
                          allowDuplicate: false,
                          riskReason: undefined,
                        })
                      }
                    />
                  )}
                  {item.precision === 'month' && (
                    <input
                      type="month"
                      className="ocr-input"
                      aria-label="选择年月"
                      value={item.date}
                      onChange={(e) =>
                        updateItem(item.id, {
                          date: e.target.value,
                          dateConfirmed: Boolean(e.target.value),
                          allowDuplicate: false,
                          riskReason: undefined,
                        })
                      }
                    />
                  )}
                  {item.precision === 'pending' && (
                    <div className="ocr-pending-date-note">
                      将保存为「待定」（年份待定），不使用今天或拍摄日期补齐。
                    </div>
                  )}
                </div>

                <div className="ocr-field-group">
                  <label className="ocr-label" htmlFor={`ocr-text-${item.id}`}>
                    识别文字（可编辑）
                  </label>
                  <textarea
                    id={`ocr-text-${item.id}`}
                    className="ocr-textarea"
                    value={item.text}
                    onChange={(e) => updateItem(item.id, { text: e.target.value })}
                  />
                </div>

                <div className="ocr-field-group">
                  <div className="ocr-segmented" role="group" aria-label="可见范围">
                    <button
                      type="button"
                      className={`ocr-seg-btn${!item.isPrivate ? ' ocr-seg-btn--active' : ''}`}
                      aria-pressed={!item.isPrivate}
                      onClick={() => updateItem(item.id, { isPrivate: false, allowDuplicate: false })}
                    >
                      <BookOpen size={14} aria-hidden="true" />
                      <span>普通</span>
                    </button>
                    <button
                      type="button"
                      className={`ocr-seg-btn${item.isPrivate ? ' ocr-seg-btn--active' : ''}`}
                      aria-pressed={item.isPrivate}
                      onClick={() => updateItem(item.id, { isPrivate: true, allowDuplicate: false })}
                    >
                      <Lock size={14} aria-hidden="true" />
                      <span>私密</span>
                    </button>
                  </div>
                  {item.isPrivate && (
                    <p className="ocr-privacy-note">
                      <Lock size={12} aria-hidden="true" />
                      <span>原型仅内存模拟私密，无需鉴权</span>
                    </p>
                  )}
                </div>

                <div className="ocr-tools-row">
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--subtle"
                    onClick={() => handleSplit(item)}
                  >
                    <Scissors size={14} aria-hidden="true" />
                    <span>拆分</span>
                  </button>
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--subtle"
                    disabled={!canMergeNext}
                    onClick={() => handleMergeNext(item)}
                  >
                    <Merge size={14} aria-hidden="true" />
                    <span>合并下一条</span>
                  </button>
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--link"
                    onClick={() => setExpandedMeta((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                  >
                    {metaOpen ? (
                      <ChevronUp size={14} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={14} aria-hidden="true" />
                    )}
                    <span>{metaOpen ? '收起属性' : '对象/标签'}</span>
                  </button>
                </div>

                {metaOpen && (
                  <div className="ocr-meta-grid">
                    <div className="ocr-field-group">
                      <label className="ocr-label" htmlFor={`ocr-obj-${item.id}`}>
                        对象
                      </label>
                      <input
                        id={`ocr-obj-${item.id}`}
                        className="ocr-input"
                        value={item.object}
                        placeholder="人或物"
                        onChange={(e) => updateItem(item.id, { object: e.target.value })}
                      />
                    </div>
                    <div className="ocr-field-group">
                      <label className="ocr-label" htmlFor={`ocr-act-${item.id}`}>
                        动作
                      </label>
                      <input
                        id={`ocr-act-${item.id}`}
                        className="ocr-input"
                        value={item.action}
                        placeholder="做了什么"
                        onChange={(e) => updateItem(item.id, { action: e.target.value })}
                      />
                    </div>
                    <div className="ocr-field-group ocr-meta-span">
                      <label className="ocr-label" htmlFor={`ocr-tags-${item.id}`}>
                        标签（顿号或逗号分隔）
                      </label>
                      <input
                        id={`ocr-tags-${item.id}`}
                        className="ocr-input"
                        value={item.tagsText}
                        placeholder="如：居家、健康"
                        onChange={(e) => updateItem(item.id, { tagsText: e.target.value })}
                      />
                    </div>
                  </div>
                )}

                {duplicate && !item.allowDuplicate && (
                  <div className="ocr-dup-box">
                    <div className="ocr-dup-title">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>当前{item.isPrivate ? '私密区' : '普通区'}已有同日记录</span>
                    </div>
                    <p className="ocr-dup-excerpt">
                      {duplicate.date}：{duplicate.text}
                    </p>
                    <div className="ocr-actions-row">
                      <button
                        type="button"
                        className="ocr-btn ocr-btn--subtle"
                        onClick={() => updateItem(item.id, { allowDuplicate: true })}
                      >
                        保留同日不同事件
                      </button>
                      <button
                        type="button"
                        className="ocr-btn ocr-btn--subtle"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleSkipItem(item)
                        }}
                      >
                        跳过重复
                      </button>
                    </div>
                  </div>
                )}

                <div className="ocr-actions-row">
                  <button
                    type="button"
                    className="ocr-btn ocr-btn--primary"
                    onClick={(e) => {
                      e.stopPropagation()
                      handleSaveItem(item)
                    }}
                  >
                    <Check size={16} aria-hidden="true" />
                    <span>保存这条（{item.isPrivate ? '私密' : '普通'}）</span>
                  </button>
                  <button
                    type="button"
                    className="ocr-btn"
                    onClick={(e) => {
                      e.stopPropagation()
                      handleSkipItem(item)
                    }}
                  >
                    跳过
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {pendingItems.length > 0 && (
        <div className="ocr-footer">
          <button type="button" className="ocr-btn" onClick={handlePauseDraft}>
            <Save size={14} aria-hidden="true" />
            <span>留作草稿</span>
          </button>
          <button type="button" className="ocr-btn ocr-btn--subtle" onClick={handleDiscardAndReset}>
            重置样例
          </button>
          <button type="button" className="ocr-btn ocr-btn--link" onClick={handleDiscardAndClose}>
            放弃草稿
          </button>
          <p className="ocr-footer-hint">未确认条目仅留内存草稿，不参与搜索或同步。</p>
        </div>
      )}
    </div>
  )
}

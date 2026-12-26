import { useChangeMotion } from './motion'
import Spot from './Spot'
import { SectionArt } from './SectionArt'
import { EditableReviewCover, ReviewCoverArt } from './ReviewCoverPicker'
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import './week-motion.css'
import './browse.css'
import {
  Search,
  Shapes,
  Activity,
  SlidersHorizontal,
  X,
  Calendar,
  ChevronRight,
  Plus,
  ChevronLeft,
  Layers,
  PencilLine,
  EyeOff,
  Eye,
  Star,
  Check,
  MinusCircle,
  Tags,
  Undo2,
} from 'lucide-react'
import { useApp, nice, type Layer } from './store'
import { displayTags } from './RecordRow'
import { Feed, Sheet, Empty, PrivateMark, Row, Segment, useDayStrip, StripEdges, useKeyboardInset } from './ui'
import { monthName } from './Today'
import { today, uid, add } from './model'
import type { Entry, Chain, Data } from './types'
import { inferAction, isFactEntry, isIsoDay, splitObjects } from './planRules'

const unique = (list: string[]) => Array.from(new Set(list.filter(Boolean)))
const toggle = (values: string[], v: string) =>
  values.includes(v) ? values.filter((i) => i !== v) : [...values, v]
import { isMonth, entryMonth, reviewable, milestone, digestRows, visibleDigestRows, reviewCover, reviewCoverIcon } from './reviewRules'
export { digestRows } from './reviewRules'
const browseDate = (date: string) =>
  isMonth(date) ? monthName(date) + ' · 日期未定' : isIsoDay(date) ? nice(date) : '年份待定'
const filterFields = [
  { label: '标签', heading: '标签', icon: Tags, values: displayTags },
  { label: '对象', heading: '对象', icon: Shapes, values: (entry: Entry) => splitObjects(entry.object) },
  { label: '动作', heading: '动作', icon: Activity, values: (entry: Entry) => [entry.action] },
]

type TimelineFilters = {
  day: string
  year: string
  month: string
  start: string
  end: string
  q: string
  important: boolean
  selected: string[]
}

export function timelineMatches(entry: Entry, filters: TimelineFilters) {
  const { day, year, month, start, end, q, important, selected } = filters
  const recordedMonth = entryMonth(entry)
  return (
    (!day || entry.date === day) &&
    (!year || recordedMonth.startsWith(year)) &&
    (!month || recordedMonth === month) &&
    (!important || !!entry.important) &&
    (!(start || end) ||
      (isIsoDay(entry.date) && (!start || entry.date >= start) && (!end || entry.date <= end))) &&
    (!q.trim() || [entry.title, entry.text, entry.object, entry.action, ...displayTags(entry), entry.date]
      .join(' ')
      .toLowerCase()
      .includes(q.trim().toLowerCase())) &&
    filterFields.every(({ values }, i) => {
      const group = selected.filter((value) => value.startsWith(i + '-'))
      return !group.length || values(entry).some((value) => group.includes(i + '-' + value))
    })
  )
}

const FILTER_PREVIEW_LIMIT = 12
const TIMELINE_PAGE = 60

function TimelineResults({ entries }: { entries: Entry[] }) {
  const [limit, setLimit] = useState(TIMELINE_PAGE)
  const more = useRef<HTMLButtonElement>(null)
  const hasMore = limit < entries.length
  useEffect(() => {
    if (!hasMore || !more.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([row]) => {
      if (row.isIntersecting) setLimit(limit + TIMELINE_PAGE)
    }, { rootMargin: '400px 0px' })
    observer.observe(more.current)
    return () => observer.disconnect()
  }, [limit, hasMore])

  // Search and filter the full library before limiting the rendered rows.
  const months = new Map<string, Entry[]>()
  for (const entry of entries.slice(0, limit)) {
    const month = entryMonth(entry)
    const group = months.get(month) ?? []
    group.push(entry)
    months.set(month, group)
  }
  return (
    <>
      {[...months.keys()].sort().reverse().map((value) => {
        const group = months.get(value)!
        const undated = group.filter((entry) => entry.date === value)
        const dated = group.filter((entry) => entry.date !== value)
        return (
          <section key={value} className="month-list">
            <h2>{value ? monthName(value) : '年份待定'}</h2>
            {!!dated.length && <Feed items={dated} />}
            {!!undated.length && (
              <>
                {value && <h3 className="browse-undated">日期未定</h3>}
                <Feed items={undated} />
              </>
            )}
          </section>
        )
      })}
      {hasMore && (
        <button className="soft full" ref={more} onClick={() => setLimit(limit + TIMELINE_PAGE)}>
          显示更多记录
        </button>
      )}
    </>
  )
}

function DateFilterRow({
  id,
  label,
  value,
  min,
  onChange,
  onClear,
}: {
  id: string
  label: string
  value: string
  min?: string
  onChange: (value: string) => void
  onClear: () => void
}) {
  return (
    <div className="browse-date-row">
      <label className="browse-date-label" htmlFor={id}>
        {label}
      </label>
      <div className="browse-date-value-area">
        <div className={'browse-date-control' + (value ? '' : ' is-empty')}>
          <span className="browse-date-display" aria-hidden="true">
            <Calendar size={15} />
            <span>{value || '不限'}</span>
          </span>
          <input
            id={id}
            type="date"
            min={min || undefined}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
        {value && (
          <button type="button" className="browse-date-clear" aria-label={'清除' + label} onClick={onClear}>
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}

export function Timeline({ search = false }: { search?: boolean }) {
  const { entries: original, plans, vault, timelineDate, setTimelineDate, push, evidence, pref } = useApp()
  const entries = original.map((e) => {
    const info = e.private ? undefined : evidence.get(e.id)
    // 试用版未对原文提取动作。仅补查找条件，不改写原文、手动字段或计划。
    const legacy = !e.writtenAt && !e.ignored && !e.action && pref.ai && isFactEntry(e)
    if (!info && !legacy) return e
    return {
      ...e,
      object: e.object || info?.object || '',
      action: e.action || info?.action || (legacy ? inferAction(e.text) : ''),
      tags: unique([...e.tags, ...(info?.tags || [])]),
    }
  })
  const searchInputRef = useRef<HTMLInputElement>(null)
  const startDateId = useId()
  const endDateId = useId()
  const [q, query] = useState('')
  const [offset, setOffset] = useState(0)
  const day = search ? '' : timelineDate
  const results = useChangeMotion<HTMLDivElement>(day, '.month-list, .empty', 10)
  useKeyboardInset(results)
  const [expanded, show] = useState(false)
  const [openGroups, setOpenGroups] = useState<Record<number, boolean>>({})
  const [start, from] = useState('')
  const [end, to] = useState('')
  const [choices, choose] = useState<string[]>([])
  const [important, star] = useState(false)
  const [year, selectYear] = useState('')
  const [month, selectMonth] = useState('')
  const optionGroups =
    expanded || choices.length
      ? filterFields
          .map((field, index) => ({ ...field, index, options: unique(entries.flatMap(field.values)) }))
          .filter((group) => group.options.length > 0)
      : []
  // Keep unavailable criteria restrictive, without continuing to display a removed object or tag.
  const selected = choices
  const available = (key: string) =>
    optionGroups.some((group) => group.index === Number(key[0]) && group.options.includes(key.slice(2)))
  const chipText = (key: string) => available(key) ? key.slice(2) : '已失效'
  const months = unique(entries.map(entryMonth)).sort().reverse()
  const years = unique(months.map((value) => value.slice(0, 4)))
  const hasUndated = entries.some((entry) => !entryMonth(entry))
  const visibleMonths = months.filter((value) => !year || value.startsWith(year))
  const showYears = years.length > 1 || (years.length === 1 && hasUndated)
  const showMonths = visibleMonths.length > 1 || (visibleMonths.length === 1 && hasUndated && !year)
  const filtered = entries.filter((entry) =>
    timelineMatches(entry, { day, year, month, start, end, q, important, selected }),
  )
  const hasFilterChips = !!(day || year || month || selected.length || important || start || end)
  const active = !!(selected.length || important || start || end || year || month || q)
  const invalidRange = !!(start && end && start > end)
  const manageObjects = expanded &&
    (original.some((e) => !!e.private === vault && splitObjects(e.object).length) ||
      plans.some((p) => !!p.private === vault && splitObjects(p.object).length)) && (
      <button className="link" onClick={() => push({ page: 'objects' })}>
        管理对象
      </button>
    )
  const toggleFilters = () => {
    searchInputRef.current?.blur()
    results.current?.closest('.sheet-scroll, main')?.scrollTo(0, 0)
    show(!expanded)
  }
  const reset = () => {
    if (!search) setTimelineDate('')
    choose([])
    setOpenGroups({})
    from('')
    to('')
    star(false)
    selectYear('')
    selectMonth('')
    query('')
  }
  const periodFilters = (
    <>
      {showYears && (
        <div className="chips years-rail">
          {['', ...years].map((value) => (
            <button
              key={value}
              className="pill"
              aria-pressed={year === value}
              onClick={() => {
                selectYear(value)
                selectMonth('')
              }}
            >
              {value || '全部年份'}
            </button>
          ))}
        </div>
      )}
      {showMonths && (!showYears || year) && (
        <select
          className="browse-month-select"
          aria-label="按月份筛选"
          value={month}
          onChange={(event) => selectMonth(event.target.value)}
        >
          <option value="">全部月份</option>
          {visibleMonths.map((value) => (
            <option key={value} value={value}>
              {monthName(value)}
            </option>
          ))}
        </select>
      )}
    </>
  )
  const removeFilter = (label: string, action: () => void) => (
    <button className="pill" aria-label={'移除' + label} onClick={action}>
      {label}
      <X size={13} />
    </button>
  )
  return (
    <div className="stack page browse-results" ref={results}>
      <div className="flex browse-search-row">
        <div
          className="search"
          onMouseDown={(event) => {
            if (event.target instanceof Element && !event.target.closest('input, button')) {
              event.preventDefault()
            }
          }}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest('button')) return
            searchInputRef.current?.focus()
          }}
        >
          <Search size={20} aria-hidden="true" />
          <input
            ref={searchInputRef}
            data-focus={search ? '' : undefined}
            type="search"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
            }}
            aria-label="搜索记录、标签或对象"
            placeholder="搜索记录、标签或对象"
            value={q}
            onChange={(event) => query(event.target.value)}
          />
          {q && (
            <button
              type="button"
              className="search-clear"
              aria-label="清除搜索"
              onClick={() => {
                query('')
                searchInputRef.current?.focus()
              }}
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
        <button className="link browse-filter-toggle" aria-expanded={expanded} onClick={toggleFilters}>
          <SlidersHorizontal size={18} aria-hidden="true" />
          {expanded ? '收起' : '筛选'}
        </button>
      </div>
      {expanded ? (
        <div className="browse-filters">
          <section className="browse-filter-group">
            <div className="browse-filter-head">
              <h3>
                <Calendar size={16} aria-hidden="true" />
                时间范围
              </h3>
              <button className="pill" aria-pressed={important} onClick={() => star(!important)}>
                <Star size={14} fill={important ? 'currentColor' : 'none'} aria-hidden="true" />
                只看重要
              </button>
            </div>
            {search && periodFilters}
            <div className="browse-date-rows">
              <DateFilterRow
                id={startDateId}
                label="开始日期"
                value={start}
                onChange={from}
                onClear={() => from('')}
              />
              <DateFilterRow
                id={endDateId}
                label="结束日期"
                value={end}
                min={start}
                onChange={to}
                onClear={() => to('')}
              />
            </div>
            {invalidRange && (
              <p className="browse-filter-error" role="alert">
                开始日期不能晚于结束日期
              </p>
            )}
          </section>
          {optionGroups.map(({ label, heading, icon: Icon, index, options }) => {
            const isOpen = !!openGroups[index]
            const selectedCount = options.filter((value) => selected.includes(index + '-' + value)).length
            const visibleOptions =
              !isOpen && options.length > FILTER_PREVIEW_LIMIT
                ? options.filter(
                    (value, idx) => idx < FILTER_PREVIEW_LIMIT || selected.includes(index + '-' + value),
                  )
                : options
            const hiddenCount = options.length - visibleOptions.length
            return (
              <section key={label} className="browse-filter-group">
                <div className="browse-filter-head">
                  <h3>
                    <Icon size={16} aria-hidden="true" />
                    {heading}
                    {selectedCount > 0 && <span className="browse-filter-count"> · {selectedCount}</span>}
                  </h3>
                  {label === '对象' && manageObjects}
                </div>
                <div className="chips">
                  {visibleOptions.map((value) => (
                    <button
                      className="pill"
                      key={value}
                      aria-pressed={selected.includes(index + '-' + value)}
                      onClick={() => choose((current) => toggle(current, index + '-' + value))}
                    >
                      {value}
                    </button>
                  ))}
                  {hiddenCount > 0 && (
                    <button
                      type="button"
                      className="pill browse-filter-more"
                      onClick={() => setOpenGroups((prev) => ({ ...prev, [index]: true }))}
                    >
                      更多 {hiddenCount} 项
                    </button>
                  )}
                  {isOpen && options.length > FILTER_PREVIEW_LIMIT && (
                    <button
                      type="button"
                      className="pill browse-filter-more"
                      onClick={() => setOpenGroups((prev) => ({ ...prev, [index]: false }))}
                    >
                      收起
                    </button>
                  )}
                </div>
              </section>
            )
          })}
          {!optionGroups.some((group) => group.label === '对象') && manageObjects}
          <div className="actions browse-filter-actions">
            <button className="soft" onClick={reset}>
              重置筛选
            </button>
            <button className="primary" disabled={invalidRange} onClick={toggleFilters}>
              {entries.length ? '查看 ' + filtered.length + ' 条' : '完成'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {!search && !active && <WeekChart offset={offset} setOffset={setOffset} />}
          {!search && periodFilters}
          {hasFilterChips && (
            <div className="chips browse-applied">
              {day && removeFilter(nice(day), () => setTimelineDate(''))}
              {year && !month && removeFilter(year + '年', () => selectYear(''))}
              {month && removeFilter(monthName(month), () => selectMonth(''))}
              {selected.map((value) => (
                <span key={value}>
                  {removeFilter(filterFields[Number(value[0])].label + ' ' + chipText(value), () =>
                    choose((current) => toggle(current, value)),
                  )}
                </span>
              ))}
              {important && removeFilter('重要', () => star(false))}
              {start && removeFilter('从 ' + start, () => from(''))}
              {end && removeFilter('至 ' + end, () => to(''))}
              <button className="link" onClick={reset}>
                清除筛选
              </button>
            </div>
          )}
          {invalidRange && (
            <p className="browse-filter-error" role="alert">
              开始日期不能晚于结束日期
            </p>
          )}
          {!filtered.length && <Empty>{entries.length ? '没有匹配的记录' : '还没有记录'}</Empty>}
          <TimelineResults
            key={JSON.stringify([day, year, month, start, end, q, important, selected])}
            entries={filtered}
          />
        </>
      )}
    </div>
  )
}
const span = (items: Entry[]) => {
  const dates = items
    .map((e) => e.date)
    .filter((d) => d.length === 10)
    .sort()
  return unique([dates[0], dates.at(-1)!]).join(' — ')
}
function coverFor(c: Chain, entries: Entry[]) {
  return !c.hidden && c.ids.includes('sea') && entries.some((e) => e.id === 'sea' && !e.hidden)
}
export function Threads() {
  const { chains, entries, push, pref, field, journal } = useApp()
  const tab = ['年度', '事件链'].includes(pref.section) ? pref.section : '月度'
  const [hidden, toggleHidden] = useState(false)
  const panel = useChangeMotion<HTMLDivElement>(tab, ':scope > :not(.segment)')
  const visible = chains.filter((chain) => !chain.frozen && !!chain.hidden === hidden)
  return (
    <div className="stack page" ref={panel}>
      <Segment
        items={['月度', '年度', '事件链']}
        value={tab}
        onChange={(value) => void field('section', value)}
      />
      {tab === '事件链' ? (
        <>
          <div className="between">
            <button className="link" aria-pressed={hidden} onClick={() => toggleHidden(!hidden)}>
              {hidden ? <Eye size={17} /> : <EyeOff size={17} />}
              {hidden ? '返回事件链' : '已隐藏'}
            </button>
            <button className="link" onClick={() => push({ page: 'manage' })}>
              <Plus size={17} />
              新建事件链
            </button>
          </div>
          {visible.map((chain) => {
            const items = entries.filter((entry) => !!entry.private === !!chain.private && chain.ids.includes(entry.id))
            const cover = coverFor(chain, items)
            const icon = reviewCoverIcon(reviewCover(journal.data, 'chain', chain.id, !!chain.private))
            return (
              <button
                key={chain.id}
                data-private-item={chain.private || undefined}
                className={'chain-card surface ' + (cover ? 'cover' : '')}
                onClick={(event) =>
                  push({ page: hidden ? 'manage' : 'chain', id: chain.id, origin: event.currentTarget })
                }
              >
                <ReviewCoverArt kind="chain" target={chain.id} icon={icon} />
                <span className="chain-content">
                  <strong>{chain.private && <PrivateMark />}{chain.name}</strong>
                  <small>{items.length} 条记录</small>
                  {span(items) && <small>{span(items)}</small>}
                </span>
                {hidden ? <span>恢复</span> : <ChevronRight size={19} />}
              </button>
            )
          })}
          {!visible.length && <Empty>{hidden ? '暂无隐藏的事件链' : '暂无事件链'}</Empty>}
        </>
      ) : (
        <Digests annual={tab === '年度'} />
      )}
    </div>
  )
}

const periodName = (period: string) => (period.length === 4 ? period + ' 年' : monthName(period))
type PeriodEdit = NonNullable<Entry['periods']>[string]

function Digests({ annual }: { annual: boolean }) {
  const { entries, pref, push, vault, journal } = useApp()
  const length = annual ? 4 : 7
  const current = today.slice(0, length)
  const periods = new Map<string, Entry[]>([[current, []]])
  for (const entry of entries.filter((item) => reviewable(item, today, !!item.private))) {
    const period = entry.date.slice(0, length)
    const group = periods.get(period)
    if (group) group.push(entry)
    else periods.set(period, [entry])
  }
  for (const cover of journal.data.reviewCovers ?? []) {
    if (
      cover.kind === 'period' && !!cover.private === vault && reviewCoverIcon(cover) &&
      cover.target.length === length && cover.target <= current && !periods.has(cover.target)
    ) periods.set(cover.target, [])
  }
  const issues = [...periods.keys()]
    .sort()
    .reverse()
    .map((period) => {
      const chosen = visibleDigestRows(periods.get(period)!, period, today, pref.omitted, vault).filter(
        (row) => row.selected,
      )
      const first = chosen[0]?.entry
      const preview = first?.periods?.[period]?.title || first?.title || first?.text
      return { period, count: chosen.length, hasPrivate: chosen.some((row) => row.entry.private), preview: preview?.trim().slice(0, 92) }
    })
  const feature = issues.find((issue) => issue.count) ?? issues[0]
  const rest = issues.filter((issue) => issue !== feature)
  function issueRow(issue: typeof feature) {
    const { period, count, preview } = issue
    const cover = issue === feature
    const icon = reviewCoverIcon(reviewCover(journal.data, 'period', period, vault))
    return (
      <button
        key={period}
        data-private-item={issue.hasPrivate || undefined}
        className={'digest-card ' + (cover ? 'issue-cover' : 'issue-row')}
        onClick={(event) => push({ page: 'digest', date: period, origin: event.currentTarget })}
      >
        <ReviewCoverArt kind="period" target={period} icon={icon} />
        <div>
          <h2>{issue.hasPrivate && <PrivateMark />}{periodName(period)}</h2>
          {preview && <span className="issue-preview">{preview}</span>}
          <small>{count ? count + ' 条入选' : '暂无入选'}</small>
        </div>
        <ChevronRight size={18} />
      </button>
    )
  }
  return (
    <div className="issue-index">
      {issueRow(feature)}
      {rest.map((issue, index) => {
        const year = issue.period.slice(0, 4)
        const startsYear = year !== rest[index - 1]?.period.slice(0, 4)
        return (
          <div key={issue.period}>
            {((!annual && startsYear) || (annual && index === 0)) && (
              <h3 className="issue-year">{annual ? '其他年份' : year + ' 年'}</h3>
            )}
            {issueRow(issue)}
          </div>
        )
      })}
    </div>
  )
}

export function foldDigestRows(rows: ReturnType<typeof digestRows>) {
  const groups = new Map<string, typeof rows>()
  for (const row of rows) {
    const text = row.entry.text.trim().replace(/\s+/g, ' ')
    const key = text ? JSON.stringify([!!row.entry.private, text, splitObjects(row.entry.object).sort()]) : row.entry.id
    const group = groups.get(key)
    if (group) {
      if (row.entry.important && !group[0].entry.important) group.unshift(row)
      else group.push(row)
    } else groups.set(key, [row])
  }
  return [...groups.values()]
}

function Digest({ period }: { period: string }) {
  const { entries, chains, pref, update, push, vault, notify, evidence } = useApp()
  const [p, setPeriod] = useState(period)
  const [editing, edit] = useState(false)
  const [draft, setDraft] = useState<Record<string, PeriodEdit>>({})
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const originals = useRef(new Map<string, Entry>())
  const rows = visibleDigestRows(entries, p, today, pref.omitted, vault)
  const chosen = rows.filter((row) => draft[row.entry.id]?.selected ?? row.selected)
  const groups = foldDigestRows(chosen)
  const annual = p.length === 4
  const adjacent = (direction: number) =>
    add(p + (annual ? '-01-01' : '-01'), direction, annual ? '年' : '个月').slice(0, p.length)
  const current = today.slice(0, p.length)
  const title = periodName(p) + '大事记'

  function patch(entry: Entry, value: PeriodEdit) {
    setDraft((previous) => ({ ...previous, [entry.id]: { ...previous[entry.id], ...value } }))
  }

  function stopEditing() {
    setDraft({})
    edit(false)
  }

  async function save() {
    if (saving.current) return
    if (!Object.keys(draft).length) {
      stopEditing()
      return
    }
    saving.current = true
    setBusy(true)
    try {
      const ok = await update((data) => {
        const latest = data.entries.filter(
          (entry) => (vault || !entry.private) && Object.hasOwn(draft, entry.id),
        )
        if (
          latest.length !== Object.keys(draft).length ||
          latest.some((entry) => {
            const original = originals.current.get(entry.id)
            return (
              !original ||
              !!entry.private !== !!original.private ||
              !reviewable(entry, today, !!original.private) ||
              entry.date !== original.date ||
              entry.text !== original.text ||
              entry.periods?.[p]?.selected !== original.periods?.[p]?.selected ||
              entry.periods?.[p]?.title !== original.periods?.[p]?.title
            )
          })
        )
          throw Error('本期内容已更新，请退出调整后重新选择')
        return {
          ...data,
          entries: data.entries.map((entry) => {
            if ((!vault && entry.private) || !Object.hasOwn(draft, entry.id)) return entry
            const value = draft[entry.id]
            return {
              ...entry,
              periods: {
                ...entry.periods,
                [p]: {
                  ...entry.periods?.[p],
                  ...value,
                  ...(value.title !== undefined ? { title: value.title.trim() } : {}),
                },
              },
            }
          }),
        }
      })
      if (ok) {
        stopEditing()
        notify('已保存本期调整')
      }
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  function monthLink(entry: Entry) {
    return (
      <button
        className="link digest-month-link"
        onClick={(event) => push({ page: 'digest', date: entryMonth(entry), origin: event.currentTarget })}
      >
        {Number(entry.date.slice(5, 7))}月大事记
        <ChevronRight aria-hidden size={16} />
      </button>
    )
  }

  function excerpt({ entry, reason }: (typeof rows)[number], otherMonth = false) {
    const heading = entry.periods?.[p]?.title
    const summary = entry.private ? undefined : evidence.get(entry.id)
    const related = chains.filter((chain) => !!chain.private === !!entry.private && !chain.hidden && !chain.frozen && chain.ids.includes(entry.id))
    const aiTitle =
      !heading && summary?.state === 'fact' && summary.summary !== entry.text ? summary.summary : undefined
    const date = browseDate(entry.date)
    const caption = heading || (aiTitle && 'AI 整理 · ' + aiTitle)
    return (
      <article className="browse-excerpt" key={entry.id} data-private-item={entry.private || undefined}>
        <button
          className="digest-source"
          aria-label={['查看原文', entry.private && '私密', date, reason, caption, entry.text].filter(Boolean).join('，')}
          onClick={(event) =>
            push({ page: 'entry', id: entry.id, origin: event.currentTarget.closest('article')! })
          }
        >
          <span className="digest-meta">
            <time dateTime={entry.date}>{date.replace(/^\d{4}年/, '')}</time>
            {entry.private && <PrivateMark />}
            {reason !== '原文摘录' && (
              <span className="digest-reason">
                {reason === '重要记录' && <Star aria-hidden size={14} fill="currentColor" />}
                {reason}
              </span>
            )}
            <ChevronRight aria-hidden size={17} />
          </span>
          {caption && <strong>{caption}</strong>}
          <span className="digest-quote">
            {entry.icon && <Spot name={entry.icon} />}
            {entry.text}
          </span>
        </button>
        {(otherMonth || related.length > 0) && (
          <div className="browse-links">
            {otherMonth && monthLink(entry)}
            {related.map((chain) => (
              <button
                key={chain.id}
                className="link"
                onClick={(event) => push({ page: 'chain', id: chain.id, origin: event.currentTarget })}
              >
                <Layers size={15} />
                <span>{chain.name}</span>
              </button>
            ))}
          </div>
        )}
      </article>
    )
  }

  return (
    <Sheet
      detail
      title="大事记"
      right={
        !editing &&
        !!rows.length && (
          <button
            className="link"
            onClick={() => {
              originals.current = new Map(rows.map(({ entry }) => [entry.id, entry]))
              edit(true)
            }}
          >
            调整
          </button>
        )
      }
    >
      <div className="stack">
        <div className="chain-lead digest-lead">
          <div aria-hidden className="hero-color" />
          <EditableReviewCover key={p} kind="period" target={p} />
          <div>
            <h2>{title}</h2>
            <small>{rows.length ? `${chosen.length} 条入选 · 共 ${rows.length} 条` : '暂无记录'}</small>
          </div>
        </div>
        <div className="detail-body stack">
          {editing ? (
            <>
              <p className="hint">仅调整本期，不影响原文。</p>
              {rows.map(({ entry, selected }) => {
                const included = draft[entry.id]?.selected ?? selected
                return (
                  <article className="browse-excerpt digest-adjust" key={entry.id} data-private-item={entry.private || undefined}>
                    <div className="between">
                      <strong>{entry.private && <PrivateMark />}{browseDate(entry.date)}</strong>
                      <button
                        className="link"
                        disabled={busy}
                        onClick={() => patch(entry, { selected: !included })}
                      >
                        {included ? <MinusCircle size={16} /> : <Plus size={16} />}
                        {included ? '从本期移除' : '补选'}
                      </button>
                    </div>
                    <label>
                      本期标题
                      <input
                        placeholder="选填"
                        value={draft[entry.id]?.title ?? entry.periods?.[p]?.title ?? ''}
                        disabled={busy}
                        onChange={(event) => patch(entry, { title: event.target.value })}
                      />
                    </label>
                    <p>
                      {entry.icon && <Spot name={entry.icon} />}
                      {entry.text}
                    </p>
                  </article>
                )
              })}
              <div className="actions">
                <button className="soft" disabled={busy} onClick={stopEditing}>
                  取消
                </button>
                <button className="primary" disabled={busy} onClick={() => void save()}>
                  保存
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="between">
                <button className="link" onClick={() => setPeriod(adjacent(-1))}>
                  <ChevronLeft size={17} />
                  {annual ? '上一年' : '上个月'}
                </button>
                <button className="link" disabled={p >= current} onClick={() => setPeriod(adjacent(1))}>
                  {annual ? '下一年' : '下个月'}
                  <ChevronRight size={17} />
                </button>
              </div>
              {!groups.length && <Empty>{rows.length ? '本期暂无入选内容' : '本期暂无记录'}</Empty>}
              {groups.map(([first, ...duplicates], index) => (
                <section className="stack" key={first.entry.id}>
                  {annual && (index === 0 || entryMonth(groups[index - 1][0].entry) !== entryMonth(first.entry)) &&
                    monthLink(first.entry)}
                  {excerpt(first)}
                  {!!duplicates.length && (
                    <details className="browse-disclosure">
                      <summary>另有 {duplicates.length} 条相同描述</summary>
                      {duplicates.map((row) =>
                        excerpt(row, annual && entryMonth(row.entry) !== entryMonth(first.entry)),
                      )}
                    </details>
                  )}
                </section>
              ))}
            </>
          )}
        </div>
      </div>
    </Sheet>
  )
}
type ChainChange = { before?: Chain; after?: Chain }
type ChainPreview = { label: string; changes: ChainChange[]; closeDetail?: boolean }

export function applyChainChanges(data: Data, changes: ChainChange[], vault: boolean, undo = false): Data {
  const pairs = changes.map(({ before, after }) =>
    undo ? { before: after, after: before } : { before, after },
  )
  const allowed = new Set(data.entries.filter((entry) => !!entry.private === vault).map((entry) => entry.id))
  const current = new Map(
    data.chains.filter((chain) => !!chain.private === vault).map((chain) => [chain.id, chain]),
  )
  const replacements = new Map<string, Chain | undefined>()
  for (const { before, after } of pairs) {
    const id = (before ?? after)!.id
    const latest = current.get(id)
    const unchanged =
      latest === before ||
      (!!latest &&
        !!before &&
        latest.name === before.name &&
        !!latest.manual === !!before.manual &&
        !!latest.frozen === !!before.frozen &&
        !!latest.hidden === !!before.hidden &&
        latest.ids.length === before.ids.length &&
        latest.ids.every((node, i) => node === before.ids[i]))
    if (
      !unchanged ||
      (after &&
        (after.id !== id || !!after.private !== vault || after.ids.some((node) => !allowed.has(node))))
    ) {
      throw Error('事件链或关联记录已更新，请刷新后重试')
    }
    replacements.set(id, after)
  }
  return {
    ...data,
    chains: [
      ...data.chains.flatMap((chain) => {
        if (!!chain.private !== vault || !replacements.has(chain.id)) return [chain]
        const replacement = replacements.get(chain.id)
        replacements.delete(chain.id)
        return replacement ? [replacement] : []
      }),
      ...[...replacements.values()].filter((chain): chain is Chain => !!chain),
    ],
  }
}

function ChainEditor({ layer, chain }: { layer: Layer; chain?: Chain }) {
  const { chains, entries, privateScope: vault, update, clear, notify, pop } = useApp()
  const [original] = useState(chain)
  const source = entries.find((entry) => entry.id === layer.source)
  const [name, rename] = useState(original?.name || '')
  const [ids, pick] = useState(original?.ids || (source ? [source.id] : []))
  const [target, setTarget] = useState('')
  const [split, setSplit] = useState('')
  const [mode, setMode] = useState('编辑')
  const [preview, setPreview] = useState<ChainPreview>()
  const [receipt, setReceipt] = useState<ChainPreview>()
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const entryIds = new Set(entries.map((entry) => entry.id))
  const clean = (values: string[]) => unique(values.filter((id) => entryIds.has(id)))
  const initial = clean(original?.ids || [])
  const selected = clean(ids)
  const available = chains.filter((item) => !item.hidden && !item.frozen && item.id !== original?.id)
  const destination = available.find((item) => item.id === target)
  const selectable = entries.filter((entry) => mode !== '拆分' || initial.includes(entry.id))
  const title = original?.hidden
    ? '恢复事件链'
    : original
      ? '管理事件链'
      : source
        ? '加入事件链'
        : '新建事件链'

  function previewEdit() {
    if (mode === '拆分' && original) {
      setPreview({
        label: '拆分',
        changes: [
          {
            before: original,
            after: { ...original, manual: true, ids: initial.filter((id) => !selected.includes(id)) },
          },
          { after: { id: uid(), name: split.trim(), ids: selected, private: vault, manual: true } },
        ],
      })
    } else if (mode === '合并' && original && destination) {
      setPreview({
        label: '合并',
        closeDetail: true,
        changes: [
          { before: original, after: { ...original, ids: [], manual: true, hidden: true, frozen: true } },
          {
            before: destination,
            after: { ...destination, manual: true, ids: clean([...destination.ids, ...initial]) },
          },
        ],
      })
    } else {
      setPreview({
        label: original ? '保存' : '新建',
        changes: [
          {
            before: original,
            after: {
              ...original,
              id: original?.id || uid(),
              name: name.trim(),
              ids: selected,
              private: vault,
              manual: true,
            },
          },
        ],
      })
    }
  }

  async function commit(operation: ChainPreview, undo = false) {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    try {
      if (await update((data) => applyChainChanges(data, operation.changes, vault, undo))) {
        setReceipt(undo ? undefined : operation)
        setPreview(undefined)
        if (undo) notify('已撤销事件链变更')
      }
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  function finish() {
    if (saving.current) return
    if (receipt?.closeDetail) clear()
    else pop()
  }

  if (receipt) {
    return (
      <Sheet title={title} onClose={finish}>
        <div className="stack">
          <p role="status">已{receipt.label}事件链</p>
          <div className="actions">
            <button className="soft" disabled={busy} onClick={() => void commit(receipt, true)}>
              <Undo2 size={17} />
              撤销变更
            </button>
            <button className="primary" disabled={busy} onClick={finish}>
              完成
            </button>
          </div>
        </div>
      </Sheet>
    )
  }

  if ((layer.id && (!original || !chain || chain.frozen)) || (layer.source && !source)) {
    return (
      <Sheet title="事件链">
        <Empty>内容已更新</Empty>
      </Sheet>
    )
  }

  return (
    <Sheet title={title} onClose={finish}>
      <div className="stack">
        {preview ? (
          <>
            <h3>{preview.label}预览</h3>
            <p className="hint">仅调整事件链，原文与计划不变。</p>
            {preview.changes.map(({ before, after }) => {
              const added = after?.ids.filter((id) => !before?.ids.includes(id)) ?? []
              const removed = before?.ids.filter((id) => !after?.ids.includes(id)) ?? []
              const retained = after?.ids.filter((id) => before?.ids.includes(id)) ?? []
              return (
                <section className="stack" key={(before ?? after)!.id}>
                  <h3>
                    {before && after && before.name !== after.name
                      ? before.name + ' → ' + after.name
                      : (after ?? before)!.name}
                  </h3>
                  {after?.frozen ? (
                    <p className="hint">将并入所选事件链</p>
                  ) : after?.hidden ? (
                    <p className="hint">将移至「已隐藏」，可随时恢复</p>
                  ) : before?.hidden ? (
                    <p className="hint">将恢复显示</p>
                  ) : null}
                  <ChainPreviewNodes entries={entries} ids={added} heading="加入" />
                  <ChainPreviewNodes entries={entries} ids={removed} heading="移出" />
                  <ChainPreviewNodes
                    entries={entries}
                    ids={retained}
                    heading="保留"
                    collapsed={!!added.length || !!removed.length}
                  />
                </section>
              )
            })}
            <div className="actions">
              <button className="soft" disabled={busy} onClick={() => setPreview(undefined)}>
                返回
              </button>
              <button className="primary" disabled={busy} onClick={() => void commit(preview)}>
                确认{preview.label}
              </button>
            </div>
          </>
        ) : original?.hidden ? (
          <>
            <h3>{original.name}</h3>
            <p className="hint">{initial.length} 条记录</p>
            <button
              className="primary full"
              onClick={() =>
                setPreview({
                  label: '恢复',
                  changes: [{ before: original, after: { ...original, ids: initial, hidden: false } }],
                })
              }
            >
              预览恢复
            </button>
          </>
        ) : (
          <>
            {source && !!available.filter((item) => !item.ids.includes(source.id)).length && (
              <div className="browse-list">
                {available
                  .filter((item) => !item.ids.includes(source.id))
                  .map((item) => (
                    <Row
                      key={item.id}
                      icon={<Layers size={18} />}
                      detail="加入"
                      onClick={() =>
                        setPreview({
                          label: '加入',
                          changes: [
                            {
                              before: item,
                              after: { ...item, manual: true, ids: clean([...item.ids, source.id]) },
                            },
                          ],
                        })
                      }
                    >
                      {item.name}
                    </Row>
                  ))}
              </div>
            )}
            {original && (
              <Segment
                items={['编辑', '拆分', '合并']}
                value={mode}
                onChange={(value) => {
                  setMode(value)
                  pick(value === '拆分' ? [] : initial)
                }}
              />
            )}
            {mode === '合并' ? (
              <label>
                合并到
                <select value={target} onChange={(event) => setTarget(event.target.value)}>
                  <option value="">选择事件链</option>
                  {available.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label>
                  {mode === '拆分' ? '新事件链名称' : source ? '新建事件链' : '名称'}
                  <input
                    placeholder="给这段经历起个名字"
                    value={mode === '拆分' ? split : name}
                    onChange={(event) => (mode === '拆分' ? setSplit : rename)(event.target.value)}
                  />
                </label>
                {mode === '拆分' && <p className="hint">勾选要拆出的记录，原事件链至少保留 1 条。</p>}
                {selectable.length ? (
                  <div className="browse-list">
                    {selectable.map((entry) => (
                      <button
                        className="row pick"
                        aria-pressed={selected.includes(entry.id)}
                        key={entry.id}
                        onClick={() => pick((current) => toggle(current, entry.id))}
                      >
                        <i>{selected.includes(entry.id) && <Check size={15} />}</i>
                        <span>
                          <small>{browseDate(entry.date)}</small>
                          {entry.text}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <Empty>暂无可选记录</Empty>
                )}
              </>
            )}
            <button
              className="primary full"
              onClick={previewEdit}
              disabled={
                mode === '合并'
                  ? !destination
                  : mode === '拆分'
                    ? !split.trim() || !selected.length || selected.length >= initial.length
                    : !name.trim() ||
                      (!original && !selected.length) ||
                      (original?.name === name.trim() &&
                        selected.length === initial.length &&
                        selected.every((id) => initial.includes(id)))
              }
            >
              预览{mode === '编辑' ? '变更' : mode}
            </button>
            {original && mode === '编辑' && (
              <div className="browse-list">
                <Row
                  icon={<EyeOff />}
                  onClick={() =>
                    setPreview({
                      label: '隐藏',
                      closeDetail: true,
                      changes: [{ before: original, after: { ...original, ids: initial, hidden: true } }],
                    })
                  }
                >
                  隐藏事件链
                </Row>
              </div>
            )}
          </>
        )}
      </div>
    </Sheet>
  )
}

function ChainPreviewNodes({
  entries,
  ids,
  heading,
  collapsed,
}: {
  entries: Entry[]
  ids: string[]
  heading: string
  collapsed?: boolean
}) {
  const items = entries.filter((entry) => ids.includes(entry.id))
  if (!items.length) return null
  const label = heading + ' · ' + items.length + ' 条'
  const list = (
    <ul className="browse-preview-list">
      {items.map((entry) => (
        <li key={entry.id}>
          <small>{browseDate(entry.date)}</small>
          <p>{entry.text}</p>
        </li>
      ))}
    </ul>
  )
  return collapsed ? (
    <details className="browse-disclosure">
      <summary>{label}</summary>
      {list}
    </details>
  ) : (
    <div>
      <h3>{label}</h3>
      {list}
    </div>
  )
}

function chainEvidence(chain: Chain, entry: Entry, nodes: Entry[]) {
  const peers = nodes.filter((item) => item.id !== entry.id)
  const objects = splitObjects(entry.object).filter((object) =>
    peers.some((peer) => splitObjects(peer.object).includes(object)),
  )
  const links = peers.filter((peer) => peer.source === entry.id || entry.source === peer.id)
  const lines = []
  if (objects.length) lines.push('相同对象：' + objects.join('、'))
  if (links.length) lines.push('关联续记 ' + links.length + ' 条')
  const group = /^offline:[01]:(.+)$/.exec(chain.id)?.[1]
  if (group && !chain.manual) {
    const place = group.match(/^(.+?(?:大道|路|街|巷|弄|小区))/)?.[1]
    if (place && entry.text.includes(place) && peers.some((peer) => peer.text.includes(place)))
      lines.push('共同地点：' + place)
  }
  const phase = isFactEntry(entry) ? milestone(entry) : ''
  if (lines.length && phase) lines.push(phase)
  return lines.length ? lines.join(' · ') : chain.manual ? '手动整理' : '已保存关联'
}

export function ThreadLayers({ layer }: { layer: Layer }) {
  const { entries, chains, push } = useApp()
  const [why, explain] = useState(false)
  const chain = chains.find((item) => item.id === layer.id)
  if (layer.page === 'manage')
    return <ChainEditor key={layer.id || layer.source || 'new'} chain={chain} layer={layer} />
  if (layer.page === 'digest') return <Digest key={layer.date} period={layer.date!} />
  if (!chain || chain.frozen || chain.hidden)
    return (
      <Sheet title="事件链">
        <Empty>内容已更新</Empty>
      </Sheet>
    )
  const items = entries.filter((entry) => !!entry.private === !!chain.private && chain.ids.includes(entry.id)).reverse()
  const cover = coverFor(chain, items)
  return (
    <Sheet
      detail
      title="事件链"
      right={
        <button className="link" onClick={() => push({ page: 'manage', id: chain.id })}>
          管理
        </button>
      }
    >
      <div className="stack">
        <div className={'chain-lead' + (cover ? ' cover' : '')}>
          <div aria-hidden className="hero-color" />
          <EditableReviewCover key={chain.id} kind="chain" target={chain.id} />
          <div>
            <h2>{chain.name}</h2>
            <small>
              {chain.private && <PrivateMark />}{items.length} 条记录{span(items) ? ' · ' + span(items) : ''}
            </small>
          </div>
        </div>
        <div className="detail-body stack">
          <div className="between">
            <button className="link" aria-expanded={why} onClick={() => explain(!why)}>
              {why ? '收起依据' : '为什么在一起？'}
            </button>
            <button
              className="soft"
              onClick={() => push({ page: 'write', source: items.at(-1)?.id, chain: chain.id })}
            >
              <PencilLine size={17} />
              续记
            </button>
          </div>
          {!items.length && <Empty>暂无记录</Empty>}
          <div className="chain-path">
            {why ? (
              items.map((entry) => (
                <section key={entry.id}>
                  <Feed items={[entry]} />
                  <p className="hint browse-evidence">{chainEvidence(chain, entry, items)}</p>
                </section>
              ))
            ) : (
              <Feed items={items} />
            )}
          </div>
        </div>
      </div>
    </Sheet>
  )
}

function WeekChart({ offset, setOffset }: { offset: number; setOffset: (days: number) => void }) {
  const { tab, entries, timelineDate: day, setTimelineDate: setDay } = useApp()
  const dates = Array.from({ length: 7 }, (_, i) => add(today, i + offset - 6))
  const counts = dates.map((d) => entries.filter((e) => e.date === d))
  const selectedIndex = dates.indexOf(day)
  const viewport = useRef<HTMLDivElement>(null)
  useDayStrip(viewport, dates[0] + day)
  const n = day ? counts[selectedIndex]?.length || 0 : counts.flat().length
  const spotName = day || dates[0]
  const label = day || (!offset ? '最近七天' : '这七天')
  const max = Math.max(1, ...counts.map((c) => c.length))

  // One snapshot per selection couples the direction, number and motif. A new
  // selection replaces the previous transition even during rapid tapping.
  const [intro, setIntro] = useState(true)
  const [frame, remember] = useState({
    offset,
    day,
    n,
    spotName,
    column: selectedIndex,
    amountFrom: n,
    spotFrom: spotName,
    direction: '',
    slide: false,
  })
  if (offset !== frame.offset || day !== frame.day || n !== frame.n || spotName !== frame.spotName) {
    const paging = offset !== frame.offset
    remember({
      offset,
      day,
      n,
      spotName,
      column: selectedIndex < 0 ? frame.column : selectedIndex,
      slide: !paging && !!frame.day && !!day,
      direction: paging ? (offset < frame.offset ? 'prev' : 'next') : '',
      amountFrom: frame.n,
      spotFrom: frame.spotName,
    })
    if (intro) setIntro(false)
  }
  if (tab !== '时间线' && (frame.amountFrom !== n || frame.spotFrom !== spotName || frame.direction))
    remember({ ...frame, amountFrom: n, spotFrom: spotName, direction: '' })
  const amountChanged = frame.amountFrom !== n
  const spotChanged = frame.spotFrom !== spotName
  const move = (d: number) => {
    setDay('')
    setOffset(offset + d)
  }

  return (
    <section className="rhythm wm-rhythm">
      <div className="between">
        <div>
          <span key={label} className="wm-caption">
            {label}
          </span>
          <h2 aria-live="polite" aria-atomic="true">
            <span
              className="wm-count"
              key={n}
              data-dir={amountChanged ? (n > frame.amountFrom ? 'up' : 'down') : undefined}
            >
              {amountChanged && (
                <span className="wm-count-prev" aria-hidden>
                  {frame.amountFrom}
                </span>
              )}
              <span className="wm-count-curr">{n}</span>
            </span>
            条记录
          </h2>
        </div>
        <div key={spotName} className="wm-spot-stage">
          {spotChanged && (
            <span className="wm-spot-prev">
              <SectionArt name="film" seed={frame.spotFrom} />
            </span>
          )}
          <span className="wm-spot-curr" data-swap={spotChanged || undefined}>
            <SectionArt name="film" seed={spotName} />
          </span>
        </div>
      </div>
      <div ref={viewport} className="wm-bars-viewport">
        <div
          key={offset}
          className="bars wm-bars"
          data-intro={intro || undefined}
          data-week-dir={frame.direction || undefined}
        >
          <span
            aria-hidden
            className="wm-selection"
            data-active={selectedIndex >= 0}
            data-move={frame.slide ? 'slide' : undefined}
            style={{ '--wm-sel': frame.column } as CSSProperties}
          >
            <span className="wm-selection-bg" />
          </span>
          {dates.map((d, i) => (
            <button
              aria-label={d + ' 共 ' + counts[i].length + ' 条'}
              key={d}
              aria-pressed={d === day}
              onClick={() => setDay(day === d ? '' : d)}
            >
              <span
                className="bar"
                style={
                  {
                    '--height': (counts[i].length / max) * 100 + '%',
                    '--wm-i': i,
                  } as CSSProperties
                }
              >
                <i
                  onAnimationEnd={
                    intro && i === dates.length - 1
                      ? (e) => {
                          if (e.animationName === 'wm-bar-grow') setIntro(false)
                        }
                      : undefined
                  }
                />
              </span>
              <small>{'日一二三四五六'[new Date(d + 'T12:00').getDay()]}</small>
              <b>{+d.slice(-2)}</b>
            </button>
          ))}
        </div>
      </div>
      <StripEdges strip={viewport} start="首日" end="末日" />
      <div className="between controls">
        <button aria-label="前七天" data-nav="prev" onClick={() => move(-7)}>
          <ChevronLeft size={17} />
        </button>
        <div className="wm-controls-center">
          {day ? (
            <button className="link wm-controls-action" onClick={() => setDay('')}>
              查看全部日期
            </button>
          ) : (
            <span key={offset} className="wm-range-label" data-dir={frame.direction || 'fade'}>
              {nice(dates[0]).slice(5)} — {nice(dates[6]).slice(5)}
            </span>
          )}
        </div>
        <button aria-label="后七天" data-nav="next" disabled={offset >= 0} onClick={() => move(7)}>
          <ChevronRight size={17} />
        </button>
      </div>
    </section>
  )
}

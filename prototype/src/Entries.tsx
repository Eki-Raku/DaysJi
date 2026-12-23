import { isNative } from './native'
import { inferFields } from './offlineRules'
import Spot, { kind } from './Spot'
import { useState, useEffect } from 'react'
import {
  Bell,
  CalendarDays,
  Camera,
  ChevronDown,
  Hash,
  Layers,
  LockKeyhole,
  LockKeyholeOpen,
  PencilLine,
  Star,
  Trash2,
  EyeOff,
  Eye,
  Plus,
} from 'lucide-react'
import { useApp, createEntry, nice, type Layer } from './store'
import { today, add } from './model'
import { Sheet, Row } from './ui'
import type { Entry, Unit } from './types'
import Ocr from './Ocr'

function infer(text: string, items: Entry[]) {
  const matched = items.find((e) => e.object && text.includes(e.object))
  if (matched) return { object: matched.object, tags: matched.tags }
  if (/净水器|滤芯/.test(text)) return { object: '河畔路厨房净水器', tags: ['维护', '净水器'] }
  if (/跑步|慢跑/.test(text)) return { object: '沿江跑步', tags: ['运动'] }
  if (/女儿/.test(text)) return { object: '女儿', tags: ['家庭', '成长'] }
  if (/搬家|新房|看房/.test(text)) return { object: '河畔路的家', tags: ['住房'] }
  if (/旅行|旅游|看海/.test(text)) return { object: '', tags: ['旅行'] }
  return { object: '', tags: [] }
}
function Write({ l }: { l: Layer }) {
  const { entries, chains, save, clear, pop, notify, push, ask, vault, pref, setDraft, setDate, tab } =
    useApp()
  const src = entries.find((e) => e.id === l.source)
  const editing = entries.find((e) => e.id === l.id)
  const [e, set] = useState<Entry>(
    () =>
      editing ||
      l.draft || {
        ...createEntry(l.date || today, vault),
        object: src?.object || '',
        action: src?.action || '',
        source: src?.id,
      },
  )
  const [extra, expand] = useState(!!src || !!editing)
  const [tags, setTags] = useState(e.tags.join('、'))
  const [chain, join] = useState(l.chain || '')
  const [remind, alarm] = useState(false)
  const [dirty, touch] = useState(false)
  useEffect(() => {
    if (isNative) return
    const hide = () => {
      if (document.hidden && e.private) {
        if (!editing) setDraft({ ...e, tags: tags.split(/[\s,#，、]+/).filter(Boolean) })
        clear()
      }
    }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [e, tags, editing, setDraft, clear])
  const patch = (o: Partial<Entry>) => {
    set({ ...e, ...o })
    touch(true)
  }
  const done = async () => {
    const text = e.text.trim()
    if (!text || !e.date) return
    const attrs = (isNative ? inferFields : infer)(text, !!e.private === vault ? entries : [])
    const next = {
      ...e,
      pending: e.date > today || /后来没|打算|可能要|计划下/.test(text),
      title: e.text === editing?.text ? e.title : undefined,
      text,
      tags: Array.from(new Set(tags.split(/[\s,#，、]+/).filter(Boolean))),
    }
    let link = chain
    if ((pref.ai || e.private) && !editing && !extra) {
      next.tags = attrs.tags
      next.object = attrs.object
      if (!isNative && !!e.private === vault && attrs.object)
        link =
          chains.find(
            (c) => !c.hidden && entries.some((a) => a.object === attrs.object && c.ids.includes(a.id)),
          )?.id || ''
    }
    const changed = !!e.private !== vault
    if (changed) next.source = undefined
    if (!(await save(next, l.chain ? link : link || undefined))) return
    if (tab === '今天' && next.date.length === 10 && !changed) setDate(next.date)
    clear()
    if (remind && !changed) push({ page: 'rule', source: e.id })
    else if (!changed && pref.ai && suggestion(next)) push({ page: 'entry', id: e.id })
    notify(changed ? '已保存到私密区' : editing ? '已更新记录' : '已保存到本机', changed ? undefined : e.id)
  }
  const leave = async () => {
    if (!dirty) {
      pop()
      return
    }
    if (editing) ask('放弃更改？', '原记录将保持不变。', '放弃更改', pop)
    else {
      if (!(await setDraft({ ...e, tags: tags.split(/[\s,#，、]+/).filter(Boolean) }))) return
      notify('已留作草稿')
      pop()
    }
  }
  const flip = () =>
    ask(
      e.private ? '转为普通草稿？' : '使用私密区？',
      isNative
        ? e.private
          ? '保存后将在本机普通区展示。'
          : '保存和保留草稿时将验证本人身份。私密记录只保存在这台设备，无法换机恢复。'
        : e.private
          ? '保存后将在普通区展示，数据将保留在本浏览器。'
          : '这是私密交互演示，不含加密。记录仅在本次页面打开期间保留，请勿填写真实隐私。',
      e.private ? '转为普通' : isNative ? '使用私密区' : '模拟解锁',
      () => {
        patch({ private: !e.private, source: undefined })
        join('')
        alarm(false)
      },
    )
  return (
    <Sheet
      title={editing ? '编辑记录' : src || chain ? '续记' : l.draft ? '继续草稿' : '记一条'}
      onClose={leave}
      right={
        <button className="link" disabled={!e.text.trim() || !e.date} onClick={done}>
          保存
        </button>
      }
    >
      <div className="stack composer" data-private-draft={e.private || undefined}>
        <div className="between">
          <label className="datebtn">
            <CalendarDays size={18} />
            {e.date === today ? '今天 · ' + today : e.date || '选择日期'}
            <ChevronDown size={16} />
            <input
              type="date"
              aria-label="发生日期"
              value={e.date.length === 10 ? e.date : ''}
              onChange={(ev) => patch({ date: ev.target.value })}
            />
          </label>
          {editing ? (
            <small>{vault ? '私密' : '普通'}</small>
          ) : (
            <button className="link" onClick={flip}>
              {e.private ? <LockKeyhole size={17} /> : <LockKeyholeOpen size={17} />}
              {e.private ? '私密' : '普通'}
            </button>
          )}
        </div>
        {e.date !== today && <div className="hint">将记录在 {e.date || '所选日期'}</div>}
        {chain && (
          <button className="pill" onClick={() => join('')}>
            加入「{chains.find((c) => c.id === chain)?.name}」 ×
          </button>
        )}
        <textarea
          data-focus
          placeholder="今天发生了什么？"
          rows={5}
          value={e.text}
          onChange={(ev) => patch({ text: ev.target.value })}
        />
        <div className="between tools">
          <button aria-pressed={!!e.important} onClick={() => patch({ important: !e.important })}>
            <Star fill={e.important ? 'currentColor' : 'none'} />
            重要
          </button>
          <button aria-pressed={extra} onClick={() => expand(!extra)}>
            <Hash />
            标签和对象
          </button>
          {!!e.private === vault && (
            <button aria-pressed={remind} onClick={() => alarm(!remind)}>
              <Bell />
              提醒
            </button>
          )}
        </div>
        {extra && (
          <>
            <label>
              标签
              <input
                value={tags}
                placeholder="用逗号分隔"
                onChange={(ev) => {
                  setTags(ev.target.value)
                  touch(true)
                }}
              />
            </label>
            <div className="fields">
              <label>
                对象
                <input
                  value={e.object}
                  onChange={(ev) => patch({ object: ev.target.value })}
                  placeholder="例如厨房净水器"
                />
              </label>
              <label>
                动作
                <input
                  value={e.action}
                  onChange={(ev) => patch({ action: ev.target.value })}
                  placeholder="例如换芯"
                />
              </label>
            </div>
          </>
        )}
        {remind && <p className="hint">保存原文后设置提醒日期和周期。</p>}
        {!editing && !vault && !e.private && (
          <Row
            icon={<Camera />}
            onClick={() => push({ page: 'ocr' })}
            detail={isNative ? '拍照或相册' : '样例'}
          >
            识别纸质笔记
          </Row>
        )}
        {!editing && (dirty || l.draft) && (
          <button
            className="link"
            onClick={() => {
              setDraft(undefined)
              pop()
            }}
          >
            放弃草稿
          </button>
        )}
      </div>
    </Sheet>
  )
}
export function suggestion(e: Entry) {
  const m = e.text.match(/(\d+|一|两|二|三|四|五|六|七|八|九|十)\s*(天|周|个月|年)后/)
  if (!m || e.date.length !== 10 || /没|取消|不再/.test(e.text)) return
  const n = Number(m[1]) || '〇一二三四五六七八九十'.indexOf(m[1].replace('两', '二'))
  if (n < 1 || n > 999) return
  const unit = m[2] as Unit
  return { unit, n, due: add(e.date, n, unit) }
}
function Detail({ e, memory }: { e: Entry; memory: boolean }) {
  const motif = memory ? 'camera' : kind(e)
  const { chains, plans, push, save, notify, ask, clear, update, vault, pref, entries, date } = useApp()
  const [ignored, ignore] = useState(false)
  const [deleting, showDelete] = useState(false)
  const attached = plans.filter((p) => p.source === e.id || p.completed?.includes(e.id))
  const associated = chains.filter((c) => !c.hidden && c.ids.includes(e.id))
  const parent = entries.find((a) => a.id === e.source)
  async function remove(cancel: boolean) {
    const ok = await update((d) => ({
      ...d,
      entries: d.entries.filter((x) => x.id !== e.id),
      chains: d.chains.map((c) => ({ ...c, ids: c.ids.filter((id) => id !== e.id) })),
      plans: d.plans
        .filter((p) => !cancel || !attached.includes(p))
        .map((p) => ({
          ...p,
          source: p.source === e.id ? undefined : p.source,
          completed: p.completed?.filter((id) => id !== e.id),
        })),
    }))
    if (!ok) return
    clear()
    notify('记录已删除')
  }
  const erase = () => showDelete(true)
  if (deleting)
    return (
      <Sheet title="删除记录？" onClose={() => showDelete(false)}>
        <div className="stack">
          <p>这条原文会从时间轴、事件链与回顾中移除，删除后无法撤销。</p>
          {attached.length > 0 && (
            <p className="hint">关联计划 · {attached.map((a) => a.title).join('、')}</p>
          )}
          <button className="primary" onClick={() => remove(false)}>
            {attached.length ? '删除记录，保留计划' : '删除记录'}
          </button>
          {!!attached.length && (
            <button className="danger" onClick={() => remove(true)}>
              删除并取消关联计划
            </button>
          )}
          <button className="soft" onClick={() => showDelete(false)}>
            返回详情
          </button>
        </div>
      </Sheet>
    )
  const suggest = pref.ai && !ignored && !attached.length && suggestion(e)
  return (
    <Sheet
      detail
      title="记录详情"
      right={
        <button className="link" onClick={() => push({ page: 'write', id: e.id })}>
          编辑
        </button>
      }
    >
      <div className="stack">
        <div className={memory ? 'receipt panorama' : 'receipt'}>
          <div aria-hidden className={'hero-color ' + motif} />
          {memory && <small className="hero-label">往年今日</small>}
          <Spot name={motif} />
          <h2>{e.title || e.text.split(/[，。；]/)[0].slice(0, 22)}</h2>
          {memory ? (
            <span className="hero-tags">{+date.slice(0, 4) - +e.date.slice(0, 4)} 年前的今天</span>
          ) : (
            e.tags.length > 0 && <span className="hero-tags">{e.tags.join(' · ')}</span>
          )}
        </div>
        <div className="detail-body stack">
          <div className="between">
            <small>
              {nice(e.date)}　{e.time} · {vault ? '私密' : '普通'}
            </small>
            <button
              className="icon"
              aria-label="标记重要"
              aria-pressed={!!e.important}
              onClick={() => save({ ...e, important: !e.important })}
            >
              <Star size={21} color="var(--gold)" fill={e.important ? 'var(--gold)' : 'none'} />
            </button>
          </div>
          <p className="original">{e.text}</p>
          <div className="tags">
            <small>{[e.object, e.action, ...(memory ? e.tags : [])].filter(Boolean).join(' · ')}</small>
          </div>
          <div className="actions">
            <button className="primary" onClick={() => push({ page: 'write', source: e.id })}>
              <PencilLine size={18} />
              续记
            </button>
            <button className="soft" onClick={() => push({ page: 'rule', source: e.id })}>
              <Bell size={18} />
              设置提醒
            </button>
          </div>
          {suggest && (
            <div className="note">
              <strong>AI 整理 · 提醒建议</strong>
              <p>
                {suggest.n} {suggest.unit}后 · {suggest.due}
              </p>
              <div className="between">
                <button className="link" onClick={() => ignore(true)}>
                  忽略
                </button>
                <button className="link" onClick={() => push({ page: 'rule', source: e.id })}>
                  设置提醒
                </button>
              </div>
            </div>
          )}
          <div>
            {parent && (
              <Row
                onClick={(event) => push({ page: 'entry', id: parent.id, origin: event.currentTarget })}
                detail={parent.date}
              >
                续记自
              </Row>
            )}
            {associated.map((c) => (
              <Row
                key={c.id}
                icon={<Layers />}
                detail="事件链"
                onClick={(event) => push({ page: 'chain', id: c.id, origin: event.currentTarget })}
              >
                {c.name}
              </Row>
            ))}
            {attached.map((p) => (
              <Row
                key={p.id}
                onClick={(event) => push({ page: 'plan', id: p.id, origin: event.currentTarget })}
                detail="计划"
              >
                {p.title}
              </Row>
            ))}
            <Row icon={<Plus />} onClick={() => push({ page: 'manage', source: e.id })}>
              加入事件链
            </Row>
            <Row
              icon={e.hidden ? <Eye /> : <EyeOff />}
              onClick={async () => {
                if (!(await save({ ...e, hidden: !e.hidden }))) return
                notify(e.hidden ? '已恢复回顾' : '不再回顾，原文和提醒仍保留')
              }}
            >
              {e.hidden ? '恢复回顾' : '不再回顾这条'}
            </Row>
            <Row
              icon={<LockKeyhole />}
              onClick={() =>
                ask(
                  vault ? '转为普通？' : '移入私密区？',
                  isNative
                    ? vault
                      ? '这条记录及其计划将转入普通区，原有私密关联不会带出。'
                      : '验证身份后，记录和关联计划移入本机私密区，解除原有事件链，取消系统通知。'
                    : vault
                      ? '这条记录将保存在浏览器普通区，原有私密关联不会带出。'
                      : '私密演示区仅保存在内存中，刷新即清空。关联计划一同移动，原有事件链将解除。',
                  vault ? '转为普通' : '移入私密区',
                  async () => {
                    if (!(await save({ ...e, private: !vault }))) return
                    clear()
                    notify(vault ? '已转为普通' : '已移入私密区')
                  },
                )
              }
            >
              {vault ? '转为普通' : '移入私密区'}
            </Row>
            <Row danger icon={<Trash2 />} onClick={erase}>
              删除记录
            </Row>
          </div>
        </div>
      </div>
    </Sheet>
  )
}
export function EntryLayers({ layer: l }: { layer: Layer }) {
  const { entries, save, pop, notify } = useApp()
  if (l.page === 'ocr')
    return (
      <Sheet title="校对纸质笔记">
        <Ocr
          entries={entries}
          onSave={async (e) => {
            if (!(await save(e))) throw new Error('保存未完成，请重试')
            notify('已保存这条')
          }}
          onClose={pop}
        />
      </Sheet>
    )
  if (l.page === 'write') return <Write l={l} />
  const e = entries.find((a) => a.id === l.id)
  return e ? (
    <Detail e={e} memory={!!l.origin?.matches('.peach')} />
  ) : (
    <Sheet title="记录详情">内容已更新</Sheet>
  )
}

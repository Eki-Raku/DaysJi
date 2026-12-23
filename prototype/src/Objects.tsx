import { useRef, useState } from 'react'
import { Check, Tags } from 'lucide-react'
import { splitObjects } from './planRules'
import { nice, useApp } from './store'
import type { Data } from './types'
import { Empty, Row, Segment, Sheet } from './ui'
import './browse.css'

type ObjectChange = {
  kind: 'entries' | 'plans'
  id: string
  object: string
  label: string
  detail: string
}

export function objectChanges(
  data: Pick<Data, 'entries' | 'plans'>,
  source: string,
  vault: boolean,
): ObjectChange[] {
  return [
    ...data.entries
      .filter((entry) => !!entry.private === vault && splitObjects(entry.object).includes(source))
      .map(
        (entry): ObjectChange => ({
          kind: 'entries',
          id: entry.id,
          object: entry.object,
          label: entry.text,
          detail: nice(entry.date),
        }),
      ),
    ...data.plans
      .filter((plan) => !!plan.private === vault && splitObjects(plan.object).includes(source))
      .map(
        (plan): ObjectChange => ({
          kind: 'plans',
          id: plan.id,
          object: plan.object,
          label: plan.title,
          detail: nice(plan.due),
        }),
      ),
  ]
}

const changeKey = ({ kind, id }: ObjectChange) => kind + '/' + id
const objectNames = ({ entries, plans }: Pick<Data, 'entries' | 'plans'>) =>
  [...new Set([...entries, ...plans].flatMap((item) => splitObjects(item.object)))].sort((a, b) =>
    a.localeCompare(b, 'zh'),
  )

type ObjectPreview = {
  source: string
  target: string
  mode: string
  rows: ObjectChange[]
  selected: string[]
}

export function applyObjectChanges(data: Data, preview: ObjectPreview, vault: boolean): Data {
  const { source, target, mode, rows, selected } = preview
  const current = objectChanges(data, source, vault)
  const names = objectNames({
    entries: data.entries.filter((item) => !!item.private === vault),
    plans: data.plans.filter((item) => !!item.private === vault),
  })
  const picked = new Set(selected)
  if (
    !target ||
    target === source ||
    splitObjects(target)[0] !== target ||
    names.includes(target) !== (mode === '合并') ||
    !picked.size ||
    picked.size !== selected.length ||
    (mode === '区分同名' ? picked.size >= current.length : picked.size !== current.length) ||
    selected.some((key) => !current.some((row) => changeKey(row) === key)) ||
    current.length !== rows.length ||
    current.some(
      (row) =>
        !rows.some(
          (previous) =>
            changeKey(previous) === changeKey(row) &&
            previous.object === row.object &&
            previous.label === row.label &&
            previous.detail === row.detail,
        ),
    )
  ) {
    throw Error('对象或引用已更新，请返回重新预览')
  }
  const replace = (value: string) =>
    [...new Set(splitObjects(value).map((name) => (name === source ? target : name)))].join('、')
  return {
    ...data,
    entries: data.entries.map((entry) =>
      !!entry.private === vault && picked.has('entries/' + entry.id)
        ? { ...entry, object: replace(entry.object) }
        : entry,
    ),
    plans: data.plans.map((plan) =>
      !!plan.private === vault && picked.has('plans/' + plan.id)
        ? { ...plan, object: replace(plan.object) }
        : plan,
    ),
  }
}

export function Objects() {
  const { entries, plans, vault, update, notify } = useApp()
  const [source, select] = useState('')
  const [target, setTarget] = useState('')
  const [mode, setMode] = useState('改名')
  const [selected, setSelected] = useState<string[]>([])
  const [preview, setPreview] = useState<ObjectPreview>()
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const names = objectNames({ entries, plans })
  const rows = objectChanges({ entries, plans }, source, vault)
  const next = target.trim()
  const splitting = mode === '区分同名'
  const picked = splitting ? rows.filter((row) => selected.includes(changeKey(row))) : rows
  const collision = mode !== '合并' && source !== next && names.includes(next)
  const valid =
    !!next &&
    next !== source &&
    splitObjects(next)[0] === next &&
    !collision &&
    (mode !== '合并' || names.includes(next)) &&
    picked.length > 0 &&
    (!splitting || picked.length < rows.length)

  function choose(name: string, operation = '改名') {
    select(name)
    setMode(operation)
    setTarget('')
    setSelected([])
    setPreview(undefined)
  }

  async function confirm() {
    if (!preview || saving.current) return
    saving.current = true
    setBusy(true)
    try {
      if (await update((data) => applyObjectChanges(data, preview, vault))) {
        choose('')
        notify('已更新对象')
      }
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return (
    <Sheet title="管理对象">
      <div className="stack">
        <p className="hint">{vault ? '私密区对象' : '普通区对象'}</p>
        {!source ? (
          names.length ? (
            names.map((name) => {
              const references = objectChanges({ entries, plans }, name, vault)
              const count = references.filter((row) => row.kind === 'entries').length
              return (
                <Row
                  key={name}
                  icon={<Tags size={18} />}
                  detail={count + ' 条记录 · ' + (references.length - count) + ' 个计划'}
                  onClick={() => choose(name)}
                >
                  {name}
                </Row>
              )
            })
          ) : (
            <Empty>还没有记录过对象</Empty>
          )
        ) : preview ? (
          <>
            <h3>{preview.mode === '区分同名' ? '拆分对象' : preview.mode}预览</h3>
            <p className="note">
              「{preview.source}」→「{preview.target}」
            </p>
            <ObjectRows rows={preview.rows.filter((row) => preview.selected.includes(changeKey(row)))} />
            {preview.mode === '区分同名' && (
              <details className="browse-disclosure">
                <summary>保留原对象的 {preview.rows.length - preview.selected.length} 项</summary>
                <ObjectRows rows={preview.rows.filter((row) => !preview.selected.includes(changeKey(row)))} />
              </details>
            )}
            <div className="actions">
              <button className="soft" disabled={busy} onClick={() => setPreview(undefined)}>
                返回调整
              </button>
              <button className="primary" disabled={busy} onClick={() => void confirm()}>
                确认{preview.mode === '区分同名' ? '拆分' : preview.mode}
              </button>
            </div>
          </>
        ) : (
          <>
            <button className="link" onClick={() => choose('')}>
              全部对象
            </button>
            <h3>{source}</h3>
            <Segment
              items={['改名', '区分同名', '合并']}
              value={mode}
              onChange={(operation) => choose(source, operation)}
            />
            {mode === '合并' ? (
              <label>
                合入对象
                <select value={target} onChange={(event) => setTarget(event.target.value)}>
                  <option value="">选择要合并到的对象</option>
                  {names
                    .filter((name) => name !== source)
                    .map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                </select>
              </label>
            ) : (
              <label>
                {splitting ? '区分后的对象名' : '新名称'}
                <input
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                  placeholder={splitting ? source + '（填写地点或所属）' : source}
                />
              </label>
            )}
            {collision && <p role="status">已有同名对象，请选择「合并」或换个名称。</p>}
            <p className="hint">
              {splitting
                ? '勾选同属一个对象的记录和计划，其余保留原名称。'
                : '关联的记录和计划会同步改名，原文和提醒不变。'}
            </p>
            <ObjectRows
              rows={rows}
              selected={splitting ? selected : undefined}
              onSelect={(key) =>
                setSelected((previous) =>
                  previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key],
                )
              }
            />
            <button
              className="primary"
              disabled={!valid}
              onClick={() =>
                setPreview({
                  source,
                  target: next,
                  mode,
                  rows,
                  selected: picked.map(changeKey),
                })
              }
            >
              预览 {picked.length} 项变更
            </button>
          </>
        )}
      </div>
    </Sheet>
  )
}

function ObjectRows({
  rows,
  selected,
  onSelect,
}: {
  rows: ObjectChange[]
  selected?: string[]
  onSelect?: (key: string) => void
}) {
  return (
    <div className="stack">
      {(['entries', 'plans'] as const).map((kind) => {
        const items = rows.filter((row) => row.kind === kind)
        return (
          <section key={kind}>
            <h3>
              {kind === 'entries' ? '记录' : '计划'} · {items.length}
            </h3>
            {items.map((row) => {
              const key = changeKey(row)
              const label = (
                <span>
                  <small>{row.detail}</small>
                  {row.label}
                </span>
              )
              return selected ? (
                <button
                  className="row pick"
                  key={key}
                  aria-pressed={selected.includes(key)}
                  onClick={() => onSelect?.(key)}
                >
                  <i>{selected.includes(key) && <Check size={15} />}</i>
                  {label}
                </button>
              ) : (
                <div className="row pick browse-preview-row" key={key}>
                  {label}
                </div>
              )
            })}
          </section>
        )
      })}
    </div>
  )
}

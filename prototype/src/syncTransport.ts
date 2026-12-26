import { isOrdinaryRow, keyOf, type Change, type Response, type Row } from './replica.ts'

type Cursor = Pick<Row, 'kind' | 'id'>
type Page = Response & { snapshot: string; next: Cursor | null; delta: boolean; restart?: boolean }
type Send = (body: object) => Promise<Page>
const encoder = new TextEncoder()
// Both JSONSerialization and JSONObject can escape slashes. Reserve space
// for the envelope, page token and platform-specific quoting.
const limit = 7 * 1024 * 1024
export function nextBatch(changes: Change[]) {
  let bytes = 0
  const batch: Change[] = []
  for (const change of changes) {
    if (batch.length >= 1000) break
    bytes += encoder.encode(JSON.stringify(change).replaceAll('/', '\\/')).length + 1
    if (bytes > limit) {
      if (!batch.length) throw Error('单条记录过大，请先缩短内容再同步')
      break
    }
    batch.push(change)
  }
  return batch
}

// Cache only within one sync. A receipt can extend the previous view only
// when the server checked its exact snapshot inside the write transaction.
export function syncTransport(paged: boolean, send: Send) {
  let previous: { snapshot: string; rows: Map<string, Row> } | undefined
  return async (changes?: Change[]): Promise<Response> => {
    if (changes?.some((change) => !isOrdinaryRow(change))) throw Error('同步请求包含不支持的资料')
    if (changes && nextBatch(changes).length !== changes.length)
      throw Error('此次转换关联过多，请先分批处理，云端普通记录尚未撤下')
    const body = changes ? { changes } : {}
    if (!paged) {
      const response = await send(body)
      return { items: response.items.filter(isOrdinaryRow), conflicts: response.conflicts.filter(isOrdinaryRow) }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const prior = !attempt && changes?.length ? previous : undefined
      let page = await send({ ...body, page: prior ? { snapshot: prior.snapshot } : {} })
      const { snapshot, conflicts, delta } = page
      const invalid = () => Error('同步快照不完整，请重新同步')
      if (!/^[a-f0-9]{32}$/.test(snapshot) || typeof delta !== 'boolean' ||
          (delta && (!prior || page.next || conflicts.length)) || !conflicts.every(isOrdinaryRow)) throw invalid()
      const rows = new Map(delta ? prior!.rows : [])
      const received = new Set<string>()
      while (true) {
        if (page.snapshot !== snapshot || page.delta !== delta) throw invalid()
        for (const row of page.items) {
          const key = keyOf(row)
          if (!isOrdinaryRow(row) || !row.id || received.has(key)) throw invalid()
          rows.set(key, row)
          received.add(key)
        }
        if (page.next === null) {
          if (delta && changes?.some((change) => !received.has(keyOf(change)))) throw invalid()
          previous = { snapshot, rows }
          return { items: [...rows.values()], conflicts }
        }
        const last = page.items.at(-1)
        if (!page.next || !last || keyOf(page.next) !== keyOf(last)) throw invalid()
        page = await send({ page: { snapshot, after: page.next } })
        if (page.restart) break
        if (page.conflicts.length) throw invalid()
      }
      // Reusing the same operation IDs is safe even if page one committed.
    }
    throw Error('另一台设备正在更新，请稍后重新同步')
  }
}

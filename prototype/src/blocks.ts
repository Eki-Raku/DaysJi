// A partition is the concatenation of its UTF-8 JSON fragments. Only the
// encrypted native manifest assigns file names. References are relative to
// one revision and one partition, never arbitrary paths supplied by the web.
export type Block = string | number
const encodings = new WeakMap<object, string>()
function encode(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value)
  const cached = encodings.get(value)
  if (cached !== undefined) return cached
  const text = JSON.stringify(value)
  encodings.set(value, text)
  return text
}

// Content-defined boundaries keep both prepend and append inexpensive.
// A change to one entry does not shift all subsequent blocks.
function boundary(id: string) {
  let hash = 2166136261
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619)
  return (hash & 63) === 0
}

export function splitBook(book: object) {
  const parts: string[] = []
  let buffer = ''
  function flush() {
    if (buffer) parts.push(buffer)
    buffer = ''
  }
  type Task = { value: unknown; field: string } | string
  const stack: Task[] = [{ value: book, field: '' }]
  while (stack.length) {
    const task = stack.pop()!
    if (typeof task === 'string') {
      buffer += task
      continue
    }
    const { value, field } = task
    if (!value || typeof value !== 'object') {
      buffer += encode(value)
      continue
    }
    if (Array.isArray(value)) {
      buffer += '['
      let count = 0
      value.forEach((row, i) => {
        if (i) buffer += ','
        buffer += encode(row) ?? 'null'
        if (++count >= 256 || buffer.length >= 262144 || (typeof row?.id === 'string' && boundary(row.id))) {
          flush()
          count = 0
        }
      })
      buffer += ']'
      continue
    }
    const entries = Object.entries(value).filter(([, item]) => item !== undefined)
    buffer += '{'
    if (field === 'versions') {
      entries.forEach(([key, item], i) => {
        buffer += (i ? ',' : '') + JSON.stringify(key) + ':' + encode(item)
        if (boundary(key) || buffer.length >= 262144) flush()
      })
      buffer += '}'
    } else {
      stack.push('}')
      for (let i = entries.length - 1; i >= 0; i--) {
        const [key, item] = entries[i]
        stack.push({ value: item, field: key }, (i ? ',' : '') + JSON.stringify(key) + ':')
      }
    }
  }
  flush()
  return parts
}

export function reuseBlocks(next: string[], previous: string[]): Block[] {
  const positions = new Map(previous.map((value, index) => [value, index]))
  return next.map((value) => positions.get(value) ?? value)
}

export function restoreBook(text: string | null, parts?: string[]) {
  if (parts === undefined) return text
  if (!parts.length || parts.some((part) => typeof part !== 'string' || !part))
    throw Error('本机记录分块不完整')
  return parts.join('')
}

// Both About and the update prompt show only the short user-facing section.
// Older releases can be plain text or have several paragraphs per bullet.
export function releaseSummary(body = '') {
  const text = body.replace(/\r\n?/g, '\n').trim()
  const section = (text.split(/^## 这次更新[ \t]*$/m)[1] ?? text).split(/^## /m)[0]
  const items = section.split('\n')
    .map((line) => line.trim().replace(/^[-*·•]\s*/, ''))
    .filter(Boolean)
    .slice(0, 2)
    .map((line) => {
      const sentence = line.match(/^.*?[。！？]/)?.[0] ?? line
      const chars = Array.from(sentence)
      return '· ' + (chars.length > 24 ? chars.slice(0, 23).join('') + '…' : sentence)
    })
  return items.join('\n') || '此版本未提供更新说明。'
}

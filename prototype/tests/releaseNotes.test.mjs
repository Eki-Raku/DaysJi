import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { releaseSummary } from '../src/releaseNotes.ts'

test('发布简介与关于页共用短句，不夹带安装和许可', async () => {
  const notes = (await readFile(new URL('../../releases/notes.md', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n')
  const section = notes.split('## 这次更新')[1].split('## 安装')[0].trim()
  const lines = section.split('\n')
  assert.ok(lines.length >= 1 && lines.length <= 2)
  for (const line of lines) assert.match(line, /^- [^。！？]{1,23}。$/u)
  assert.equal(releaseSummary(notes), section.replace(/^- /gm, '· '))
  assert.match(notes, /## 许可/)
})

test('历史长说明只取前两条的首句，兼容纯文本及空说明', () => {
  const body = '介绍\r\n## 这次更新\r\n- 优化语音转文字功能。后续说明。\r\n' +
    '- 引入端侧语音识别模型。\r\n- 其他。\r\n## 安装\r\n安装说明。'
  assert.equal(releaseSummary(body), '· 优化语音转文字功能。\n· 引入端侧语音识别模型。')
  assert.equal(releaseSummary('· 优化下载体验。'), '· 优化下载体验。')
  assert.equal(releaseSummary('长'.repeat(30)), '· ' + '长'.repeat(23) + '…')
  assert.equal(releaseSummary('## 这次更新\n\n## 安装\n下载。'), '此版本未提供更新说明。')
  assert.equal(releaseSummary(), '此版本未提供更新说明。')
})

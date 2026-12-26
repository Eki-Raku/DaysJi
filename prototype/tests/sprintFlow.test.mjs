import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { test } from 'node:test'

test('跨模块验收覆盖合并、周期、事实判断、通知、转区和 AI 录入日', async t => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./sprintChecks.mjs', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'browser',
  })
  const { sprintChecks } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))
  try {
    for (const name of await sprintChecks()) t.diagnostic(name)
  } catch (error) {
    throw new Error(error.message)
  }
})

import { readFile, writeFile } from 'node:fs/promises'
const text = (path) => readFile('dist/' + path, 'utf8')
let html = await text('index.html')
const script = await text(html.match(/src="\.\/(assets\/[^"]+.js)"/)[1])
const css = await text(html.match(/href="\.\/(assets\/[^"]+.css)"/)[1])
const art = (await readFile('dist/objects.png')).toString('base64')
html = html
  .replace(/<script [^>]+><\/script>/, '')
  .replace(
    /<link rel="stylesheet"[^>]+>/,
    () =>
      '<style>' +
      css.replace(
        /url\(["']?(\.\.\/|\.\/|\/)?objects\.png["']?\)/g,
        'url(data:image/png;base64,' + art + ')',
      ) +
      '</style>',
  )
  .replace(
    '</body>',
    () => '<script type="module">' + script.replaceAll('</script>', '<\\/script>') + '</script></body>',
  )
if (!html.includes(art)) throw Error('Missing embedded artwork')
await writeFile('dist/大世记.html', html)

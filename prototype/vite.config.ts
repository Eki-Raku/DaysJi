import { defineConfig } from 'vite'
import { unlink } from 'node:fs/promises'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react(), {
    name: 'remove-packed-page',
    apply: 'build',
    // Node 24.11 on Windows can abort during recursive rmSync of this
    // non-ASCII file. Unlink only our generated page before Vite cleans dist.
    async buildStart() {
      if (process.platform !== 'win32') return
      try {
        await unlink(new URL('./dist/大世记.html', import.meta.url))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    },
  }],
  define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version) },
  base: './',
})

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { defineConfig, loadEnv, type Plugin } from 'vite'

// Serve the hosting headers from `npm run preview` too, so CSP problems show up before deploying.
const rules = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8').replaceAll('\r', '').split('\n\n')[0]!
const headers = Object.fromEntries(
  rules.split('\n').slice(1).map((line) => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]),
)

/** Lists the built files in the service worker, so the editor opens offline and notices new versions. */
const serviceWorker: Plugin = {
  name: 'service-worker',
  apply: 'build',
  generateBundle(_, bundle) {
    const files = ['/', '/manifest.webmanifest', '/icon.svg', '/worklets/mix.js', ...Object.keys(bundle).filter((f) => !/\.(wasm|html)$/.test(f)).map((f) => `/${f}`)]
    const text = readFileSync(new URL('./sw.js', import.meta.url), 'utf8')
    const mixer = readFileSync(new URL('./public/worklets/mix.js', import.meta.url), 'utf8')
    const version = createHash('sha256').update(files.join() + text + mixer).digest('hex').slice(0, 12)
    this.emitFile({ type: 'asset', fileName: 'sw.js', source: text.replace('__FILES__', JSON.stringify(files)).replace('__VERSION__', version) })
  },
}

/**
 * Offers the sounds of a folder on this computer to the development server, so they need no adding by hand.
 * Set LOCAL_SOUNDS in `.env.local`. Only `npm run dev` has this: such sounds may not be passed on, so they must never be built.
 */
const localSounds: Plugin = {
  name: 'local-sounds',
  apply: 'serve',
  configureServer(server) {
    const folder = loadEnv('development', import.meta.dirname, 'LOCAL_').LOCAL_SOUNDS
    server.middlewares.use('/local-sounds/', (request, response) => {
      const name = decodeURIComponent((request.url ?? '/').slice(1).split('?')[0]!)
      try {
        const files = folder ? readdirSync(folder, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name) : []
        if (!name) {
          response.setHeader('Content-Type', 'application/json')
          response.end(JSON.stringify(files.map((f) => { const { size, mtimeMs } = statSync(join(folder!, f)); return { name: f, size, changed: mtimeMs } })))
        } else if (files.includes(name)) response.end(readFileSync(join(folder!, name)))
        else { response.statusCode = 404; response.end() }
      } catch { response.statusCode = 500; response.end() }
    })
  },
}

export default defineConfig({
  plugins: [react(), serviceWorker, localSounds],
  worker: { format: 'es' },
  // The default WebGPU build of the speech runtime is over the host's 25 MiB limit per file. This one isn't.
  resolve: { alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/jspi' } },
  optimizeDeps: { exclude: ['@huggingface/transformers', 'onnxruntime-web'] },
  build: { target: 'es2023' },
  preview: { headers },
})

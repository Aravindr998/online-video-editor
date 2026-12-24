import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'
import { defineConfig, type Plugin } from 'vite'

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

export default defineConfig({
  plugins: [react(), serviceWorker],
  worker: { format: 'es' },
  // The default WebGPU build of the speech runtime is over the host's 25 MiB limit per file. This one isn't.
  resolve: { alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/jspi' } },
  optimizeDeps: { exclude: ['@huggingface/transformers', 'onnxruntime-web'] },
  build: { target: 'es2023' },
  preview: { headers },
})

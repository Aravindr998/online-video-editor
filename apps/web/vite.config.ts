import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Serve the hosting headers from `npm run preview` too, so CSP problems show up before deploying.
const rules = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8').replaceAll('\r', '').split('\n\n')[0]!
const headers = Object.fromEntries(
  rules.split('\n').slice(1).map((line) => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]),
)

export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  // The default WebGPU build of the speech runtime is over the host's 25 MiB limit per file. This one isn't.
  resolve: { alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/jspi' } },
  optimizeDeps: { exclude: ['@huggingface/transformers', 'onnxruntime-web'] },
  build: { target: 'es2023' },
  preview: { headers },
})

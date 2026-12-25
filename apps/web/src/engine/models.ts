import { env } from '@huggingface/transformers'
import wasmMjs from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.mjs?url'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.wasm?url'

/** Shared by the workers that run models. Files come from huggingface.co once and stay in the browser's cache. */
const absolute = (url: string) => new URL(url, self.location.origin).href
env.allowLocalModels = false
env.useWasmCache = false
env.backends.onnx.wasm!.wasmPaths = { mjs: absolute(wasmMjs), wasm: absolute(wasm) }

export function checkSupport(what: string) {
  if (!('Suspending' in WebAssembly)) throw new Error(`${what} needs Chrome or Edge 137 or newer.`)
}
export const hasGpu = async () => 'gpu' in navigator && !!(await (navigator as any).gpu.requestAdapter().catch(() => null))

/** Joins the progress of all files of a model into one number. */
export function downloadProgress(report: (done: number) => void) {
  const files = new Map<string, { loaded: number; total: number }>()
  return (p: any) => {
    if (p.status !== 'progress' || !p.total) return
    files.set(p.file, p)
    const all = [...files.values()]
    report(all.reduce((n, f) => n + f.loaded, 0) / all.reduce((n, f) => n + f.total, 0))
  }
}

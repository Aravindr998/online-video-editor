import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import wasmMjs from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.mjs?url'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.jspi.wasm?url'
import type { Word } from '@editor/core'

export type TranscribeRequest = { model: string; language: string | null; samples: Float32Array; offsetUs: number }
export type TranscribeEvent =
  | { type: 'loading'; done: number }
  | { type: 'listening' }
  | { type: 'done'; words: Word[] }
  | { type: 'error'; message: string }

const post = (event: TranscribeEvent) => self.postMessage(event)
const absolute = (url: string) => new URL(url, self.location.origin).href
env.allowLocalModels = false
env.useWasmCache = false
env.backends.onnx.wasm!.wasmPaths = { mjs: absolute(wasmMjs), wasm: absolute(wasm) }

let loaded: { model: string; run: Promise<AutomaticSpeechRecognitionPipeline> } | undefined

function load(model: string) {
  if (loaded?.model === model) return loaded.run
  const files = new Map<string, { loaded: number; total: number }>()
  const run = (async () => {
    const gpu = 'gpu' in navigator && !!(await (navigator as any).gpu.requestAdapter().catch(() => null))
    return pipeline('automatic-speech-recognition', model, {
      device: gpu ? 'webgpu' : 'wasm',
      dtype: gpu ? { encoder_model: model.includes('turbo') ? 'q4' : 'fp32', decoder_model_merged: 'q4' } : 'q8',
      progress_callback: (p: any) => {
        if (p.status !== 'progress' || !p.total) return
        files.set(p.file, p)
        const all = [...files.values()]
        post({ type: 'loading', done: all.reduce((n, f) => n + f.loaded, 0) / all.reduce((n, f) => n + f.total, 0) })
      },
    }) as Promise<AutomaticSpeechRecognitionPipeline>
  })()
  loaded = { model, run }
  run.catch(() => { loaded = undefined })
  return run
}

self.onmessage = async ({ data: { model, language, samples, offsetUs } }: MessageEvent<TranscribeRequest>) => {
  try {
    if (!('Suspending' in WebAssembly)) throw new Error('Transcription needs Chrome or Edge 137 or newer.')
    const run = await load(model)
    post({ type: 'listening' })
    const result = await run(samples, {
      return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5, task: 'transcribe', ...(language && { language }),
    } as any) as { chunks?: { text: string; timestamp: [number, number | null] }[] }
    const end = samples.length / 16_000
    const words: Word[] = []
    for (const { text, timestamp: [from, to] } of result.chunks ?? []) {
      const clean = text.trim()
      if (!clean || from === null || from >= end) continue
      // Whisper invents bracketed notes such as [Music] when nobody speaks.
      if (/^[[(♪].*|.*[\])♪]$/.test(clean)) continue
      const startUs = Math.round(offsetUs + from * 1e6)
      const endUs = Math.round(offsetUs + Math.min(end, to ?? from + 0.4) * 1e6)
      words.push({ text: clean, startUs, endUs: Math.max(startUs + 40_000, endUs) })
    }
    post({ type: 'done', words })
  } catch (error) { post({ type: 'error', message: error instanceof Error ? error.message : String(error) }) }
}

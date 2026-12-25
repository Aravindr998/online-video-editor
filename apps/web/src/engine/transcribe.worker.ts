import { pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers'
import type { Word } from '@editor/core'
import { checkSupport, downloadProgress, hasGpu } from './models.ts'

export type TranscribeRequest = { model: string; language: string | null; samples: Float32Array; offsetUs: number }
export type TranscribeEvent =
  | { type: 'loading'; done: number }
  | { type: 'listening' }
  | { type: 'done'; words: Word[] }
  | { type: 'error'; message: string }

const post = (event: TranscribeEvent) => self.postMessage(event)

let loaded: { model: string; run: Promise<AutomaticSpeechRecognitionPipeline> } | undefined

function load(model: string) {
  if (loaded?.model === model) return loaded.run
  const run = (async () => {
    const gpu = await hasGpu()
    return pipeline('automatic-speech-recognition', model, {
      device: gpu ? 'webgpu' : 'wasm',
      dtype: gpu ? { encoder_model: model.includes('turbo') ? 'q4' : 'fp32', decoder_model_merged: 'q4' } : 'q8',
      progress_callback: downloadProgress((done) => post({ type: 'loading', done })),
    }) as Promise<AutomaticSpeechRecognitionPipeline>
  })()
  loaded = { model, run }
  run.catch(() => { loaded = undefined })
  return run
}

self.onmessage = async ({ data: { model, language, samples, offsetUs } }: MessageEvent<TranscribeRequest>) => {
  try {
    checkSupport('Transcription')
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

import { AutoFeatureExtractor, AutoModelForAudioClassification } from '@huggingface/transformers'
import { checkSupport, downloadProgress, hasGpu } from './models.ts'

export type LaughterEvent = { type: 'loading'; done: number } | { type: 'done'; chance: number } | { type: 'error'; message: string }
const post = (event: LaughterEvent) => self.postMessage(event)

/** Recognises 527 everyday sounds. */
const MODEL = 'onnx-community/ast-finetuned-audioset-10-10-0.4593-ONNX'
const LAUGHING = /^(laughter|giggle|snicker|belly laugh|chuckle, chortle)$/i

const load = async () => {
  checkSupport('Finding laughter')
  const progress_callback = downloadProgress((done) => post({ type: 'loading', done }))
  const [extract, model] = await Promise.all([
    AutoFeatureExtractor.from_pretrained(MODEL, { progress_callback }),
    AutoModelForAudioClassification.from_pretrained(MODEL, { device: (await hasGpu()) ? 'webgpu' : 'wasm', dtype: 'q4', progress_callback }),
  ])
  const names = (model.config as any).id2label as Record<string, string>
  return { extract, model, ids: Object.keys(names).filter((id) => LAUGHING.test(names[id]!)).map(Number) }
}
let loaded: ReturnType<typeof load> | undefined

/** Takes a few seconds of sound at 16 kHz and tells how likely someone laughs in it. */
self.onmessage = async ({ data }: MessageEvent<Float32Array>) => {
  try {
    const { extract, model, ids } = await (loaded ??= load())
    const { logits } = await model(await extract(data))
    // Several sounds can happen at once, so each has its own chance.
    post({ type: 'done', chance: Math.max(...ids.map((id) => 1 / (1 + Math.exp(-logits.data[id])))) })
  } catch (error) { post({ type: 'error', message: error instanceof Error ? error.message : String(error) }) }
}

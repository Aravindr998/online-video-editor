import type { Word } from '@editor/core'
import type { AnalyzeEvent } from './analyze.worker.ts'
import { openInput } from './decode.ts'
import { getFile } from './media.ts'
import { decodeStretch } from './mix.ts'
import { loadItem, saveItem } from './storage.ts'
import type { TranscribeEvent, TranscribeRequest } from './transcribe.worker.ts'

/** Runs only in this browser. The models are downloaded once from huggingface.co and then cached. */
export const MODELS = [
  { id: 'onnx-community/whisper-small_timestamped', name: 'Balanced', megabytes: 590 },
  { id: 'onnx-community/whisper-base_timestamped', name: 'Fast, English', megabytes: 205 },
  { id: 'onnx-community/whisper-large-v3-turbo_timestamped', name: 'Best, needs a good graphics card', megabytes: 760 },
]
export const LANGUAGES = [
  { id: 'ml', name: 'Malayalam' }, { id: 'en', name: 'English' }, { id: 'ta', name: 'Tamil' }, { id: 'hi', name: 'Hindi' }, { id: '', name: 'Detect' },
]

const levels = new Map<string, Float32Array>()
export const knownLevels = (assetId: string) => levels.get(assetId)

/** Loudness over the whole recording. Kept in browser storage, so each recording is analysed once. */
export async function analyzeLevels(assetId: string, seconds: number, onProgress: (done: number) => void, signal: AbortSignal): Promise<Float32Array> {
  const known = levels.get(assetId)
  if (known) return known
  const key = `levels-${assetId}`
  const stored = await loadItem(key).catch(() => undefined)
  if (stored) {
    const values = new Float32Array(await stored.arrayBuffer())
    levels.set(assetId, values)
    return values
  }
  const worker = new Worker(new URL('./analyze.worker.ts', import.meta.url), { type: 'module' })
  try {
    const result = await new Promise<Float32Array<ArrayBuffer>>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Canceled', 'AbortError')))
      worker.onerror = (e) => reject(new Error(e.message))
      worker.onmessage = ({ data }: MessageEvent<AnalyzeEvent>) => {
        if (data.type === 'progress') onProgress(data.done)
        else if (data.type === 'done') resolve(data.levels)
        else reject(new Error(data.message))
      }
      worker.postMessage({ file: getFile(assetId), seconds })
    })
    levels.set(assetId, result)
    await saveItem(key, new Blob([result])).catch(() => {})
    return result
  } finally { worker.terminate() }
}

/** Loudness of just one stretch, without going through the whole recording. */
export async function stretchLevels(assetId: string, fromUs: number, toUs: number, step: number): Promise<Float32Array> {
  using input = openInput(getFile(assetId))
  const track = await input.getPrimaryAudioTrack()
  const result = new Float32Array(Math.ceil(toUs / 1e6 / step))
  if (!track) return result
  const first = Math.floor(fromUs / 1e6 / step)
  const buffer = await decodeStretch(track, first * step, toUs / 1e6)
  const data = buffer.getChannelData(0)
  const size = Math.round(buffer.sampleRate * step)
  for (let i = first; i < result.length; i++) {
    const part = data.subarray((i - first) * size, (i - first + 1) * size)
    result[i] = Math.sqrt(part.reduce((n, v) => n + v * v, 0) / Math.max(1, part.length))
  }
  return result
}

let worker: Worker | undefined

/** Long recordings go through in parts, so progress shows and memory stays small. */
const PART_SECONDS = 120

export async function transcribe(
  assetId: string, fromUs: number, toUs: number, model: string, language: string,
  onProgress: (text: string, done: number) => void, onWords: (words: Word[], fromUs: number, toUs: number) => void, signal: AbortSignal,
) {
  using input = openInput(getFile(assetId))
  const track = await input.getPrimaryAudioTrack()
  if (!track) throw new Error('This recording has no sound to transcribe.')
  worker ??= new Worker(new URL('./transcribe.worker.ts', import.meta.url), { type: 'module' })
  const current = worker
  for (let from = fromUs; from < toUs; from += PART_SECONDS * 1e6) {
    signal.throwIfAborted()
    const to = Math.min(toUs, from + PART_SECONDS * 1e6)
    const buffer = await decodeStretch(track, from / 1e6, to / 1e6)
    const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(buffer.duration * 16_000)), 16_000)
    const node = new AudioBufferSourceNode(context, { buffer })
    node.connect(context.destination)
    node.start()
    const samples = (await context.startRendering()).getChannelData(0)
    const words = await new Promise<Word[]>((resolve, reject) => {
      const stop = () => {
        // The model can't be interrupted, so end the worker. The download stays cached.
        current.terminate()
        worker = undefined
        reject(new DOMException('Canceled', 'AbortError'))
      }
      signal.addEventListener('abort', stop, { once: true })
      current.onerror = (e) => { worker = undefined; reject(new Error(e.message || 'Transcription stopped unexpectedly.')) }
      current.onmessage = ({ data }: MessageEvent<TranscribeEvent>) => {
        if (data.type === 'loading') onProgress('Downloading the speech model (first time only)', data.done)
        if (data.type === 'listening') onProgress('Transcribing', (from - fromUs) / (toUs - fromUs))
        if (data.type === 'done') { signal.removeEventListener('abort', stop); resolve(data.words) }
        if (data.type === 'error') { signal.removeEventListener('abort', stop); reject(new Error(data.message)) }
      }
      current.postMessage({ model, language: language || null, samples, offsetUs: from } satisfies TranscribeRequest)
    })
    onWords(words, from, to)
  }
}

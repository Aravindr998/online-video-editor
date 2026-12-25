import type { Word } from '@editor/core'
import { LEVEL_SECONDS } from '@editor/core'
import type { InputAudioTrack } from 'mediabunny'
import type { AnalyzeEvent, AnalyzeRequest } from './analyze.worker.ts'
import { openInput } from './decode.ts'
import type { LaughterEvent } from './laughter.worker.ts'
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

/** Works something out about a whole recording, once: the result is kept in browser storage. */
async function once(key: string, work: () => Promise<Float32Array<ArrayBuffer>>): Promise<Float32Array> {
  const stored = await loadItem(key).catch(() => undefined)
  if (stored) return new Float32Array(await stored.arrayBuffer())
  const result = await work()
  await saveItem(key, new Blob([result])).catch(() => {})
  return result
}

/** Loudness over the whole recording. */
export async function analyzeLevels(assetId: string, seconds: number, onProgress: (done: number) => void, signal: AbortSignal): Promise<Float32Array> {
  const known = levels.get(assetId) ?? await once(`levels-${assetId}`, () => analyze('sound', assetId, seconds, onProgress, signal))
  levels.set(assetId, known)
  return known
}
/** How much the picture changes in each second. */
export const analyzeChanges = (assetId: string, seconds: number, onProgress: (done: number) => void, signal: AbortSignal) =>
  once(`changes-${assetId}`, () => analyze('picture', assetId, seconds, onProgress, signal))

const LISTEN_SECONDS = 5
/** Laughter is rarely quiet, so on a long recording only this many of its loudest stretches are listened to. */
const MOST_STRETCHES = 360

/** How likely someone laughs in each second, 0–1. */
export const findLaughter = (assetId: string, loud: Float32Array, onProgress: (done: number, text: string) => void, signal: AbortSignal) => once(`laughter-${assetId}`, async () => {
  using input = openInput(getFile(assetId))
  const track = (await input.getPrimaryAudioTrack())!
  const seconds = Math.ceil(loud.length * LEVEL_SECONDS)
  const result = new Float32Array(seconds)
  const size = LISTEN_SECONDS / LEVEL_SECONDS
  const stretches = Array.from({ length: Math.ceil(seconds / LISTEN_SECONDS) }, (_, i) => ({ from: i * LISTEN_SECONDS, peak: loud.subarray(i * size, (i + 1) * size).reduce((a, b) => Math.max(a, b), 0) }))
    .filter((s) => s.peak > 0.003).sort((a, b) => b.peak - a.peak).slice(0, MOST_STRETCHES).sort((a, b) => a.from - b.from)
  const worker = new Worker(new URL('./laughter.worker.ts', import.meta.url), { type: 'module' })
  try {
    for (const [i, { from }] of stretches.entries()) {
      signal.throwIfAborted()
      const samples = await speechSamples(track, from, from + LISTEN_SECONDS)
      const chance = await new Promise<number>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Canceled', 'AbortError')), { once: true })
        worker.onerror = (e) => reject(new Error(e.message || 'Listening for laughter stopped unexpectedly.'))
        worker.onmessage = ({ data }: MessageEvent<LaughterEvent>) => {
          if (data.type === 'loading') onProgress(data.done, 'Downloading the sound model (first time only)')
          else if (data.type === 'done') resolve(data.chance)
          else reject(new Error(data.message))
        }
        worker.postMessage(samples, [samples.buffer])
      })
      result.fill(chance, from, from + LISTEN_SECONDS)
      onProgress((i + 1) / stretches.length, 'Listening for laughter')
    }
    return result
  } finally { worker.terminate() }
})

/** One channel at the rate that speech and sound models expect. */
async function speechSamples(track: InputAudioTrack, from: number, to: number) {
  const buffer = await decodeStretch(track, from, to)
  const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(buffer.duration * 16_000)), 16_000)
  const node = new AudioBufferSourceNode(context, { buffer })
  node.connect(context.destination)
  node.start()
  return (await context.startRendering()).getChannelData(0)
}

async function analyze(kind: AnalyzeRequest['kind'], assetId: string, seconds: number, onProgress: (done: number) => void, signal: AbortSignal) {
  const worker = new Worker(new URL('./analyze.worker.ts', import.meta.url), { type: 'module' })
  try {
    return await new Promise<Float32Array<ArrayBuffer>>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Canceled', 'AbortError')))
      worker.onerror = (e) => reject(new Error(e.message))
      worker.onmessage = ({ data }: MessageEvent<AnalyzeEvent>) => {
        if (data.type === 'progress') onProgress(data.done)
        else if (data.type === 'done') resolve(data.levels)
        else reject(new Error(data.message))
      }
      worker.postMessage({ kind, file: getFile(assetId), seconds } satisfies AnalyzeRequest)
    })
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
    const samples = await speechSamples(track, from / 1e6, to / 1e6)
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

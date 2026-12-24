import type { StripRequest, StripResult } from './strips.worker.ts'
import { getFile } from './media.ts'

const MAX_CACHED = 500
const MAX_WAITING = 80

/** Thumbnails and waveforms for the visible part of the timeline, made on demand and kept in a bounded cache. */
const cache = new Map<string, StripResult['data']>()
const waiting = new Map<string, StripRequest>()
const listeners = new Set<() => void>()
let worker: Worker | undefined
let busy = false

export function onStrips(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const getThumbnail = (assetId: string, second: number) => request('thumb', assetId, second) as ImageBitmap | null
export const getPeaks = (assetId: string, second: number) => request('peaks', assetId, second) as Float32Array | null

function request(kind: StripRequest['kind'], assetId: string, second: number) {
  const key = `${kind}|${assetId}|${second}`
  if (cache.has(key)) {
    const data = cache.get(key)!
    cache.delete(key) // Re-adding marks it as recently used.
    cache.set(key, data)
    return data
  }
  waiting.delete(key)
  waiting.set(key, { key, kind, assetId, second, file: getFile(assetId) })
  // Scrolled past before it was made: forget it. It is requested again if it comes back into view.
  if (waiting.size > MAX_WAITING) waiting.delete(waiting.keys().next().value!)
  next()
  return null
}

function next() {
  if (busy) return
  const newest = [...waiting.values()].at(-1)
  if (!newest) return
  waiting.delete(newest.key)
  busy = true
  worker ??= start()
  worker.postMessage(newest)
}

function start() {
  const created = new Worker(new URL('./strips.worker.ts', import.meta.url), { type: 'module' })
  created.onmessage = ({ data }: MessageEvent<StripResult>) => {
    busy = false
    cache.set(data.key, data.data)
    waiting.delete(data.key)
    if (cache.size > MAX_CACHED) {
      const [oldest, value] = cache.entries().next().value!
      if (value instanceof ImageBitmap) value.close()
      cache.delete(oldest)
    }
    listeners.forEach((listener) => listener())
    next()
  }
  return created
}

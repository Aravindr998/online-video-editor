import { AudioSampleSink, EncodedPacketSink, VideoSampleSink } from 'mediabunny'
import { LEVEL_SECONDS } from '@editor/core'
import { openInput } from './decode.ts'

export type AnalyzeEvent = { type: 'progress'; done: number } | { type: 'done'; levels: Float32Array<ArrayBuffer> } | { type: 'error'; message: string }
const post = (event: AnalyzeEvent, transfer: Transferable[] = []) => self.postMessage(event, { transfer })

export interface AnalyzeRequest { kind: 'sound' | 'picture'; file: File; seconds: number }

self.onmessage = async ({ data: { kind, file, seconds } }: MessageEvent<AnalyzeRequest>) => {
  try {
    const levels = await (kind === 'sound' ? loudness : changes)(file, seconds)
    post({ type: 'done', levels }, [levels.buffer])
  } catch (error) { post({ type: 'error', message: error instanceof Error ? error.message : String(error) }) }
}

/**
 * How much the picture changed in each second, 0–1. Only key frames are decoded, which recordings have every few seconds,
 * so it reads a small part of the file.
 */
async function changes(file: File, seconds: number): Promise<Float32Array<ArrayBuffer>> {
  using input = openInput(file)
  const track = await input.getPrimaryVideoTrack()
  const result = new Float32Array(Math.ceil(seconds)).fill(NaN)
  const packets = new EncodedPacketSink(track!)
  const context = new OffscreenCanvas(32, 18).getContext('2d', { willReadFrequently: true })!
  const times = async function* () {
    let last = -Infinity
    for (let p = await packets.getFirstKeyPacket({ metadataOnly: true }); p; p = await packets.getNextKeyPacket(p, { metadataOnly: true })) {
      if (p.timestamp - last < 0.9) continue
      yield last = p.timestamp
    }
  }
  let before: Uint8ClampedArray | undefined
  let reported = 0
  for await (const sample of new VideoSampleSink(track!).samplesAtTimestamps(times())) {
    if (!sample) continue
    const { timestamp } = sample
    sample.draw(context, 0, 0, 32, 18)
    sample.close()
    const { data } = context.getImageData(0, 0, 32, 18)
    if (before) {
      let sum = 0
      for (let i = 0; i < data.length; i++) sum += Math.abs(data[i]! - before[i]!)
      const second = Math.floor(timestamp)
      if (second < result.length) result[second] = sum / (32 * 18 * 3 * 255)
    }
    before = data
    if (timestamp - reported > 30) post({ type: 'progress', done: (reported = timestamp) / seconds })
  }
  // Seconds without a key frame say nothing new, so they take the calmer of the values around them.
  const known = result.slice()
  let previous = 0
  for (let i = 0; i < result.length; i++) {
    if (!Number.isNaN(known[i]!)) { previous = known[i]!; continue }
    let next = i
    while (next < known.length && Number.isNaN(known[next]!)) next++
    result[i] = Math.min(previous, known[next] ?? 0)
  }
  return result
}

/** Measures how loud a whole recording is over time. Only the sound is decoded, so hours take a minute or two. */
async function loudness(file: File, seconds: number): Promise<Float32Array<ArrayBuffer>> {
  using input = openInput(file)
  const track = await input.getPrimaryAudioTrack()
  if (!track) throw new Error('This recording has no sound to analyse.')
  const levels = new Float32Array(Math.ceil(seconds / LEVEL_SECONDS))
  const counts = new Uint32Array(levels.length)
  let values = new Float32Array(0)
  let reported = 0
  for await (const sample of new AudioSampleSink(track).samples()) {
    if (values.length < sample.numberOfFrames) values = new Float32Array(sample.numberOfFrames)
    const part = values.subarray(0, sample.numberOfFrames)
    sample.copyTo(part, { planeIndex: 0, format: 'f32-planar' })
    const bucket = Math.floor((sample.timestamp + sample.duration / 2) / LEVEL_SECONDS)
    if (bucket >= 0 && bucket < levels.length) {
      for (let i = 0; i < part.length; i++) levels[bucket]! += part[i]! ** 2
      counts[bucket]! += part.length
    }
    if (sample.timestamp - reported > 30) post({ type: 'progress', done: (reported = sample.timestamp) / seconds })
    sample.close()
  }
  for (let i = 0; i < levels.length; i++) levels[i] = counts[i] ? Math.sqrt(levels[i]! / counts[i]!) : 0
  return levels
}

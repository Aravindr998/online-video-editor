import { AudioSampleSink, CanvasSink, type Input } from 'mediabunny'
import { openInput } from './decode.ts'
import { PEAK_CHUNK, PEAKS_PER_SECOND } from './strips-format.ts'

export type StripRequest = { key: string; kind: 'thumb' | 'peaks'; assetId: string; file: File; second: number }
export type StripResult = { key: string; data: ImageBitmap | Float32Array | null }


const inputs = new Map<string, Input>()

self.onmessage = async ({ data }: MessageEvent<StripRequest>) => {
  const input = inputs.get(data.assetId) ?? openInput(data.file)
  inputs.set(data.assetId, input)
  let result: StripResult['data'] = null
  try {
    result = data.kind === 'thumb' ? await thumbnail(input, data.second) : await peaks(input, data.second)
  } catch (error) { console.warn('Could not draw part of the timeline', error) }
  const transfer = result instanceof Float32Array ? [result.buffer] : result ? [result] : []
  self.postMessage({ key: data.key, data: result } satisfies StripResult, { transfer })
}

async function thumbnail(input: Input, second: number) {
  const track = await input.getPrimaryVideoTrack()
  const frame = track && await new CanvasSink(track, { height: 72 }).getCanvas(second)
  return frame ? createImageBitmap(frame.canvas) : null
}

async function peaks(input: Input, from: number) {
  const track = await input.getPrimaryAudioTrack()
  if (!track) return null
  const result = new Float32Array(PEAK_CHUNK * PEAKS_PER_SECOND)
  for await (const sample of new AudioSampleSink(track).samples(from, from + PEAK_CHUNK)) {
    const values = new Float32Array(sample.numberOfFrames)
    sample.copyTo(values, { planeIndex: 0, format: 'f32-planar' })
    for (let i = 0; i < values.length; i++) {
      const bucket = Math.floor((sample.timestamp + i / sample.sampleRate - from) * PEAKS_PER_SECOND)
      if (bucket >= 0 && bucket < result.length) result[bucket] = Math.max(result[bucket]!, Math.abs(values[i]!))
    }
    sample.close()
  }
  return result
}

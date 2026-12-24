import { AudioSampleSink } from 'mediabunny'
import { LEVEL_SECONDS } from '@editor/core'
import { openInput } from './decode.ts'

export type AnalyzeEvent = { type: 'progress'; done: number } | { type: 'done'; levels: Float32Array<ArrayBuffer> } | { type: 'error'; message: string }
const post = (event: AnalyzeEvent, transfer: Transferable[] = []) => self.postMessage(event, { transfer })

/** Measures how loud a whole recording is over time. Only the sound is decoded, so hours take a minute or two. */
self.onmessage = async ({ data: { file, seconds } }: MessageEvent<{ file: File; seconds: number }>) => {
  try {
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
    post({ type: 'done', levels }, [levels.buffer])
  } catch (error) { post({ type: 'error', message: error instanceof Error ? error.message : String(error) }) }
}

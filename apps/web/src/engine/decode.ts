import { ALL_FORMATS, BlobSource, Input, VideoSample, type VideoSampleSink } from 'mediabunny'
import { runSeconds, type Sequence, type SourceRun } from '@editor/core'

export const openInput = (file: File) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS })

export interface DecodedFrame { frame: number; sample: VideoSample | null }

/** Decodes one unbroken stretch of a recording, in timeline order. `step` 2 takes every other frame. */
export interface RunReader {
  /** Frames before this are skipped. Playback raises it when decoding falls behind. */
  skipTo: number
  next(): Promise<DecodedFrame | null>
  close(): Promise<void>
}
/** `offset` is where in the recording the file begins, in seconds: light copies hold only a part. */
export const readRun = (sink: VideoSampleSink, run: SourceRun, sequence: Sequence, from: number, step = 1, offset = 0): RunReader =>
  new (run.speed < 0 ? BackwardReader : ForwardReader)(sink, run, sequence, from, step, offset)

class ForwardReader implements RunReader {
  skipTo = 0
  #requested: number[] = []
  #samples: AsyncGenerator<VideoSample | null, void, unknown>

  constructor(sink: VideoSampleSink, run: SourceRun, sequence: Sequence, from: number, step: number, offset: number) {
    const reader = this
    this.#samples = sink.samplesAtTimestamps((function* () {
      for (let n = Math.max(from, run.startFrame); n < run.endFrame; n += step) {
        if (reader.skipTo > n) n = Math.min(run.endFrame - 1, reader.skipTo)
        reader.#requested.push(n)
        yield runSeconds(run, n, sequence) - offset
      }
    })())
  }

  async next(): Promise<DecodedFrame | null> {
    const { done, value } = await this.#samples.next()
    return done ? null : { frame: this.#requested.shift()!, sample: value ?? null }
  }

  async close() { await this.#samples.return() }
}

/** Memory for one batch of frames waiting to be shown in the other direction. */
const BATCH_BYTES = 120e6

/**
 * Video can only be decoded forwards. So this decodes a batch of frames, hands them out last one first, and works on
 * the batch before it meanwhile.
 */
class BackwardReader implements RunReader {
  skipTo = 0
  #sink: VideoSampleSink
  #run: SourceRun
  #sequence: Sequence
  #step: number
  #offset: number
  #next: number
  #size = 8
  #ready: DecodedFrame[] = []
  #coming: Promise<DecodedFrame[]> | null = null
  #closed = false

  constructor(sink: VideoSampleSink, run: SourceRun, sequence: Sequence, from: number, step: number, offset: number) {
    this.#sink = sink
    this.#run = run
    this.#sequence = sequence
    this.#step = step
    this.#offset = offset
    this.#next = Math.max(from, run.startFrame)
  }

  async next(): Promise<DecodedFrame | null> {
    while (this.#ready[0] && this.#ready[0].frame < this.skipTo && this.#ready.length > 1) this.#ready.shift()!.sample?.close()
    if (!this.#ready.length) {
      this.#ready = await (this.#coming ?? this.#decode())
      this.#coming = null
      if (this.#closed) { this.#drop(); return null }
      if (this.#ready.length) {
        this.#coming = this.#decode()
        this.#coming.catch(() => {}) // Reported when it is awaited above.
      }
    }
    return this.#ready.shift() ?? null
  }

  async #decode(): Promise<DecodedFrame[]> {
    if (this.skipTo > this.#next) this.#next = Math.min(this.#run.endFrame - 1, this.skipTo)
    const frames: number[] = []
    for (; frames.length < this.#size && this.#next < this.#run.endFrame; this.#next += this.#step) frames.push(this.#next)
    const result: DecodedFrame[] = []
    const times = frames.toReversed().map((n) => Math.max(0, runSeconds(this.#run, n, this.#sequence) - this.#offset))
    let i = frames.length
    for await (const sample of this.#sink.samplesAtTimestamps(times)) {
      result.unshift({ frame: frames[--i]!, sample: sample && await detach(sample) })
      if (this.#closed) break
      if (sample) this.#size = Math.max(8, Math.min(60, Math.floor(BATCH_BYTES / (sample.codedWidth * sample.codedHeight * 1.5))))
    }
    if (this.#closed) { result.forEach((f) => f.sample?.close()); return [] }
    return result
  }

  #drop() { this.#ready.forEach((f) => f.sample?.close()); this.#ready = [] }

  async close() {
    this.#closed = true
    this.#drop()
    // The batch that was being made may already be finished.
    ;(await this.#coming?.catch(() => []))?.forEach((f) => f.sample?.close())
  }
}

/** Decoders lend out only a few frames and then wait to get them back. A copy in our own memory can be kept. */
async function detach(sample: VideoSample): Promise<VideoSample> {
  const { timestamp, duration } = sample
  const frame = sample.toVideoFrame()
  sample.close()
  try {
    if (!frame.format) return new VideoSample(await createImageBitmap(frame) as unknown as CanvasImageSource, { timestamp, duration })
    const data = new Uint8Array(frame.allocationSize())
    const layout = await frame.copyTo(data)
    const { width, height } = frame.visibleRect!
    return new VideoSample(new VideoFrame(data, {
      format: frame.format, codedWidth: width, codedHeight: height, layout, timestamp: frame.timestamp,
      displayWidth: frame.displayWidth, displayHeight: frame.displayHeight, colorSpace: frame.colorSpace.toJSON(),
    }))
  } finally { frame.close() }
}

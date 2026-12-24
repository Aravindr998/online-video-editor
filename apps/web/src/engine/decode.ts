import { ALL_FORMATS, BlobSource, Input, VideoSampleSink, type VideoSample } from 'mediabunny'
import { runSeconds, type Sequence, type SourceRun } from '@editor/core'

export const openInput = (file: File) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS })

export interface DecodedFrame { frame: number; sample: VideoSample | null }

/** Decodes one unbroken stretch of a recording, in timeline order. `step` 2 takes every other frame. */
export class RunReader {
  /** Frames before this are skipped. Playback raises it when decoding falls behind. */
  skipTo = 0
  #requested: number[] = []
  #samples: AsyncGenerator<VideoSample | null, void, unknown>

  constructor(sink: VideoSampleSink, run: SourceRun, sequence: Sequence, from: number, step = 1) {
    const reader = this
    this.#samples = sink.samplesAtTimestamps((function* () {
      for (let n = Math.max(from, run.startFrame); n < run.endFrame; n += step) {
        if (reader.skipTo > n) n = Math.min(run.endFrame - 1, reader.skipTo)
        reader.#requested.push(n)
        yield runSeconds(run, n, sequence)
      }
    })())
  }

  async next(): Promise<DecodedFrame | null> {
    const { done, value } = await this.#samples.next()
    return done ? null : { frame: this.#requested.shift()!, sample: value ?? null }
  }

  async close() { await this.#samples.return() }
}

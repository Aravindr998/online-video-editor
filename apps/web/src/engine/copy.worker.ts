import { Conversion, Mp4OutputFormat, Output, Quality, StreamTarget, type StreamTargetChunk } from 'mediabunny'
import { openInput } from './decode.ts'

export interface CopyRequest { file: File; handle: FileSystemFileHandle; width: number; height: number; from: number; to: number }
export type CopyEvent = { type: 'progress'; done: number } | { type: 'done' } | { type: 'error'; message: string }
const post = (event: CopyEvent) => self.postMessage(event)

/** Writes part of a recording as a small video without sound. Canceling ends the worker, and the file then stays empty. */
self.onmessage = async ({ data: { file, handle, width, height, from, to } }: MessageEvent<CopyRequest>) => {
  let disk: FileSystemWritableFileStream | undefined
  try {
    const writable = disk = await handle.createWritable()
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(new WritableStream<StreamTargetChunk>({ write: (chunk) => writable.write(chunk) }), { chunked: true }),
    })
    const conversion = await Conversion.init({
      input: openInput(file), output, tracks: 'primary', trim: { start: from, end: to }, showWarnings: false,
      audio: { discard: true },
      video: {
        width, height, fit: 'fill', codec: 'avc', forceTranscode: true,
        // Many key frames make seeking and playing backwards quick, which is the point of the copy.
        keyFrameInterval: 0.5, quality: new Quality({ bitrate: Math.round(4e6 * ((width * height) / (854 * 480)) ** 0.8) }),
      },
    })
    if (!conversion.isValid) throw new Error('This browser can\'t make a light copy of this recording.')
    conversion.onProgress = (done) => post({ type: 'progress', done })
    await conversion.execute()
    await writable.close()
    post({ type: 'done' })
  } catch (error) {
    await disk?.abort().catch(() => {})
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

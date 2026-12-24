import {
  AudioSample, AudioSampleSink, AudioSampleSource, CanvasSource, type Input,
  Mp4OutputFormat, Output, Quality, StreamTarget, VideoSampleSink, type InputAudioTrack, type StreamTargetChunk,
} from 'mediabunny'
import {
  audioClips, clipEnd, evaluateFrame, framesToUs, planSources, type Asset, type Sequence, type SourceRun,
} from '@editor/core'
import { Compositor } from '@editor/renderer'
import { openInput, RunReader, type DecodedFrame } from './decode.ts'
import { AUDIO_BITRATE, videoBitrate } from './support.ts'

export type ExportCommand =
  | { type: 'start'; file: File; destination: FileSystemFileHandle; sequence: Sequence; asset: Asset }
  | { type: 'cancel' }
export type ExportEvent =
  | { type: 'progress'; frame: number; total: number }
  | { type: 'done' } | { type: 'canceled' }
  | { type: 'error'; message: string }

const post = (event: ExportEvent) => self.postMessage(event)
let canceled = false

self.onmessage = ({ data }: MessageEvent<ExportCommand>) => {
  if (data.type === 'cancel') canceled = true
  else void run(data)
}

async function run({ file, destination, sequence, asset }: Extract<ExportCommand, { type: 'start' }>) {
  let disk: FileSystemWritableFileStream | undefined
  let output: Output | undefined
  try {
    const writable = disk = await destination.createWritable()
    using input = openInput(file)
    const audioTrack = audioClips(sequence).length ? await input.getPrimaryAudioTrack() : null

    const canvas = new OffscreenCanvas(sequence.width, sequence.height)
    const compositor = new Compositor(canvas)
    // Writes go straight to disk. We close the file ourselves, so a failed export is never committed.
    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(new WritableStream<StreamTargetChunk>({ write: (chunk) => writable.write(chunk) }), { chunked: true }),
    })
    const video = new CanvasSource(canvas, {
      codec: 'avc', quality: new Quality({ bitrate: videoBitrate(sequence.fps) }), keyFrameInterval: 2, latencyMode: 'quality',
    })
    output.addVideoTrack(video, { frameRate: sequence.fps.num / sequence.fps.den })
    const audio = audioTrack && new AudioSampleSource({
      codec: 'aac', quality: new Quality({ bitrate: AUDIO_BITRATE }),
      transform: { numberOfChannels: Math.min(2, await audioTrack.getNumberOfChannels()) },
    })
    if (audio) output.addAudioTrack(audio)
    await output.start()

    await Promise.all([
      renderVideo(input, video, compositor, sequence, asset),
      audio && renderAudio(audioTrack!, audio, sequence),
    ])
    await output.finalize()
    await writable.close()
    post({ type: 'done' })
  } catch (error) {
    const wasCanceled = canceled
    canceled = true // Stops the other track's loop.
    await output?.cancel().catch(() => {})
    await disk?.abort().catch(() => {})
    post(wasCanceled && error instanceof Canceled
      ? { type: 'canceled' }
      : { type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

class Canceled extends Error {}

/** Start decoding the next cut this many frames early, while the current one is still being encoded. */
const LOOKAHEAD = 60

async function renderVideo(input: Input, target: CanvasSource, compositor: Compositor, sequence: Sequence, asset: Asset) {
  const { fps, durationFrames: total } = sequence
  const assets = { [asset.id]: asset }
  const plan = planSources(sequence)
  const sink = new VideoSampleSink((await input.getPrimaryVideoTrack())!)
  const readers = new Map<SourceRun, { reader: RunReader; next: Promise<DecodedFrame | null> }>()
  try {
    for (let frame = 0; frame < total; frame++) {
      if (canceled) throw new Canceled()
      for (const run of plan.runs) {
        if (run.startFrame <= frame + LOOKAHEAD && run.endFrame > frame && !readers.has(run)) {
          const reader = new RunReader(sink, run, sequence, run.startFrame)
          readers.set(run, { reader, next: advance(reader) })
        }
        const open = readers.get(run)
        if (!open) continue
        if (run.endFrame <= frame) {
          await open.reader.close()
          readers.delete(run)
          compositor.keepSources(new Set([...readers.keys()].map((r) => r.id)))
        } else if (run.startFrame <= frame) {
          const decoded = await open.next
          if (decoded && decoded.frame !== frame) throw new Error('Decoding got out of step')
          if (decoded?.sample) {
            const image = decoded.sample.toVideoFrame()
            decoded.sample.close()
            compositor.setSource(run.id, image)
            image.close()
          }
          open.next = advance(open.reader)
        }
      }
      compositor.render(evaluateFrame(sequence, assets, frame, plan))
      const start = framesToUs(frame, fps) / 1e6
      // Resolves when the encoder has room, which also paces decoding.
      await target.add(start, framesToUs(frame + 1, fps) / 1e6 - start)
      if ((frame + 1) % 10 === 0 || frame + 1 === total) post({ type: 'progress', frame: frame + 1, total })
    }
  } finally {
    for (const { reader, next } of readers.values()) {
      void next.then((d) => d?.sample?.close(), () => {})
      void reader.close().catch(() => {})
    }
  }
  target.close()

  function advance(reader: RunReader) {
    const next = reader.next()
    next.catch(() => {}) // Reported when it is awaited above.
    return next
  }
}

/** Lays the audio clips end to end on the timeline, with silence in the gaps, so sound can't drift from the picture. */
async function renderAudio(track: InputAudioTrack, target: AudioSampleSource, sequence: Sequence) {
  const sampleRate = await track.getSampleRate()
  const numberOfChannels = await track.getNumberOfChannels()
  const samplesAt = (frame: number) => Math.round((framesToUs(frame, sequence.fps) / 1e6) * sampleRate)
  const total = samplesAt(sequence.durationFrames)
  const tolerance = sampleRate * 0.02 // Container timestamps are often rounded to a millisecond.
  const sink = new AudioSampleSink(track)
  let written = 0

  const add = async (sample: AudioSample) => {
    sample.setTimestamp(written / sampleRate)
    written += sample.numberOfFrames
    await target.add(sample)
    sample.close()
  }
  const silence = async (until: number) => {
    while (written < until) {
      if (canceled) throw new Canceled()
      const frames = Math.min(sampleRate, until - written)
      await add(new AudioSample({
        data: new Float32Array(frames * numberOfChannels), format: 'f32', numberOfChannels, sampleRate, timestamp: 0,
      }))
    }
  }

  for (const clip of audioClips(sequence)) {
    const start = samplesAt(clip.startFrame)
    const end = samplesAt(clipEnd(clip))
    const from = clip.sourceInUs / 1e6
    await silence(start)
    let first = true
    for await (const sample of sink.samples(from, from + (end - start) / sampleRate)) {
      if (canceled) { sample.close(); throw new Canceled() }
      const position = start + Math.round((sample.timestamp - from) * sampleRate)
      if (position > written + tolerance) await silence(Math.min(position, end))
      const skip = first || position < written - tolerance ? Math.max(0, written - position) : 0
      const until = Math.min(sample.numberOfFrames, skip + end - written)
      if (until > skip) { await add(sample.trim(skip, until)); first = false }
      sample.close()
    }
  }
  await silence(total)
  target.close()
}

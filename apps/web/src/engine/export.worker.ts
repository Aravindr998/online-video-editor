import {
  AudioSample, AudioSampleSource, CanvasSource, Mp4OutputFormat, Output, Quality, StreamTarget, VideoSampleSink, WebMOutputFormat,
  type Input, type InputVideoTrack, type StreamTargetChunk,
} from 'mediabunny'
import { evaluateFrame, framesToUs, planSources, type Asset, type CaptionPlan, type Sequence, type SourceRun } from '@editor/core'
import { Compositor } from '@editor/renderer'
import { openInput, readRun, type DecodedFrame, type RunReader } from './decode.ts'
import { AUDIO_BITRATE, outputOf } from './support.ts'
import { loadVisuals } from './visuals.ts'

export type ExportCommand =
  | {
      type: 'start'; files: Record<string, File>; assets: Record<string, Asset>; destination: FileSystemFileHandle
      sequence: Sequence; captions?: CaptionPlan; sampleRate: number | null
    }
  /** Part of the mix, one array per channel. Null after the last one. */
  | { type: 'audio'; samples: Float32Array<ArrayBuffer>[] | null }
  | { type: 'cancel' }
export type ExportEvent =
  | { type: 'progress'; frame: number; total: number }
  /** Ready for the next part of the mix. */
  | { type: 'needAudio' }
  | { type: 'done'; bytes: number } | { type: 'canceled' }
  | { type: 'error'; message: string }

const post = (event: ExportEvent) => self.postMessage(event)
let canceled = false
let receive = (_: Float32Array<ArrayBuffer>[] | null) => {}

self.onmessage = ({ data }: MessageEvent<ExportCommand>) => {
  if (data.type === 'cancel') { canceled = true; receive(null) }
  else if (data.type === 'audio') receive(data.samples)
  else void run(data)
}

async function run({ files, assets, destination, sequence, captions, sampleRate }: Extract<ExportCommand, { type: 'start' }>) {
  let disk: FileSystemWritableFileStream | undefined
  let output: Output | undefined
  const inputs = new Map<string, Input>()
  try {
    const writable = disk = await destination.createWritable()
    for (const [id, file] of Object.entries(files)) inputs.set(id, openInput(file))
    const settings = outputOf(sequence)
    const canvas = new OffscreenCanvas(settings.width, settings.height)
    const compositor = new Compositor(canvas)
    await loadVisuals(compositor, sequence, { captions })
    let bytes = 0
    // Writes go straight to disk. We close the file ourselves, so a failed export is never committed.
    output = new Output({
      format: settings.extension === 'webm' ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(new WritableStream<StreamTargetChunk>({
        write: (chunk) => { bytes = Math.max(bytes, chunk.position + chunk.data.byteLength); return writable.write(chunk) },
      }), { chunked: true }),
    })
    const video = new CanvasSource(canvas, {
      codec: settings.video, quality: new Quality({ bitrate: settings.bitrate }), keyFrameInterval: 2, latencyMode: 'quality',
    })
    output.addVideoTrack(video, { frameRate: settings.rate })
    const audio = sampleRate ? new AudioSampleSource({ codec: settings.audio, quality: new Quality({ bitrate: AUDIO_BITRATE }) }) : null
    if (audio) output.addAudioTrack(audio)
    await output.start()

    await Promise.all([
      renderVideo(inputs, video, compositor, sequence, assets, captions, settings.step, settings.scale),
      audio && encodeAudio(audio, sampleRate!),
    ])
    await output.finalize()
    await writable.close()
    post({ type: 'done', bytes })
  } catch (error) {
    const wasCanceled = canceled
    canceled = true // Stops the other track's loop.
    receive(null)
    await output?.cancel().catch(() => {})
    await disk?.abort().catch(() => {})
    post(wasCanceled && error instanceof Canceled
      ? { type: 'canceled' }
      : { type: 'error', message: error instanceof Error ? error.message : String(error) })
  } finally { inputs.forEach((i) => i.dispose()) }
}

class Canceled extends Error {}

/** Start decoding the next cut this many frames early, while the current one is still being encoded. */
const LOOKAHEAD = 60

/**
 * Graphics cards can return damaged frames without an error when many videos are being decoded: we saw it once with
 * eight browsers running. Decoding in software costs about 8% of the speed. HEVC, for one, only works on the card.
 */
async function exactSink(track: InputVideoTrack) {
  const software = { hardwareAcceleration: 'prefer-software' } as const
  const config = await track.getDecoderConfig()
  const { supported } = config ? await VideoDecoder.isConfigSupported({ ...config, ...software }).catch(() => ({ supported: false })) : { supported: false }
  return new VideoSampleSink(track, supported ? software : undefined)
}

async function renderVideo(
  inputs: Map<string, Input>, target: CanvasSource, compositor: Compositor, sequence: Sequence, assets: Record<string, Asset>,
  captions: CaptionPlan | undefined, step: number, scale: number,
) {
  const { fps, durationFrames: total } = sequence
  const plan = { ...planSources(sequence), ...(captions && { captions }) }
  const sinks = new Map<string, VideoSampleSink>()
  for (const { assetId } of plan.runs) {
    if (!sinks.has(assetId)) sinks.set(assetId, await exactSink((await inputs.get(assetId)!.getPrimaryVideoTrack())!))
  }
  const readers = new Map<SourceRun, { reader: RunReader; next: Promise<DecodedFrame | null> }>()
  try {
    for (let frame = 0; frame < total; frame += step) {
      if (canceled) throw new Canceled()
      for (const run of plan.runs) {
        if (run.startFrame <= frame + LOOKAHEAD && run.endFrame > frame && !readers.has(run)) {
          // With half the frames, start on one that will be shown.
          const reader = readRun(sinks.get(run.assetId)!, run, sequence, Math.ceil(run.startFrame / step) * step, step)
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
      compositor.render(evaluateFrame(sequence, assets, frame, plan), scale)
      const start = framesToUs(frame, fps) / 1e6
      // Resolves when the encoder has room, which also paces decoding.
      await target.add(start, framesToUs(Math.min(total, frame + step), fps) / 1e6 - start)
      if ((frame / step + 1) % 10 === 0 || frame + step >= total) post({ type: 'progress', frame: Math.min(total, frame + step), total })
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

/** Asks for the mix part by part, so only a little of it is in memory at once. */
async function encodeAudio(target: AudioSampleSource, sampleRate: number) {
  let written = 0
  while (true) {
    const samples = await new Promise<Float32Array<ArrayBuffer>[] | null>((resolve) => { receive = resolve; if (canceled) resolve(null); else post({ type: 'needAudio' }) })
    if (canceled) throw new Canceled()
    if (!samples) break
    const frames = samples[0]!.length
    // Short pieces, so the encoder's queue stays small.
    for (let at = 0; at < frames; at += sampleRate) {
      if (canceled) throw new Canceled()
      const count = Math.min(sampleRate, frames - at)
      const data = new Float32Array(count * samples.length)
      samples.forEach((channel, c) => data.set(channel.subarray(at, at + count), c * count))
      const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: samples.length, sampleRate, timestamp: written / sampleRate })
      written += count
      await target.add(sample)
      sample.close()
    }
  }
  target.close()
}

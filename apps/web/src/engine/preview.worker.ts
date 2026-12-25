import { VideoSampleSink, type Input, type VideoSample } from 'mediabunny'
import {
  evaluateFrame, planSources, runSeconds, type Asset, type CaptionPlan, type Sequence, type SourcePlan, type SourceRun,
} from '@editor/core'
import { Compositor } from '@editor/renderer'
import { openInput, readRun, type DecodedFrame, type RunReader } from './decode.ts'
import { loadVisuals } from './visuals.ts'

/** A smaller file with part of a recording. Its time 0 is `fromUs` in the recording. */
export interface LightCopy { key: string; file: File; fromUs: number; toUs: number }

export type PreviewMessage =
  | { type: 'init'; canvas: OffscreenCanvas }
  | { type: 'sequence'; sequence: Sequence; assets: Record<string, Asset>; files: Record<string, File>; captions: CaptionPlan | undefined; copies: Record<string, LightCopy[]> }
  /** Draw with fewer pixels, and optionally without effects, text and colour. */
  | { type: 'view'; scale: number; plain: boolean }
  | { type: 'clear' }
  /** Show one frame, paused. */
  | { type: 'show'; frame: number; request: number }
  /** Get frames ready to play from here; answers with 'ready'. */
  | { type: 'prepare'; frame: number; session: number }
  /** Frame `frame` is due at `at`, in milliseconds since the epoch. Sent again when the audio clock drifts. */
  | { type: 'clock'; frame: number; at: number }
  /** Whether to also send the uncropped facecam source, for the crop editor. */
  | { type: 'watchSource'; on: boolean }
export type PreviewEvent =
  | { type: 'ready'; session: number }
  /** The picture for this 'show' request, or a newer one, is on screen. */
  | { type: 'shown'; request: number }
  | { type: 'source'; frame: VideoFrame }
  | { type: 'error'; message: string }

/** Decoded frames held per run while playing. Small, because each can use several MB of video memory. */
const BUFFER = 5
/** Open the next cut this early, so its decoder has caught up by the time it is needed. */
const LOOKAHEAD_SECONDS = 2

let compositor: Compositor
let sequence: Sequence | undefined
let plan: SourcePlan = { runs: [], runOfClip: new Map() }
let assets: Record<string, Asset> = {}
let watching = false
let scale = 1
let plain = false
/** The frame on screen, to draw again when a font or image arrives. */
let shown = 0
const sinks = new Map<string, { input: Input; sink: Promise<VideoSampleSink> }>()
let copies: Record<string, LightCopy[]> = {}
/** Which timeline frame each run's texture holds. */
const loaded = new Map<string, number>()

const post = (event: PreviewEvent, transfer: Transferable[] = []) => self.postMessage(event, { transfer })
const fail = (error: unknown) => post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
const runsAt = (frame: number) => plan.runs.filter((r) => r.startFrame <= frame && r.endFrame > frame)

/** The file to read a run from, and where in the recording that file begins, in seconds. */
function sourceFor(run: SourceRun) {
  const ends = [runSeconds(run, run.startFrame, sequence!), runSeconds(run, run.endFrame - 1, sequence!)]
  const [from, to] = [Math.min(...ends) * 1e6, Math.max(...ends) * 1e6]
  const copy = copies[run.assetId]?.find((c) => c.fromUs <= from && c.toUs >= to)
  return copy ? { sink: sinkFor(copy.key, copy.file), offset: copy.fromUs / 1e6 } : { sink: sinkFor(run.assetId), offset: 0 }
}

function sinkFor(assetId: string, file?: File) {
  let entry = sinks.get(assetId)
  if (!entry && file) {
    const input = openInput(file)
    entry = { input, sink: input.getPrimaryVideoTrack().then((track) => new VideoSampleSink(track!)) }
    sinks.set(assetId, entry)
  }
  if (!entry) throw new Error('The recording is not connected')
  return entry.sink
}

function upload(run: SourceRun, frame: number, sample: VideoSample) {
  const image = sample.toVideoFrame()
  sample.close()
  compositor.setSource(run.id, image, assets[run.assetId])
  loaded.set(run.id, frame)
  const facecam = sequence!.tracks.flatMap((t) => t.clips).find((c) => c.role === 'facecam' && plan.runOfClip.get(c.id) === run)
  if (watching && facecam) post({ type: 'source', frame: image }, [image])
  else image.close()
}

function draw(frame: number) {
  shown = frame
  const scene = evaluateFrame(plain ? withoutLook(sequence!) : sequence!, assets, frame, plain ? { ...plan, captions: undefined } : plan)
  compositor.render(scene, scale)
}

/** The footage in its layout and nothing else, for comparing before and after. */
const withoutLook = (q: Sequence): Sequence => ({
  ...q, tracks: q.tracks.filter((t) => t.kind === 'video').map((t) => ({ ...t, clips: t.clips.map(({ color: _, lutId: __, key: ___, cover: ____, keys: _____, mask: ______, ...c }) => c) })),
})

// --- Paused: show the newest requested frame, skipping requests that were overtaken.

let wanted: number | null = null
let lastRequest = 0
let showing = false

async function show(frame: number) {
  wanted = frame
  if (showing) return
  showing = true
  try {
    while (wanted !== null) {
      const target = wanted
      wanted = null
      const request = lastRequest
      const usedPlan = plan
      const usedSequence = sequence
      if (!usedSequence) break
      const missing = runsAt(target).filter((r) => loaded.get(r.id) !== target)
      const samples = await Promise.all(missing.map(async (run) => {
        const { sink, offset } = sourceFor(run)
        return (await sink).getSample(Math.max(0, runSeconds(run, target, usedSequence) - offset))
      }))
      if (plan !== usedPlan || playing) {
        samples.forEach((s) => s?.close())
        continue
      }
      samples.forEach((sample, i) => sample && upload(missing[i]!, target, sample))
      draw(target)
      post({ type: 'shown', request })
    }
  } catch (error) { fail(error) } finally { showing = false }
}

// --- Playing: each run fills a small buffer; every screen refresh shows the frame that is due.

class RunBuffer {
  frames: DecodedFrame[] = []
  #reader: RunReader | undefined
  #closed = false
  #wake = () => {}
  readonly ready: Promise<void>

  readonly run: SourceRun

  constructor(run: SourceRun, from: number) {
    this.run = run
    this.ready = new Promise((resolve) => { void this.#fill(from, resolve) })
  }

  async #fill(from: number, ready: () => void) {
    try {
      const { sink, offset } = sourceFor(this.run)
      const opened = await sink
      if (this.#closed) return
      this.#reader = readRun(opened, this.run, sequence!, from, 1, offset)
      while (!this.#closed) {
        const next = await this.#reader.next()
        if (!next) break
        if (this.#closed) { next.sample?.close(); break }
        this.frames.push(next)
        if (this.frames.length < BUFFER) continue
        ready()
        await new Promise<void>((resolve) => { this.#wake = resolve })
      }
    } catch (error) { if (!this.#closed) fail(error) } finally { ready() }
  }

  /** The newest frame due by now. Drops the ones it skips. */
  take(due: number): DecodedFrame | null {
    let latest: DecodedFrame | null = null
    while (this.frames[0] && this.frames[0].frame <= due) {
      latest?.sample?.close()
      latest = this.frames.shift()!
    }
    if (this.#reader && !this.frames.length) this.#reader.skipTo = due + 1
    this.#wake()
    return latest
  }

  close() {
    this.#closed = true
    this.#wake()
    this.frames.forEach((f) => f.sample?.close())
    this.frames = []
    void this.#reader?.close().catch(() => {})
  }
}

let playing = false
let clock: { frame: number; at: number } | null = null
const buffers = new Map<string, RunBuffer>()

function openRuns(frame: number) {
  const { num, den } = sequence!.fps
  const horizon = frame + (LOOKAHEAD_SECONDS * num) / den
  for (const run of plan.runs) {
    const needed = run.endFrame > frame && run.startFrame < horizon
    if (needed && !buffers.has(run.id)) buffers.set(run.id, new RunBuffer(run, frame))
    if (!needed && buffers.has(run.id)) {
      buffers.get(run.id)!.close()
      buffers.delete(run.id)
    }
  }
}

function stop() {
  playing = false
  clock = null
  buffers.forEach((b) => b.close())
  buffers.clear()
}

function tick() {
  if (!playing || !sequence) return
  requestAnimationFrame(tick)
  if (!clock) return
  const { num, den } = sequence.fps
  const elapsed = performance.timeOrigin + performance.now() - clock.at
  const due = Math.min(sequence.durationFrames - 1, clock.frame + Math.floor((elapsed / 1000) * (num / den)))
  if (due < clock.frame) return
  openRuns(due)
  for (const run of runsAt(due)) {
    const next = buffers.get(run.id)!.take(due)
    if (next?.sample) upload(run, next.frame, next.sample)
  }
  draw(due)
}

self.onmessage = async ({ data }: MessageEvent<PreviewMessage>) => {
  try {
    switch (data.type) {
      case 'init': compositor = new Compositor(data.canvas); break
      case 'watchSource': watching = data.on; loaded.clear(); break
      case 'sequence': {
        sequence = data.sequence
        assets = data.assets
        for (const [id, file] of Object.entries(data.files)) void sinkFor(id, file)
        const keys = (all: Record<string, LightCopy[]>) => Object.values(all).flat().map((c) => c.key).join()
        if (keys(copies) !== keys(data.copies)) loaded.clear() // Show it again from the other file.
        copies = data.copies
        plan = { ...planSources(sequence), ...(data.captions && { captions: data.captions }) }
        // Everything already loaded is drawn at once; the rest appears when it is ready.
        void loadVisuals(compositor, sequence, plan).then((added) => {
          if (added && sequence && !playing && loaded.size) draw(shown)
        }).catch(fail)
        const ids = new Set(plan.runs.map((r) => r.id))
        compositor.keepSources(ids)
        for (const id of loaded.keys()) if (!ids.has(id)) loaded.delete(id)
        break
      }
      case 'view':
        scale = data.scale
        plain = data.plain
        if (sequence && !playing && loaded.size) draw(shown)
        break
      case 'clear':
        stop()
        compositor.keepSources(new Set())
        loaded.clear()
        if (sequence) compositor.render({ width: sequence.width, height: sequence.height, layers: [], passes: [], overlays: [] })
        sequence = undefined
        plan = { runs: [], runOfClip: new Map() }
        sinks.forEach(({ input }) => input.dispose())
        sinks.clear()
        break
      case 'show': stop(); lastRequest = data.request; void show(data.frame); break
      case 'prepare': {
        stop()
        wanted = null
        playing = true
        openRuns(data.frame)
        // Includes cuts coming up soon: a decoder may have seconds of footage to get through before its first frame.
        await Promise.all([...buffers.values()].map((b) => b.ready))
        post({ type: 'ready', session: data.session })
        break
      }
      case 'clock':
        if (!playing) break
        if (!clock) requestAnimationFrame(tick)
        clock = data
        break
    }
  } catch (error) { fail(error) }
}

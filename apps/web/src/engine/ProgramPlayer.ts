import { expandCompounds, planSources, speechSpans, type Asset, type CaptionPlan, type Sequence } from '@editor/core'
import { AudioPlayer } from './AudioPlayer.ts'
import { soundTiming, type Speech } from './mix.ts'
import type { LightCopy, PreviewEvent, PreviewMessage } from './preview.worker.ts'

/** Everything that decides which footage and sound play when. Equal means only the look has changed. */
const timing = (sequence: Sequence) => JSON.stringify([
  sequence.id, sequence.durationFrames, planSources(sequence).runs.map((r) => r.id),
  soundTiming(sequence), sequence.master?.limiter,
])

const samples = new Float32Array(2048)

/**
 * Plays a cut sequence. The worker decodes and draws; this side plays the audio and owns the clock.
 * The audio clock is the master, so the picture follows the sound and never the reverse.
 */
export class ProgramPlayer {
  onFrame: (frame: number) => void = () => {}
  onPlaying: (playing: boolean) => void = () => {}
  onError: (message: string) => void = () => {}
  /** False while a requested frame is still being decoded. */
  onSettled: (settled: boolean) => void = () => {}
  /** Receives uncropped facecam frames while set. Must close each one. */
  #onSource: ((frame: VideoFrame) => void) | null = null

  #worker = new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module' })
  #audio = new AudioPlayer()
  #sequence: Sequence | null = null
  #files: Record<string, File> = {}
  #speech: Speech = []
  #frame = 0
  #playing = false
  #session = 0
  #request = 0
  #ready = () => {}
  /** Milliseconds since the epoch at which #startFrame is heard. */
  #startedAt = 0
  #startFrame = 0
  #timer: ReturnType<typeof setInterval> | undefined

  constructor(canvas: HTMLCanvasElement) {
    const offscreen = canvas.transferControlToOffscreen()
    this.#post({ type: 'init', canvas: offscreen }, [offscreen])
    this.#worker.onmessage = ({ data }: MessageEvent<PreviewEvent>) => {
      if (data.type === 'ready' && data.session === this.#session) this.#ready()
      if (data.type === 'shown' && data.request === this.#request) this.onSettled(true)
      if (data.type === 'error') { this.pause(); this.onError(data.message) }
      if (data.type === 'source') {
        if (this.#onSource) this.#onSource(data.frame)
        else data.frame.close()
      }
    }
    this.#worker.onerror = (e) => this.onError(e.message)
  }

  get frame() { return this.#frame }
  get playing() { return this.#playing }

  /** Peak level of a track, or of the whole mix, 0–1 and above when clipping. */
  level(trackId?: string): number {
    const meter = this.#playing ? (trackId ? this.#audio.mix?.meter(trackId) : this.#audio.mix?.masterMeter) : undefined
    if (!meter) return 0
    meter.getFloatTimeDomainData(samples)
    return samples.reduce((peak, v) => Math.max(peak, Math.abs(v)), 0)
  }

  /** Lower quality for slow computers, or the plain footage for comparison. */
  setView(scale: number, plain: boolean) { this.#post({ type: 'view', scale, plain }) }

  setSequence(whole: Sequence, assets: Record<string, Asset>, files: Record<string, File>, captions?: CaptionPlan, copies: Record<string, LightCopy[]> = {}) {
    const sequence = expandCompounds(whole)
    const isNew = sequence.id !== this.#sequence?.id
    const wasPlaying = this.#playing && !isNew
    const keepPlaying = wasPlaying && timing(sequence) === timing(this.#sequence!)
    if (this.#playing && !keepPlaying) this.pause()
    this.#sequence = sequence
    this.#files = files
    this.#speech = captions ? speechSpans(captions.cues, sequence) : []
    this.#post({ type: 'sequence', sequence, assets, files, captions, copies })
    this.#audio.mix?.update(sequence)
    if (keepPlaying) return // Changing only the look shouldn't interrupt it.
    this.seek(isNew ? 0 : this.#frame)
    if (wasPlaying) void this.play()
  }

  /** Shows nothing: no Short is selected, or its recording isn't connected. */
  clear() {
    if (!this.#sequence) return
    this.pause()
    this.#sequence = null
    this.#audio.release()
    this.#frame = 0
    this.#post({ type: 'clear' })
    this.onFrame(0)
  }

  seek(frame: number) {
    if (!this.#sequence) return
    const resume = this.#playing
    if (resume) this.#halt()
    this.#frame = Math.max(0, Math.min(this.#sequence.durationFrames - 1, Math.round(frame)))
    this.onFrame(this.#frame)
    this.#show()
    if (resume) void this.play()
  }

  toggle() {
    if (this.#playing) this.pause()
    else void this.play()
  }

  async play() {
    const sequence = this.#sequence
    if (!sequence) return
    if (this.#frame >= sequence.durationFrames - 1) this.#frame = 0
    if (!this.#playing) { this.#playing = true; this.onPlaying(true) }
    const session = ++this.#session
    const from = this.#frame
    const ready = new Promise<void>((resolve) => { this.#ready = resolve })
    this.#post({ type: 'prepare', frame: from, session })
    try {
      const started = await this.#audio.start(sequence, this.#files, this.#speech, from, ready)
      if (!started || session !== this.#session) return
      const { context, zero } = started
      const heardAt = () => performance.timeOrigin + performance.now() + (zero - context.currentTime + (context.outputLatency || 0)) * 1000
      this.#startFrame = from
      this.#startedAt = heardAt()
      this.#post({ type: 'clock', frame: from, at: this.#startedAt })
      const loop = () => {
        if (session !== this.#session) return
        this.#advance()
        requestAnimationFrame(loop)
      }
      requestAnimationFrame(loop)
      this.#timer = setInterval(() => {
        // The two clocks drift apart slowly. Correct only real differences, not measurement noise.
        if (Math.abs(heardAt() - this.#startedAt) > 15) {
          this.#startedAt = heardAt()
          this.#post({ type: 'clock', frame: from, at: this.#startedAt })
        }
        this.#advance() // Animation frames stop in hidden tabs; this still ends playback.
      }, 500)
    } catch (error) {
      if (session !== this.#session) return
      this.pause()
      this.onError(error instanceof Error ? error.message : String(error))
    }
  }

  pause() {
    if (!this.#playing) return
    this.#halt()
    this.#playing = false
    this.onPlaying(false)
    this.#show()
  }

  /** Sends the uncropped facecam source to the crop editor. */
  watchSource(onSource: ((frame: VideoFrame) => void) | null) {
    this.#onSource = onSource
    this.#post({ type: 'watchSource', on: !!onSource })
    if (onSource && !this.#playing && this.#sequence) this.#show()
  }

  dispose() {
    this.#halt()
    this.#audio.dispose()
    this.#worker.terminate()
  }

  #show() {
    this.onSettled(false)
    this.#post({ type: 'show', frame: this.#frame, request: ++this.#request })
  }

  #halt() {
    this.#session++
    clearInterval(this.#timer)
    this.#audio.stop()
  }

  #advance() {
    const { fps, durationFrames, loop } = this.#sequence!
    const elapsed = (performance.timeOrigin + performance.now() - this.#startedAt) / 1000
    const frame = this.#startFrame + Math.max(0, Math.floor((elapsed * fps.num) / fps.den))
    if (loop && frame >= loop.to && this.#startFrame < loop.to) return this.seek(loop.from)
    this.#frame = Math.min(frame, durationFrames - 1)
    this.onFrame(this.#frame)
    if (frame >= durationFrames) this.pause()
  }

  #post(message: PreviewMessage, transfer: Transferable[] = []) {
    this.#worker.postMessage(message, transfer)
  }
}

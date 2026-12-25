import { AudioBufferSink, type Input, type InputAudioTrack } from 'mediabunny'
import { clipEnd, clipSpeed, framesToUs, heardTracks, isWarped, type Clip, type Sequence } from '@editor/core'
import { openInput } from './decode.ts'
import { isHeard, loadSound, Mix, playPiece, warpStretch, type Speech } from './mix.ts'

const AHEAD_SECONDS = 1

/** Schedules a sequence's audio slightly ahead of time. Its clock drives the picture. */
export class AudioPlayer {
  #tracks = new Map<string, { input: Input; track: Promise<InputAudioTrack | null> }>()
  #context: AudioContext | null = null
  #nodes = new Set<AudioBufferSourceNode>()
  #session = 0
  #mix: Mix | null = null

  get mix() { return this.#mix }

  /** Starts playing at a frame once `whenReady` resolves. Returns the context and the exact start time on its clock. */
  async start(sequence: Sequence, files: Record<string, File>, speech: Speech, frame: number, whenReady: Promise<unknown>) {
    const session = ++this.#session
    const seconds = (n: number) => framesToUs(n, sequence.fps) / 1e6
    const lanes = heardTracks(sequence)
      .map((track) => ({ track, clips: track.clips.filter((c) => isHeard(c) && clipEnd(c) > frame) })).filter((l) => l.clips.length)
    const first = lanes.flatMap((l) => l.clips).find((c) => c.assetId)
    const source = first ? await this.#track(first.assetId, files) : null
    // Matching the recording's rate avoids resampling each buffer separately, which can click.
    const sampleRate = source ? await source.getSampleRate() : 48_000
    if (this.#context?.sampleRate !== sampleRate) {
      void this.#context?.close()
      this.#context = new AudioContext({ sampleRate })
    }
    const context = this.#context
    await Promise.all([context.resume(), whenReady])
    if (session !== this.#session) return null

    let begin = (_: number) => {}
    const startAt = new Promise<number>((resolve) => { begin = resolve })
    let mix: Mix | undefined

    /** Plays the clips of one track in order. Calls `buffered` once its first sound is ready, or isn't needed yet. */
    const pump = async (trackId: string, clips: Clip[], buffered: () => void) => {
      for (const clip of clips) {
        const skipped = Math.max(0, frame - clip.startFrame)
        const offset = seconds(clip.startFrame + skipped) - seconds(frame)
        // Don't open a later clip long before it is needed.
        if (offset > AHEAD_SECONDS) buffered()
        await this.#until(offset, await (offset > AHEAD_SECONDS ? startAt : 0), context, session)
        const play = (buffer: AudioBuffer, zero: number, at: number, from: number, length: number) => {
          const speed = clip.content || isWarped(clip) ? 1 : clipSpeed(clip)
          const when = zero + offset + at / speed
          const late = Math.max(0, context.currentTime - when) * speed
          if (length <= late || session !== this.#session) return
          const node = playPiece(context, buffer, mix!.input(trackId), clip, sequence, when + late / speed, from + late, length - late, seconds(skipped) + (at + late) / speed)
          node.onended = () => this.#nodes.delete(node)
          this.#nodes.add(node)
        }
        if (clip.content?.type === 'sound') {
          const buffer = await loadSound(clip.content.soundId)
          buffered()
          const from = clip.sourceInUs / 1e6 + seconds(skipped)
          play(buffer, await startAt, 0, from, Math.min(seconds(clip.durationFrames - skipped), buffer.duration - from))
          continue
        }
        const track = await this.#track(clip.assetId, files)
        if (!track) continue
        if (isWarped(clip)) {
          const start = seconds(skipped)
          const length = seconds(clip.durationFrames) - start
          for (let at = 0; at < length; at++) {
            const buffer = await warpStretch(track, clip, sequence, start + at, Math.min(1, length - at), () => session !== this.#session)
            if (session !== this.#session) return
            buffered()
            const zero = await startAt
            play(buffer, zero, at, 0, buffer.duration)
            await this.#until(offset + at, zero, context, session)
          }
          continue
        }
        const speed = clipSpeed(clip)
        const from = clip.sourceInUs / 1e6 + seconds(skipped) * speed
        const until = clip.sourceInUs / 1e6 + seconds(clip.durationFrames) * speed
        for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(from, until)) {
          if (session !== this.#session) return
          buffered()
          const zero = await startAt
          const lead = Math.max(0, from - timestamp)
          play(buffer, zero, timestamp + lead - from, lead, Math.min(buffer.duration, until - timestamp) - lead)
          await this.#until(offset + (timestamp + lead - from) / speed, zero, context, session)
        }
      }
    }
    await Promise.all(lanes.map(({ track, clips }) => new Promise<void>((buffered) => {
      pump(track.id, clips, buffered).catch((error) => console.error(error)).finally(buffered)
    })))
    if (session !== this.#session) return null
    let zero = 0
    const made = await Mix.create(context, sequence, speech, (s) => zero + s - seconds(frame), () => { zero = context.currentTime + 0.05 })
    if (session !== this.#session) { made.disconnect(); return null }
    this.#mix?.disconnect()
    mix = this.#mix = made
    begin(zero)
    return { context, zero: zero + made.latency }
  }

  stop() {
    this.#session++
    for (const node of this.#nodes) node.stop()
    this.#nodes.clear()
  }

  /** Forgets opened files. */
  release() {
    this.stop()
    this.#tracks.forEach(({ input }) => input.dispose())
    this.#tracks.clear()
  }

  dispose() {
    this.release()
    void this.#context?.close()
  }

  /** Waits until `offset` seconds into playback is close enough to schedule. */
  async #until(offset: number, zero: number, context: AudioContext, session: number) {
    while (session === this.#session && zero && zero + offset - context.currentTime > AHEAD_SECONDS) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }

  #track(assetId: string, files: Record<string, File>) {
    let entry = this.#tracks.get(assetId)
    if (!entry) {
      const input = openInput(files[assetId]!)
      entry = { input, track: input.getPrimaryAudioTrack() }
      this.#tracks.set(assetId, entry)
    }
    return entry.track
  }
}

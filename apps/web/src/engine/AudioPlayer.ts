import { AudioBufferSink, type Input, type InputAudioTrack } from 'mediabunny'
import { audioClips, clipEnd, framesToUs, type Sequence } from '@editor/core'
import { openInput } from './decode.ts'

const AHEAD_SECONDS = 1

/** Schedules a sequence's audio slightly ahead of time. Its clock drives the picture. */
export class AudioPlayer {
  #tracks = new Map<string, { input: Input; track: Promise<InputAudioTrack | null> }>()
  #context: AudioContext | null = null
  #nodes = new Set<AudioBufferSourceNode>()
  #session = 0

  /** Starts playing at a frame once `whenReady` resolves. Returns the context and the exact start time on its clock. */
  async start(sequence: Sequence, files: Record<string, File>, frame: number, whenReady: Promise<unknown>) {
    const session = ++this.#session
    const seconds = (n: number) => framesToUs(n, sequence.fps) / 1e6
    const clips = audioClips(sequence).filter((c) => clipEnd(c) > frame)
    const track = clips[0] ? await this.#track(clips[0].assetId, files) : null
    // Matching the recording's rate avoids resampling each buffer separately, which can click.
    const sampleRate = track ? await track.getSampleRate() : 48_000
    if (this.#context?.sampleRate !== sampleRate) {
      void this.#context?.close()
      this.#context = new AudioContext({ sampleRate })
    }
    const context = this.#context
    await Promise.all([context.resume(), whenReady])
    if (session !== this.#session) return null

    let begin = (_: number) => {}
    const startAt = new Promise<number>((resolve) => { begin = resolve })
    let buffered = () => {}
    const firstBuffer = new Promise<void>((resolve) => { buffered = resolve })

    const pump = async () => {
      for (const clip of clips) {
        const source = await this.#track(clip.assetId, files)
        if (!source) continue
        const skipped = Math.max(0, frame - clip.startFrame)
        const from = clip.sourceInUs / 1e6 + seconds(skipped)
        const until = clip.sourceInUs / 1e6 + seconds(clip.durationFrames)
        const offset = seconds(clip.startFrame + skipped) - seconds(frame)
        // Don't open a later clip long before it is needed.
        if (offset > AHEAD_SECONDS) buffered()
        await this.#until(offset, await (offset > AHEAD_SECONDS ? startAt : 0), context, session)
        for await (const { buffer, timestamp } of new AudioBufferSink(source).buffers(from, until)) {
          if (session !== this.#session) return
          buffered()
          const zero = await startAt
          const lead = Math.max(0, from - timestamp)
          const length = Math.min(buffer.duration, until - timestamp) - lead
          const when = zero + offset + timestamp + lead - from
          const late = Math.max(0, context.currentTime - when)
          if (length > late && session === this.#session) {
            const node = new AudioBufferSourceNode(context, { buffer })
            node.connect(context.destination)
            node.onended = () => this.#nodes.delete(node)
            this.#nodes.add(node)
            node.start(when + late, lead + late, length - late)
          }
          await this.#until(when - zero, zero, context, session)
        }
      }
    }
    pump().catch((error) => console.error(error)).finally(buffered)
    await firstBuffer
    if (session !== this.#session) return null
    const zero = context.currentTime + 0.05
    begin(zero)
    return { context, zero }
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

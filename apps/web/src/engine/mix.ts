import { AudioSampleSink, type InputAudioTrack } from 'mediabunny'
import {
  clipEnd, clipGain, clipSpeed, clipVolumeKey, fromDecibels, framesToUs, hasSteadyGain, heardTracks, isWarped, renderSound, SOUND_RATE, sourceAt, sourceRange,
  type Clip, type Sequence, type Track,
} from '@editor/core'
import { openInput } from './decode.ts'
import { loadItem } from './storage.ts'

/** Stretches in seconds during which someone speaks, for speech-triggered ducking. */
export type Speech = [number, number][]

const DENOISE_SAMPLES = 1024
const COMPRESSOR_SECONDS = 0.006

const needsWorklet = (sequence: Sequence) => heardTracks(sequence).some((t) => t.processing?.denoise || t.duck)
export const isHeard = (c: Clip) => (c.content ? c.content.type === 'sound' : clipSpeed(c) !== 0)

interface Strip { input: GainNode; volume: GainNode; pan: StereoPannerNode; meter: AnalyserNode }

/** The mixer: every track through its own processing into the master. Built the same way live and for export. */
export class Mix {
  /** Seconds between a sound going in and coming out. Equal for all tracks. */
  readonly latency: number
  #strips = new Map<string, Strip>()
  #master: GainNode
  readonly masterMeter: AnalyserNode

  static async create(context: BaseAudioContext, sequence: Sequence, speech: Speech, speechAt: (seconds: number) => number, onReady = () => {}) {
    if (needsWorklet(sequence)) await context.audioWorklet.addModule('/worklets/mix.js')
    onReady() // Loading takes time, so a live start time can only be chosen now.
    return new Mix(context, sequence, speech, speechAt)
  }

  private constructor(context: BaseAudioContext, sequence: Sequence, speech: Speech, speechAt: (seconds: number) => number) {
    const tracks = heardTracks(sequence)
    const delayOf = (t: Track) => (t.processing?.denoise ? DENOISE_SAMPLES / context.sampleRate : 0) + (t.processing?.compressor ? COMPRESSOR_SECONDS : 0)
    const longest = Math.max(0, ...tracks.map(delayOf))
    this.#master = new GainNode(context)
    this.masterMeter = new AnalyserNode(context, { fftSize: 2048 })
    let end: AudioNode = this.#master
    if (sequence.master?.limiter) {
      end = end.connect(new DynamicsCompressorNode(context, { threshold: -3, knee: 0, ratio: 20, attack: 0.002, release: 0.1 }))
      // The browser's compressor adds make-up gain. Take it back, so the limiter only ever lowers.
      end = end.connect(new GainNode(context, { gain: fromDecibels(-1.7) }))
    }
    end.connect(this.masterMeter)
    end.connect(context.destination)
    this.latency = longest + (sequence.master?.limiter ? COMPRESSOR_SECONDS : 0)

    const processed = new Map<Track, AudioNode>()
    const volumes = new Map<Track, GainNode>()
    for (const track of tracks) {
      const p = track.processing ?? {}
      const input = new GainNode(context, { channelCount: 2, channelCountMode: 'explicit' })
      let node: AudioNode = input
      const add = (next: AudioNode) => { node = node.connect(next) }
      if (p.highpass) add(new BiquadFilterNode(context, { type: 'highpass', frequency: 85 }))
      if (p.lowpass) add(new BiquadFilterNode(context, { type: 'lowpass', frequency: 9000 }))
      if (p.denoise) add(new AudioWorkletNode(context, 'denoise', { outputChannelCount: [2], processorOptions: { strength: p.denoise } }))
      if (p.bass) add(new BiquadFilterNode(context, { type: 'lowshelf', frequency: 160, gain: p.bass }))
      if (p.presence) add(new BiquadFilterNode(context, { type: 'peaking', frequency: 3200, Q: 0.8, gain: p.presence }))
      if (p.compressor) {
        add(new DynamicsCompressorNode(context, { threshold: -24, knee: 12, ratio: 4, attack: 0.005, release: 0.15 }))
      }
      const wait = longest - delayOf(track)
      if (wait > 0) add(new DelayNode(context, { maxDelayTime: 1, delayTime: wait }))
      processed.set(track, node)
      const volume = new GainNode(context)
      volumes.set(track, volume)
      const pan = new StereoPannerNode(context)
      const meter = new AnalyserNode(context, { fftSize: 2048 })
      volume.connect(pan).connect(this.#master)
      pan.connect(meter)
      this.#strips.set(track.id, { input, volume, pan, meter })
    }
    const original = tracks.find((t) => t.clips.some((c) => c.assetId))
    for (const track of tracks) {
      const from = processed.get(track)!
      const to = volumes.get(track)!
      const { duck } = track
      const key = duck && (duck.trigger === 'speech' ? speechKey(context, speech, (s) => speechAt(s) + longest) : original !== track && original ? processed.get(original)! : null)
      if (!duck || !key) { from.connect(to); continue }
      const ducker = new AudioWorkletNode(context, 'duck', { numberOfInputs: 2, outputChannelCount: [2], processorOptions: duck })
      from.connect(ducker, 0, 0)
      key.connect(ducker, 0, 1)
      ducker.connect(to)
    }
    this.update(sequence)
  }

  /** Volumes and panning change without interrupting playback. */
  update(sequence: Sequence) {
    const at = this.#master.context.currentTime
    const set = (param: AudioParam, value: number) => (at ? param.setTargetAtTime(value, at, 0.01) : param.setValueAtTime(value, 0))
    set(this.#master.gain, sequence.master?.volume ?? 1)
    for (const track of sequence.tracks) {
      const strip = this.#strips.get(track.id)
      if (!strip) continue
      set(strip.volume.gain, track.volume ?? 1)
      set(strip.pan.pan, track.pan ?? 0)
    }
  }

  input(trackId: string) { return this.#strips.get(trackId)!.input }
  meter(trackId: string) { return this.#strips.get(trackId)?.meter }

  disconnect() {
    this.#master.disconnect()
    this.#strips.forEach(({ input, volume, pan }) => { input.disconnect(); volume.disconnect(); pan.disconnect() })
  }
}

function speechKey(context: BaseAudioContext, speech: Speech, at: (seconds: number) => number) {
  const node = new ConstantSourceNode(context, { offset: 0 })
  for (const [from, to] of speech) {
    if (at(to) <= context.currentTime) continue
    node.offset.setValueAtTime(1, Math.max(context.currentTime, at(from)))
    node.offset.setValueAtTime(0, at(to))
  }
  node.start()
  return node
}

/** Everything about the sound that needs playback to restart when it changes. */
export const soundTiming = (sequence: Sequence) => heardTracks(sequence).map((t) => [t.id, t.processing, t.duck, t.clips.map((c) => [
  c.assetId, c.content, c.startFrame, c.durationFrames, c.sourceInUs, c.speed, c.curve, clipVolumeKey(c),
])])

/** Connects a piece of a clip, following its volume and fades. `local` is in seconds from the start of the clip. */
export function playPiece(context: BaseAudioContext, buffer: AudioBuffer, to: AudioNode, clip: Clip, sequence: Sequence, when: number, offset: number, length: number, local: number) {
  const speed = clip.content || isWarped(clip) ? 1 : clipSpeed(clip)
  const node = new AudioBufferSourceNode(context, { buffer, playbackRate: speed })
  const heard = length / speed
  if (hasSteadyGain(clip) && (clip.volume ?? 1) === 1) node.connect(to)
  else {
    const gain = new GainNode(context)
    const rate = sequence.fps.num / sequence.fps.den
    const points = Math.max(2, Math.ceil(heard * 100) + 1)
    if (hasSteadyGain(clip)) gain.gain.value = clip.volume!
    else gain.gain.setValueCurveAtTime(Float32Array.from({ length: points }, (_, i) => clipGain(clip, (local + (i / (points - 1)) * heard) * rate)), when, heard)
    node.connect(gain).connect(to)
  }
  node.start(when, offset, length)
  return node
}

// --- Sounds that aren't part of a recording

const sounds = new Map<string, Promise<AudioBuffer>>()

/** A built-in sound, or one the user added. */
export function loadSound(soundId: string): Promise<AudioBuffer> {
  let found = sounds.get(soundId)
  if (!found) {
    found = (async () => {
      if (soundId.startsWith('builtin:')) {
        const samples = renderSound(soundId)
        const buffer = new AudioBuffer({ length: samples.length, sampleRate: SOUND_RATE, numberOfChannels: 1 })
        buffer.copyToChannel(samples, 0)
        return buffer
      }
      const blob = await loadItem(soundId)
      if (!blob) throw new Error('A sound used in this Short is missing from this browser.')
      return new OfflineAudioContext(2, 1, SOUND_RATE).decodeAudioData(await blob.arrayBuffer())
    })()
    found.catch(() => sounds.delete(soundId))
    sounds.set(soundId, found)
  }
  return found
}

// --- Rendering for export

/** Decodes a stretch of a recording into one continuous buffer, with silence where it has none. */
export async function decodeStretch(track: InputAudioTrack, from: number, until: number, canceled = () => false): Promise<AudioBuffer> {
  const sampleRate = await track.getSampleRate()
  const numberOfChannels = await track.getNumberOfChannels()
  const length = Math.max(1, Math.round((until - from) * sampleRate))
  const buffer = new AudioBuffer({ length, sampleRate, numberOfChannels })
  const tolerance = sampleRate * 0.02 // Container timestamps are often rounded to a millisecond.
  let written = -Infinity
  for await (const sample of new AudioSampleSink(track).samples(from, until)) {
    if (canceled()) { sample.close(); break }
    let position = Math.round((sample.timestamp - from) * sampleRate)
    if (Math.abs(position - written) <= tolerance) position = written
    const skip = Math.max(0, -position)
    const count = Math.min(sample.numberOfFrames - skip, length - position - skip)
    if (count > 0) {
      const values = new Float32Array(count)
      for (let c = 0; c < numberOfChannels; c++) {
        sample.copyTo(values, { planeIndex: c, format: 'f32-planar', frameOffset: skip, frameCount: count })
        buffer.copyToChannel(values, c, position + skip)
      }
    }
    written = position + sample.numberOfFrames
    sample.close()
  }
  return buffer
}

/** Decoded on both sides of a stretch: the first sound after opening a file is never quite right. */
const MARGIN = 0.1

/**
 * The sound of a clip played backwards or at a changing speed, ready to be played at normal speed.
 * `local` and `seconds` count from the start of the clip, in time on the timeline.
 */
export async function warpStretch(track: InputAudioTrack, clip: Clip, sequence: Sequence, local: number, seconds: number, canceled = () => false): Promise<AudioBuffer> {
  const rate = sequence.fps.num / sequence.fps.den
  const position = (s: number) => sourceAt(clip, s * rate, sequence.fps) / 1e6
  const [a, b] = [position(local), position(local + seconds)]
  const from = Math.min(a, b) - MARGIN
  const source = await decodeStretch(track, from, Math.max(a, b) + MARGIN, canceled)
  const { sampleRate, numberOfChannels } = source
  const length = Math.max(1, Math.round(seconds * sampleRate))
  const result = new AudioBuffer({ length, sampleRate, numberOfChannels })
  // The speed changes slowly, so working out the exact place now and then is enough.
  const STEP = 64
  const places = Float64Array.from({ length: Math.ceil(length / STEP) + 1 }, (_, i) => (position(local + (i * STEP) / sampleRate) - from) * sampleRate)
  for (let c = 0; c < numberOfChannels; c++) {
    const input = source.getChannelData(c)
    const output = result.getChannelData(c)
    for (let i = 0; i < length; i++) {
      const k = Math.floor(i / STEP)
      const at = places[k]! + ((places[k + 1]! - places[k]!) * (i % STEP)) / STEP
      const n = Math.floor(at)
      output[i] = (input[n] ?? 0) * (1 - (at - n)) + (input[n + 1] ?? 0) * (at - n)
    }
  }
  return result
}

export const MIX_CHUNK_SECONDS = 20
/** Filters and duckers need a moment to settle before the part that is kept. */
const WARM_UP = 1

export class MixRenderer {
  #tracks = new Map<string, Promise<InputAudioTrack | null>>()
  #inputs: ReturnType<typeof openInput>[] = []
  readonly sequence: Sequence
  #files: Record<string, File>
  #speech: Speech
  canceled = false

  constructor(sequence: Sequence, files: Record<string, File>, speech: Speech) {
    this.sequence = sequence
    this.#files = files
    this.#speech = speech
  }

  get seconds() { return framesToUs(this.sequence.durationFrames, this.sequence.fps) / 1e6 }

  async sampleRate(): Promise<number> {
    const first = heardTracks(this.sequence).flatMap((t) => t.clips).find((c) => c.assetId && isHeard(c))
    const rate = first ? await (await this.#track(first.assetId))?.getSampleRate() : undefined
    return rate === 44_100 || rate === 48_000 ? rate : SOUND_RATE
  }

  /** Mixes part of the Short. Returns two channels. */
  async render(fromSeconds: number, seconds: number, sampleRate: number): Promise<Float32Array<ArrayBuffer>[]> {
    const { sequence } = this
    const start = Math.max(0, fromSeconds - WARM_UP)
    const lead = Math.round((fromSeconds - start) * sampleRate)
    const wanted = Math.round(seconds * sampleRate)
    const context = new OfflineAudioContext(2, lead + wanted + Math.ceil(0.2 * sampleRate), sampleRate)
    const mix = await Mix.create(context, sequence, this.#speech, (s) => Math.max(0, s - start))
    const end = fromSeconds + seconds
    const at = (frames: number) => framesToUs(frames, sequence.fps) / 1e6
    await Promise.all(heardTracks(sequence).flatMap((track) => track.clips.filter(isHeard).map(async (clip) => {
      const [clipFrom, clipTo] = [at(clip.startFrame), at(clipEnd(clip))]
      if (clipTo <= start || clipFrom >= end) return
      const local = Math.max(0, start - clipFrom)
      const length = Math.min(clipTo, end) - clipFrom - local
      const when = clipFrom + local - start
      if (clip.content?.type === 'sound') {
        const buffer = await loadSound(clip.content.soundId)
        const offset = clip.sourceInUs / 1e6 + local
        if (offset < buffer.duration) playPiece(context, buffer, mix.input(track.id), clip, sequence, when, offset, Math.min(length, buffer.duration - offset), local)
        return
      }
      const source = await this.#track(clip.assetId)
      if (!source) return
      if (isWarped(clip)) {
        playPiece(context, await warpStretch(source, clip, sequence, local, length, () => this.canceled), mix.input(track.id), clip, sequence, when, 0, length, local)
        return
      }
      const speed = clipSpeed(clip)
      const from = clip.sourceInUs / 1e6 + local * speed
      const buffer = await decodeStretch(source, from, from + length * speed, () => this.canceled)
      playPiece(context, buffer, mix.input(track.id), clip, sequence, when, 0, buffer.duration, local)
    })))
    const result = await context.startRendering()
    const skip = lead + Math.round(mix.latency * sampleRate)
    return [0, 1].map((c) => result.getChannelData(c).slice(skip, skip + wanted))
  }

  #track(assetId: string) {
    let found = this.#tracks.get(assetId)
    if (!found) {
      const input = openInput(this.#files[assetId]!)
      this.#inputs.push(input)
      found = input.getPrimaryAudioTrack()
      this.#tracks.set(assetId, found)
    }
    return found
  }

  dispose() { this.#inputs.forEach((i) => i.dispose()) }
}

/** Loudest sample of a clip's sound, for normalising. */
export async function clipPeak(clip: Clip, sequence: Sequence, file: File | null): Promise<number> {
  let buffer: AudioBuffer
  let [from, to] = [0, Infinity]
  if (clip.content?.type === 'sound') {
    buffer = await loadSound(clip.content.soundId)
    from = clip.sourceInUs / 1e6
    to = from + framesToUs(clip.durationFrames, sequence.fps) / 1e6
  } else {
    using input = openInput(file!)
    const track = await input.getPrimaryAudioTrack()
    if (!track) return 0
    const [start, end] = sourceRange(clip, sequence.fps).map((us) => us / 1e6) as [number, number]
    buffer = await decodeStretch(track, start, Math.min(end, start + 600))
  }
  let peak = 0
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = Math.floor(from * buffer.sampleRate); i < Math.min(data.length, to * buffer.sampleRate); i++) peak = Math.max(peak, Math.abs(data[i]!))
  }
  return peak
}

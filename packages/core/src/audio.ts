import type { Clip, Sequence } from './model.ts'
import { keyed } from './anim.ts'

/** Loudness of a clip some frames in, from its volume, volume keyframes and fades. */
export function clipGain(clip: Clip, local: number): number {
  let gain = keyed(clip, 'volume', local, clip.volume ?? 1)
  if (clip.fadeInFrames) gain *= Math.min(1, Math.max(0, local / clip.fadeInFrames))
  if (clip.fadeOutFrames) gain *= Math.min(1, Math.max(0, (clip.durationFrames - local) / clip.fadeOutFrames))
  return Math.max(0, gain)
}
export const hasSteadyGain = (clip: Clip) => !clip.keys?.volume && !clip.fadeInFrames && !clip.fadeOutFrames

export const toDecibels = (gain: number) => (gain <= 0 ? -Infinity : 20 * Math.log10(gain))
export const fromDecibels = (db: number) => 10 ** (db / 20)

/*
 * The volume line on the timeline. 100% sits at 70% of the height, which leaves the middle of a clip free for
 * dragging it. The top is 400% (+12 dB), the bottom is silence, and each step up sounds about equally much louder.
 */
const LINE_MAX = 4
const LINE_CURVE = Math.log(LINE_MAX) / -Math.log(0.7)
/** Height of the line for a volume, 0 at the bottom and 1 at the top. Above 1 when a clip was made louder than the line shows. */
export const volumeToHeight = (volume: number) => (Math.max(0, volume) / LINE_MAX) ** (1 / LINE_CURVE)
/** Volume at a height of the line, in tenths of a decibel. */
export function heightToVolume(height: number): number {
  const db = Math.round(toDecibels(LINE_MAX * Math.max(0, height) ** LINE_CURVE) * 10) / 10
  return db < -60 ? 0 : fromDecibels(db)
}

/** Stretches of a Short in which someone speaks, in seconds, with short pauses closed. */
export function speechSpans(cues: { words: { startFrame: number; endFrame: number }[] }[], sequence: Sequence): [number, number][] {
  const spans: [number, number][] = []
  const at = (frame: number) => (frame * sequence.fps.den) / sequence.fps.num
  for (const word of cues.flatMap((c) => c.words).sort((a, b) => a.startFrame - b.startFrame)) {
    const last = spans.at(-1)
    if (last && at(word.startFrame) - last[1] < 0.35) last[1] = Math.max(last[1], at(word.endFrame))
    else spans.push([at(word.startFrame), at(word.endFrame)])
  }
  return spans
}

/** Changes whenever a clip would sound different in volume. */
/** Whether a piece of a recording must be worked out sample by sample instead of just played faster or slower. */
export const isWarped = (c: Clip) => !c.content && (clipSpeedOf(c) < 0 || !!c.curve?.length)
const clipSpeedOf = (c: Clip) => c.speed ?? 1
export const clipVolumeKey = (c: Clip) => [c.volume, c.fadeInFrames, c.fadeOutFrames, c.keys?.volume]

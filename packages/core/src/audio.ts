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
export const clipVolumeKey = (c: Clip) => [c.volume, c.fadeInFrames, c.fadeOutFrames, c.keys?.volume]

import type { Fps, SpeedPoint } from './model.ts'

/*
 * Which moment of a recording a clip shows at each of its frames.
 *
 * `sourceInUs` is the position at the clip's first frame. `speed` moves on from there: 2 is twice as fast, 0 holds a
 * frame and -1 plays backwards. A speed curve is tied to the recording, not to the clip, so cutting or trimming a clip
 * never changes what the rest of it does. Between two points the speed changes evenly along the recording.
 */

export interface Playing { sourceInUs: number; speed?: number; curve?: SpeedPoint[] }

export const MIN_CURVE_SPEED = 0.1
export const MAX_CURVE_SPEED = 8
const FLAT = 1e-6

/** Microseconds of playing time up to a position in the recording, at speed 1. Only differences mean something. */
function playedAt(curve: SpeedPoint[] | undefined, us: number): number {
  if (!curve?.length) return us
  const first = curve[0]!
  if (us <= first.us) return first.us + (us - first.us) / first.speed
  let played = first.us
  for (let i = 1; i < curve.length; i++) {
    const [a, b] = [curve[i - 1]!, curve[i]!]
    const slope = (b.speed - a.speed) / (b.us - a.us)
    const to = Math.min(us, b.us) - a.us
    played += Math.abs(b.speed - a.speed) < FLAT ? to / a.speed : Math.log(1 + (slope * to) / a.speed) / slope
    if (us <= b.us) return played
  }
  const last = curve.at(-1)!
  return played + (us - last.us) / last.speed
}

/** The reverse of `playedAt`. */
function positionAt(curve: SpeedPoint[] | undefined, played: number): number {
  if (!curve?.length) return played
  const first = curve[0]!
  let left = played - first.us
  if (left <= 0) return first.us + left * first.speed
  for (let i = 1; i < curve.length; i++) {
    const [a, b] = [curve[i - 1]!, curve[i]!]
    const slope = (b.speed - a.speed) / (b.us - a.us)
    const flat = Math.abs(b.speed - a.speed) < FLAT
    const length = flat ? (b.us - a.us) / a.speed : Math.log(b.speed / a.speed) / slope
    if (left <= length) return a.us + (flat ? left * a.speed : (a.speed * Math.expm1(slope * left)) / slope)
    left -= length
  }
  const last = curve.at(-1)!
  return last.us + left * last.speed
}

/** Position in the recording some frames into a clip, in microseconds. Also works before its start and after its end. */
export function sourceAt(clip: Playing, frames: number, fps: Fps): number {
  const us = ((frames * fps.den * 1e6) / fps.num) * (clip.speed ?? 1)
  return clip.curve?.length ? positionAt(clip.curve, playedAt(clip.curve, clip.sourceInUs) + us) : clip.sourceInUs + us
}

/** Frames into a clip at which it reaches a position in the recording. Not a whole number. Speed must not be 0. */
export const framesAt = (clip: Playing, us: number, fps: Fps): number =>
  ((playedAt(clip.curve, us) - playedAt(clip.curve, clip.sourceInUs)) * fps.num) / (fps.den * 1e6 * (clip.speed ?? 1))

/** The part of the recording a clip shows, earliest first. */
export function sourceRange(clip: Playing & { durationFrames: number }, fps: Fps): [number, number] {
  const end = sourceAt(clip, clip.durationFrames, fps)
  return end < clip.sourceInUs ? [end, clip.sourceInUs] : [clip.sourceInUs, end]
}

/** Speed at a position of the recording, without direction. */
export function curveSpeed(curve: SpeedPoint[], us: number): number {
  const next = curve.findIndex((p) => p.us > us)
  if (next === 0) return curve[0]!.speed
  if (next < 0) return curve.at(-1)?.speed ?? 1
  const [a, b] = [curve[next - 1]!, curve[next]!]
  return a.speed + ((b.speed - a.speed) * (us - a.us)) / (b.us - a.us)
}

/** Sorted, at least a millisecond apart, and within the speeds that work. */
export function tidyCurve(points: SpeedPoint[]): SpeedPoint[] {
  const sorted = points.map((p) => ({ us: Math.round(p.us), speed: Math.min(MAX_CURVE_SPEED, Math.max(MIN_CURVE_SPEED, p.speed)) })).sort((a, b) => a.us - b.us)
  return sorted.filter((p, i) => i === 0 || p.us - sorted[i - 1]!.us >= 1000)
}

/** Equal for clips that run through a recording in the same way, so one can continue the other. */
export const rateKey = (clip: { speed?: number; curve?: SpeedPoint[] }) => `${clip.speed ?? 1}${clip.curve?.length ? JSON.stringify(clip.curve) : ''}`

/** Ready-made curves. `at` is the share of the clip's recording. */
export const SPEED_CURVES: { id: string; name: string; points: { at: number; speed: number }[] }[] = [
  { id: 'hit', name: 'Slow on the hit', points: [{ at: 0, speed: 1.6 }, { at: 0.38, speed: 1.6 }, { at: 0.46, speed: 0.3 }, { at: 0.56, speed: 0.3 }, { at: 0.66, speed: 1.6 }, { at: 1, speed: 1.6 }] },
  { id: 'rush', name: 'Rush to the end', points: [{ at: 0, speed: 0.6 }, { at: 1, speed: 3 }] },
  { id: 'land', name: 'Fast, then slow', points: [{ at: 0, speed: 3 }, { at: 0.55, speed: 1 }, { at: 1, speed: 0.5 }] },
  { id: 'jump', name: 'Skip the middle', points: [{ at: 0, speed: 1 }, { at: 0.2, speed: 1 }, { at: 0.32, speed: 5 }, { at: 0.68, speed: 5 }, { at: 0.8, speed: 1 }, { at: 1, speed: 1 }] },
]

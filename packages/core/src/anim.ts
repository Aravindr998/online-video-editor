import type { Bezier, Clip, Ease, Keyframe, KeyProp } from './model.ts'

const outBounce = (t: number) => {
  if (t < 1 / 2.75) return 7.5625 * t * t
  if (t < 2 / 2.75) return 7.5625 * (t -= 1.5 / 2.75) * t + 0.75
  if (t < 2.5 / 2.75) return 7.5625 * (t -= 2.25 / 2.75) * t + 0.9375
  return 7.5625 * (t -= 2.625 / 2.75) * t + 0.984375
}

/** Handles that draw the simple eases, for changing them by hand. The others have no such shape. */
export const EASE_CURVES: Partial<Record<Ease, Bezier>> = {
  linear: [1 / 3, 1 / 3, 2 / 3, 2 / 3], in: [0.32, 0, 0.67, 0], out: [0.33, 1, 0.68, 1], inOut: [0.65, 0, 0.35, 1],
}

/** Progress along a curve from 0,0 to 1,1 at a time. */
export function bezier([x1, y1, x2, y2]: Bezier, t: number): number {
  const at = (a: number, b: number, u: number) => 3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u * u * b + u ** 3
  // Time only ever moves forward along the curve, so halving the range always finds the place.
  let [low, high] = [0, 1]
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2
    if (at(x1, x2, middle) < t) low = middle
    else high = middle
  }
  return at(y1, y2, (low + high) / 2)
}

export function ease(kind: Ease, t: number, curve?: Bezier): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  switch (kind) {
    case 'linear': return t
    case 'in': return t ** 3
    case 'out': return 1 - (1 - t) ** 3
    case 'inOut': return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2
    case 'hold': return 0
    case 'bounce': return outBounce(t)
    case 'bezier': return bezier(curve ?? EASE_CURVES.inOut!, t)
    case 'elastic': return 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1
  }
}

export const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** Value of a keyframed property, or the fallback when it has none. */
export function keyed(clip: Clip, prop: KeyProp, local: number, fallback: number): number {
  const keys = clip.keys?.[prop]
  if (!keys?.length) return fallback
  if (local <= keys[0]!.frame) return keys[0]!.value
  const next = keys.findIndex((k) => k.frame > local)
  if (next < 0) return keys.at(-1)!.value
  const [a, b] = [keys[next - 1]!, keys[next]!]
  return mix(a.value, b.value, ease(a.ease, (local - a.frame) / (b.frame - a.frame), a.curve))
}

/** Adds, replaces or (with a null value) removes the keyframe at a frame of the clip. */
export function setKey(clip: Clip, prop: KeyProp, frame: number, value: number | null, how: Ease = 'inOut'): Clip {
  const old = clip.keys?.[prop] ?? []
  const next: Keyframe[] = old.filter((k) => k.frame !== frame)
  if (value !== null) next.push({ ease: how, ...old.find((k) => k.frame === frame), frame, value })
  const keys = { ...clip.keys }
  if (next.length) keys[prop] = next.sort((a, b) => a.frame - b.frame)
  else delete keys[prop]
  const { keys: _, ...rest } = clip
  return Object.keys(keys).length ? { ...rest, keys } : rest
}

/** Keeps keyframes on the same moment when the start of a clip moves by `frames`. */
export function shiftKeys(clip: Clip, frames: number): Clip {
  if (!clip.keys || !frames) return clip
  return {
    ...clip,
    keys: Object.fromEntries(Object.entries(clip.keys).map(([prop, keys]) =>
      [prop, keys.map((k) => ({ ...k, frame: k.frame - frames }))])),
  }
}

/** The same text always gives the same number, so previews and exports shake alike. */
export function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return (h >>> 0) / 4294967296
}

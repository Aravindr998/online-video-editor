import type { Clip, Content, EffectTarget, LayoutTransition, Rect, Sequence } from './model.ts'
import { ease, hash, keyed } from './anim.ts'

/** Moves or tints one layer. Offsets are fractions of the layer's own box. */
export interface LayerFx {
  /** Camera inside the box: zooms and pans the picture, never showing an edge. */
  zoom: number; panX: number; panY: number
  /** The box itself. */
  moveX: number; moveY: number; scaleX: number; scaleY: number; rotate: number
  exposure: number; saturation: number
}

/** Changes the finished picture inside an area. All strengths are 0 when unused. */
export interface Pass {
  /** Canvas pixels. */
  area: Rect
  /** Rounded corners of the area, in canvas pixels. */
  radius: number
  /** How many layers it changes, from the back. Layers in front of those are drawn after it and stay untouched. */
  after: number
  zoom: number; panX: number; panY: number; rotate: number
  rgbSplit: number; pixelate: number; blurX: number; blurY: number; radial: number; glitch: number; wave: number; waveAt: number
  flash: [number, number, number, number]
  vignette: number; exposure: number; saturation: number; hue: number; glow: number; bars: number
  seed: number
}

export const noFx = (): LayerFx => ({ zoom: 1, panX: 0, panY: 0, moveX: 0, moveY: 0, scaleX: 1, scaleY: 1, rotate: 0, exposure: 0, saturation: 0 })
export const noPass = (area: Rect): Pass => ({
  area, radius: 0, after: 0, zoom: 1, panX: 0, panY: 0, rotate: 0, rgbSplit: 0, pixelate: 0, blurX: 0, blurY: 0, radial: 0, glitch: 0, wave: 0, waveAt: 0,
  flash: [0, 0, 0, 0], vignette: 0, exposure: 0, saturation: 0, hue: 0, glow: 0, bars: 0, seed: 0,
})

interface Moment {
  /** 0–1 through the effect. */
  t: number
  seconds: number
  /** Strength, normally 0–1 and up to 2. */
  k: number
  speed: number
  /** Radians. */
  angle: number
  seed: number
}
type Kind = 'Impact' | 'Zoom' | 'Movement' | 'Look' | 'Transition'
export interface EffectType {
  id: string
  name: string
  kind: Kind
  seconds: number
  target: EffectTarget
  /** Uses the speed and direction settings. */
  speed?: true
  direction?: true
  layer?(m: Moment, fx: LayerFx): void
  pass?(m: Moment, p: Pass): void
}

const decay = (t: number) => (1 - t) ** 2
/** Up and back down, holding in between. */
const swell = (t: number, edge = 0.2) => ease('inOut', Math.min(1, t / edge, (1 - t) / edge))
const { sin, cos, PI, max } = Math
/** Smooth, repeatable wobble between -1 and 1. */
const wobble = (seconds: number, seed: number) =>
  (sin(seconds * 53 + seed * 40) + sin(seconds * 83 + seed * 90) * 0.7 + sin(seconds * 31 + seed * 15) * 0.5) / 2.2

const shake = (m: Moment, o: { zoom: number; panX: number; panY: number }, size: number, fade: number) => {
  const s = m.seconds * m.speed
  o.zoom *= 1 + size * 2 * fade
  o.panX += wobble(s, m.seed) * size * fade
  o.panY += wobble(s + 7, m.seed + 0.3) * size * fade
}

export const EFFECTS: EffectType[] = [
  // Impact
  { id: 'hit', name: 'Hit impact', kind: 'Impact', seconds: 0.45, target: 'all', speed: true, pass: (m, p) => {
    shake(m, p, 0.03 * m.k, decay(m.t))
    p.zoom *= 1 + 0.12 * m.k * decay(m.t)
    p.rgbSplit += 0.012 * m.k * decay(m.t)
    p.flash = [1, 1, 1, max(p.flash[3], 0.55 * m.k * max(0, 1 - m.t * 5))]
  } },
  { id: 'punch', name: 'Punch zoom', kind: 'Impact', seconds: 0.5, target: 'all', pass: (m, p) => { p.zoom *= 1 + 0.25 * m.k * decay(m.t) },
    layer: (m, f) => { f.zoom *= 1 + 0.4 * m.k * decay(m.t) } },
  { id: 'shake', name: 'Camera shake', kind: 'Impact', seconds: 0.6, target: 'all', speed: true,
    pass: (m, p) => { shake(m, p, 0.035 * m.k, 1 - m.t); p.rotate += wobble(m.seconds * m.speed, m.seed + 0.7) * 0.02 * m.k * (1 - m.t) },
    layer: (m, f) => shake(m, f, 0.06 * m.k, 1 - m.t) },
  { id: 'shockwave', name: 'Shockwave', kind: 'Impact', seconds: 0.7, target: 'all', pass: (m, p) => { p.wave += 0.05 * m.k * (1 - m.t); p.waveAt = m.t } },
  { id: 'flash', name: 'White flash', kind: 'Impact', seconds: 0.25, target: 'all', pass: (m, p) => { p.flash = [1, 1, 1, m.k * 0.9 * decay(m.t)] } },
  { id: 'red-flash', name: 'Red flash', kind: 'Impact', seconds: 0.4, target: 'all', pass: (m, p) => { p.flash = [0.95, 0.05, 0.05, m.k * 0.6 * decay(m.t)] } },
  { id: 'exposure', name: 'Exposure boost', kind: 'Impact', seconds: 0.4, target: 'all', pass: (m, p) => { p.exposure += 1.5 * m.k * decay(m.t) },
    layer: (m, f) => { f.exposure += 1.5 * m.k * decay(m.t) } },
  { id: 'vignette', name: 'Impact vignette', kind: 'Impact', seconds: 0.8, target: 'all', pass: (m, p) => { p.vignette += 0.9 * m.k * swell(m.t, 0.25) } },
  // Zoom and size
  { id: 'zoom-quick', name: 'Quick zoom', kind: 'Zoom', seconds: 1.2, target: 'facecam', pass: (m, p) => { p.zoom *= 1 + 0.35 * m.k * swell(m.t, 0.12) },
    layer: (m, f) => { f.zoom *= 1 + 0.45 * m.k * swell(m.t, 0.12) } },
  { id: 'zoom-slow', name: 'Dramatic zoom', kind: 'Zoom', seconds: 2.5, target: 'facecam', pass: (m, p) => { p.zoom *= 1 + 0.5 * m.k * m.t },
    layer: (m, f) => { f.zoom *= 1 + 0.7 * m.k * m.t } },
  { id: 'zoom-in', name: 'Smooth zoom in and out', kind: 'Zoom', seconds: 2, target: 'gameplay', pass: (m, p) => { p.zoom *= 1 + 0.4 * m.k * swell(m.t, 0.35) },
    layer: (m, f) => { f.zoom *= 1 + 0.6 * m.k * swell(m.t, 0.35) } },
  { id: 'zoom-out', name: 'Zoom out', kind: 'Zoom', seconds: 0.8, target: 'gameplay', pass: (m, p) => { p.zoom *= 1 + 0.6 * m.k * (1 - ease('out', m.t)) },
    layer: (m, f) => { f.zoom *= 1 + 0.8 * m.k * (1 - ease('out', m.t)) } },
  { id: 'enlarge', name: 'Enlarge', kind: 'Zoom', seconds: 1.2, target: 'facecam', pass: (m, p) => { p.zoom *= 1 + 0.2 * m.k * swell(m.t, 0.15) },
    layer: (m, f) => { const s = 1 + 0.35 * m.k * swell(m.t, 0.15); f.scaleX *= s; f.scaleY *= s } },
  // Movement
  { id: 'pop', name: 'Pop up', kind: 'Movement', seconds: 0.5, target: 'facecam', layer: (m, f) => { const s = 1 - m.k + m.k * ease('elastic', m.t); f.scaleX *= max(0, s); f.scaleY *= max(0, s) } },
  { id: 'bounce', name: 'Bounce', kind: 'Movement', seconds: 0.8, target: 'facecam', speed: true, layer: (m, f) => { f.moveY -= Math.abs(sin(m.t * PI * 3 * m.speed)) * 0.15 * m.k * (1 - m.t) } },
  { id: 'slide-in', name: 'Slide in', kind: 'Movement', seconds: 0.5, target: 'facecam', direction: true, layer: (m, f) => {
    f.moveX += cos(m.angle) * 1.6 * (1 - ease('out', m.t)); f.moveY += sin(m.angle) * 1.6 * (1 - ease('out', m.t)) } },
  { id: 'slide-out', name: 'Slide out', kind: 'Movement', seconds: 0.5, target: 'facecam', direction: true, layer: (m, f) => {
    f.moveX += cos(m.angle) * 1.6 * ease('in', m.t); f.moveY += sin(m.angle) * 1.6 * ease('in', m.t) } },
  { id: 'squash', name: 'Squash and stretch', kind: 'Movement', seconds: 0.7, target: 'facecam', speed: true, layer: (m, f) => {
    const s = sin(m.t * PI * 4 * m.speed) * 0.2 * m.k * (1 - m.t); f.scaleX *= 1 + s; f.scaleY *= 1 - s } },
  { id: 'spin', name: 'Spin', kind: 'Movement', seconds: 0.7, target: 'facecam', layer: (m, f) => { f.rotate += 360 * ease('inOut', m.t) * Math.max(1, Math.round(m.k)) } },
  { id: 'wiggle', name: 'Wiggle', kind: 'Movement', seconds: 0.8, target: 'facecam', speed: true, layer: (m, f) => { f.rotate += sin(m.seconds * 28 * m.speed) * 8 * m.k * (1 - m.t) } },
  // Look
  { id: 'rgb', name: 'RGB split', kind: 'Look', seconds: 0.5, target: 'all', pass: (m, p) => { p.rgbSplit += 0.02 * m.k * swell(m.t) } },
  { id: 'glitch', name: 'Glitch', kind: 'Look', seconds: 0.5, target: 'all', speed: true, pass: (m, p) => {
    p.glitch += m.k; p.rgbSplit += 0.01 * m.k; p.seed = Math.floor(m.seconds * 14 * m.speed) + m.seed * 100 } },
  { id: 'pixelate', name: 'Pixelate', kind: 'Look', seconds: 0.8, target: 'gameplay', pass: (m, p) => { p.pixelate = max(p.pixelate, 0.045 * m.k * swell(m.t)) } },
  { id: 'radial-blur', name: 'Radial blur', kind: 'Look', seconds: 0.5, target: 'all', pass: (m, p) => { p.radial += 0.18 * m.k * swell(m.t) } },
  { id: 'motion-blur', name: 'Directional blur', kind: 'Look', seconds: 0.5, target: 'all', direction: true, pass: (m, p) => {
    p.blurX += cos(m.angle) * 0.06 * m.k * swell(m.t); p.blurY += sin(m.angle) * 0.06 * m.k * swell(m.t) } },
  { id: 'desaturate', name: 'Dramatic grey', kind: 'Look', seconds: 2, target: 'facecam', pass: (m, p) => { p.saturation -= m.k * swell(m.t, 0.15) },
    layer: (m, f) => { f.saturation -= m.k * swell(m.t, 0.15) } },
  { id: 'color-shift', name: 'Color shift', kind: 'Look', seconds: 0.8, target: 'gameplay', speed: true, pass: (m, p) => { p.hue += sin(m.t * PI * 2 * m.speed) * PI * 0.6 * m.k } },
  { id: 'glow', name: 'Highlight glow', kind: 'Look', seconds: 1.5, target: 'gameplay', pass: (m, p) => { p.glow += m.k * swell(m.t) } },
  { id: 'cinematic', name: 'Cinematic bars', kind: 'Look', seconds: 2.5, target: 'all', pass: (m, p) => { p.bars = max(p.bars, 0.12 * m.k * swell(m.t, 0.15)) } },
  // Transitions: place them over a cut
  { id: 'dip', name: 'Fade through black', kind: 'Transition', seconds: 0.6, target: 'all', pass: (m, p) => { p.flash = [0, 0, 0, swell(m.t, 0.5)] } },
  { id: 'fade-in', name: 'Fade from black', kind: 'Transition', seconds: 0.4, target: 'all', pass: (m, p) => { p.flash = [0, 0, 0, 1 - m.t] } },
  { id: 'fade-out', name: 'Fade to black', kind: 'Transition', seconds: 0.4, target: 'all', pass: (m, p) => { p.flash = [0, 0, 0, m.t] } },
  { id: 'whip', name: 'Whip', kind: 'Transition', seconds: 0.4, target: 'all', direction: true, pass: (m, p) => {
    const b = swell(m.t, 0.5); p.blurX += cos(m.angle) * 0.25 * b * m.k; p.blurY += sin(m.angle) * 0.25 * b * m.k
    p.panX += cos(m.angle) * (m.t < 0.5 ? 0.3 : -0.3) * b * m.k; p.panY += sin(m.angle) * (m.t < 0.5 ? 0.3 : -0.3) * b * m.k } },
  { id: 'zoom-through', name: 'Zoom through', kind: 'Transition', seconds: 0.4, target: 'all', pass: (m, p) => {
    const b = swell(m.t, 0.5); p.zoom *= 1 + (m.t < 0.5 ? 0.8 : 0.4) * b * m.k; p.radial += 0.25 * b * m.k } },
]
const byId = new Map(EFFECTS.map((e) => [e.id, e]))
export const getEffect = (id: string) => byId.get(id)

export interface FrameFx {
  facecam: LayerFx
  gameplay: LayerFx
  /** Full-canvas strengths, and per-layer ones the caller gives an area. */
  passes: Partial<Record<EffectTarget, Pass>>
}

const EMPTY: Rect = { x: 0, y: 0, w: 0, h: 0 }

export function effectsAt(sequence: Sequence, frame: number): FrameFx {
  const result: FrameFx = { facecam: noFx(), gameplay: noFx(), passes: {} }
  const fps = sequence.fps.num / sequence.fps.den
  for (const track of sequence.tracks) {
    if (track.kind !== 'effect' || track.disabled) continue
    for (const clip of track.clips) {
      const local = frame - clip.startFrame
      if (local < 0 || local >= clip.durationFrames || clip.content?.type !== 'effect') continue
      const { effect, target, intensity, speed = 1, direction = 0 } = clip.content
      const type = byId.get(effect)
      if (!type) continue
      const moment: Moment = {
        t: local / Math.max(1, clip.durationFrames - 1), seconds: local / fps, k: keyed(clip, 'intensity', local, intensity),
        speed, angle: (direction * PI) / 180, seed: hash(clip.id.split(':').at(-1)!), // Without the ID of a compound clip in front, so joining clips changes nothing.
      }
      if (target !== 'all' && type.layer) type.layer(moment, result[target])
      else if (type.pass) type.pass(moment, result.passes[target] ??= noPass(EMPTY))
      else {
        // Movements have no version for the whole picture, so both layers move.
        type.layer!(moment, result.facecam)
        type.layer!(moment, result.gameplay)
      }
    }
  }
  return result
}

/** Several clips placed at once, offset in seconds from where they are added. Picture only: effects never add sound. */
export interface Combo { id: string; name: string; items: { at: number; seconds: number; content: Extract<Content, { type: 'effect' | 'layout' }> }[] }

const fx = (effect: string, at = 0, intensity = 1, seconds?: number, target?: EffectTarget): Combo['items'][number] => {
  const type = byId.get(effect)!
  return { at, seconds: seconds ?? type.seconds, content: { type: 'effect', effect, target: target ?? type.target, intensity } }
}
const cam = (at: number, seconds: number, transition: LayoutTransition = 'snap', layout = 'facecam-full'): Combo['items'][number] =>
  ({ at, seconds, content: { type: 'layout', layout, transition, transitionFrames: 10 } })

export const COMBOS: Combo[] = [
  { id: 'funny', name: 'Funny reaction', items: [cam(0, 1.6, 'elastic'), fx('zoom-quick', 0.2, 0.8, 1.3)] },
  { id: 'epic', name: 'Epic kill', items: [fx('hit', 0, 1.2), fx('shockwave'), fx('glow', 0.1, 0.8, 1.2)] },
  { id: 'awkward', name: 'Awkward moment', items: [cam(0, 2.5, 'smooth'), fx('zoom-slow', 0, 0.8, 2.5), fx('desaturate', 0, 0.8, 2.5)] },
  { id: 'fail', name: 'Unexpected fail', items: [fx('shake', 0, 1.2), fx('red-flash'), cam(0.4, 1.6, 'bounce')] },
  { id: 'rage', name: 'Rage moment', items: [cam(0, 1.6), fx('shake', 0, 1.6, 1.6), fx('red-flash', 0, 0.8, 0.6), fx('vignette', 0, 1, 1.6)] },
  { id: 'suspense', name: 'Suspense', items: [fx('zoom-slow', 0, 0.8, 3, 'gameplay'), fx('vignette', 0, 1, 3)] },
]

/** How far a layout change has gone at a frame: which layout it leaves, which it reaches, and how much. */
export function layoutAt(sequence: Sequence, frame: number): { from: string | null; to: string | null; t: number } | null {
  const clips = sequence.tracks.filter((t) => t.kind === 'layout' && !t.disabled).flatMap((t) => t.clips)
    .filter((c) => c.content?.type === 'layout').sort((a, b) => a.startFrame - b.startFrame)
  const index = clips.findIndex((c) => c.startFrame <= frame && frame < c.startFrame + c.durationFrames)
  if (index < 0) return null
  const clip = clips[index]!
  const content = clip.content as Extract<Content, { type: 'layout' }>
  const previous = clips[index - 1]
  const next = clips[index + 1]
  const end = clip.startFrame + clip.durationFrames
  const touches = (a?: Clip, b?: Clip) => !!a && !!b && a.startFrame + a.durationFrames === b.startFrame
  const length = content.transition === 'cut' ? 0 : Math.min(content.transitionFrames, Math.floor(clip.durationFrames / 2))
  const curve = { cut: 'linear', smooth: 'inOut', snap: 'out', bounce: 'bounce', elastic: 'elastic' } as const
  const entering = frame - clip.startFrame
  if (entering < length) {
    const from = touches(previous, clip) && previous!.content?.type === 'layout' ? previous!.content.layout : null
    return { from, to: content.layout, t: ease(curve[content.transition], (entering + 1) / (length + 1)) }
  }
  // Leaving always settles smoothly: a bounce belongs to arriving.
  if (end - frame <= length && !touches(clip, next)) return { from: content.layout, to: null, t: ease('inOut', 1 - (end - frame) / (length + 1)) }
  return { from: content.layout, to: content.layout, t: 1 }
}

import type { Asset, Blend, CaptionMode, ChromaKey, Clip, ColorSettings, Cover, Look, Rect, Sequence, TextAnimation, TextStyle } from './model.ts'
import { clipPixels, coverCrop, visibleSource } from './framing.ts'
import { ease, keyed, mix } from './anim.ts'
import { effectsAt, layoutAt, noFx, type LayerFx, type Pass } from './effects.ts'
import { getLayout, type Placement } from './layouts.ts'
import { FULL } from './edit.ts'
import type { Cue, CaptionPlan } from './captions.ts'
import type { SourcePlan } from './timeline.ts'

export interface TextBlock {
  words: { text: string; state: 'normal' | 'current' | 'spoken' | 'hidden' }[]
  style: TextStyle
  mode: CaptionMode
  /** Widest a line may be, in canvas pixels. */
  maxWidth: number
}

export interface Layer {
  /** ID of the source run to draw from, `image:<library ID>`, or `text`. */
  source: string
  /** 0–1 of the source frame, already trimmed to the destination's aspect ratio. */
  src: Rect
  /** Canvas pixels, origin top left. For text only the centre counts: its size follows from the words. */
  dst: Rect
  text?: TextBlock
  /** Seconds into an animated image. */
  time?: number
  /** Scales text around its centre. */
  scale?: number
  opacity?: number
  /** Degrees. */
  rotation?: number
  /** Canvas pixels. */
  radius?: number
  border?: number
  borderColor?: string
  shadow?: number
  flip?: boolean
  blend?: Blend
  color?: ColorSettings
  lutId?: string
  key?: ChromaKey
  cover?: Cover
  /** 0–1. */
  blur?: number
}

export interface Scene {
  width: number
  height: number
  layers: Layer[]
  /** Applied to everything in `layers`, in order. */
  passes: Pass[]
  /** Drawn after the passes, so shakes and glitches never make text unreadable. */
  overlays: Layer[]
  background?: string
}

const lerpRect = (a: Rect, b: Rect, t: number): Rect =>
  ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), w: mix(a.w, b.w, t), h: mix(a.h, b.h, t) })

/** Where a facecam or gameplay clip goes once layout changes are applied. */
function placed(clip: Clip, change: ReturnType<typeof layoutAt>): { region: Rect; look: Look } {
  const own = { region: clip.region, look: clip.look ?? {} }
  if (!change || (clip.role !== 'facecam' && clip.role !== 'gameplay')) return own
  const role = clip.role
  const state = (id: string | null, other: Rect) => {
    if (id === null) return own
    const placement: Placement | null = getLayout(id)[role]
    // A hidden layer fades where it is instead of flying somewhere.
    return placement ? { region: placement.region, look: { ...placement.look, ...(clip.look?.flip && { flip: true }) } } : { region: other, look: { opacity: 0 } }
  }
  const from = state(change.from, own.region)
  const to = state(change.to, from.region)
  const { t } = change
  const n = (key: 'radius' | 'border' | 'shadow' | 'rotation', base = 0) => mix(from.look[key] ?? base, to.look[key] ?? base, t)
  const opacity = Math.min(1, Math.max(0, mix(from.look.opacity ?? 1, to.look.opacity ?? 1, t)))
  const [a, b] = [from.look.opacity === 0 ? to.region : from.region, to.region]
  return {
    region: lerpRect(a, b, t),
    look: { ...to.look, radius: Math.max(0, n('radius')), border: Math.max(0, n('border')), shadow: Math.max(0, n('shadow')), rotation: n('rotation'), opacity,
      borderColor: to.look.borderColor ?? from.look.borderColor },
  }
}

/** Drops settings that change nothing, so a plain clip stays a plain layer. */
function tidy(layer: Layer): Layer {
  for (const key of Object.keys(layer) as (keyof Layer)[]) {
    const v = layer[key]
    if (v === undefined || (key !== 'time' && (v === 0 || v === false)) || (key === 'opacity' && v === 1) || (key === 'scale' && v === 1)) {
      if (key !== 'opacity' || v !== 0) delete layer[key]
    }
  }
  return layer
}

/** Moves, scales and rotates a box by keyframes and effects. */
function transformed(dst: Rect, clip: Clip, local: number, look: Look, sequence: Sequence, f: LayerFx) {
  const scale = keyed(clip, 'scale', local, look.scale ?? 1)
  const w = dst.w * scale * f.scaleX
  const h = dst.h * scale * f.scaleY
  const cx = dst.x + dst.w / 2 + keyed(clip, 'x', local, 0) * sequence.width + f.moveX * dst.w
  const cy = dst.y + dst.h / 2 + keyed(clip, 'y', local, 0) * sequence.height + f.moveY * dst.h
  return {
    box: { x: cx - w / 2, y: cy - h / 2, w, h }, scale,
    rotation: keyed(clip, 'rotation', local, look.rotation ?? 0) + f.rotate,
    opacity: keyed(clip, 'opacity', local, look.opacity ?? 1),
  }
}

/** The camera inside a box: zooms around the centre and pans, staying inside `limit`. */
function camera(src: Rect, f: LayerFx, limit: Rect): Rect {
  if (f.zoom === 1 && !f.panX && !f.panY) return src
  const w = src.w / f.zoom
  const h = src.h / f.zoom
  const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(Math.max(low, high), v))
  return {
    x: clamp(src.x + (src.w - w) / 2 + f.panX * src.w, limit.x, limit.x + limit.w - w),
    y: clamp(src.y + (src.h - h) / 2 + f.panY * src.h, limit.y, limit.y + limit.h - h), w, h,
  }
}

function colored(color: ColorSettings | undefined, f: LayerFx): ColorSettings | undefined {
  if (!f.exposure && !f.saturation) return color
  return { ...color, exposure: (color?.exposure ?? 0) + f.exposure, saturation: Math.max(-1, (color?.saturation ?? 0) + f.saturation) }
}

/** How animated text looks some frames in, and before it leaves. */
function textMotion(animation: TextAnimation, local: number, left: number, fps: number) {
  const s = Math.min(1, (local + 1) / fps / 0.18)
  const out = Math.min(1, left / fps / 0.12)
  switch (animation) {
    case 'pop': return { scale: mix(0.7, 1, ease('out', s)) + Math.sin(s * Math.PI) * 0.08, opacity: s, dy: 0 }
    case 'bounce': return { scale: 1, opacity: Math.min(1, s * 2), dy: (1 - ease('bounce', Math.min(1, s / 2.2))) * -0.04 }
    case 'fade': return { scale: 1, opacity: Math.min(s, out), dy: 0 }
    case 'slide': return { scale: 1, opacity: s, dy: (1 - ease('out', s)) * 0.03 }
    default: return { scale: 1, opacity: 1, dy: 0 }
  }
}

function captionLayer(cue: Cue, plan: CaptionPlan, sequence: Sequence, frame: number, fps: number): Layer {
  const { settings } = plan
  const { mode } = settings
  const motion = textMotion(settings.animation, frame - cue.startFrame, cue.endFrame - frame, fps)
  let current = -1
  cue.words.forEach((w, i) => { if (w.startFrame <= frame) current = i })
  const { width, height } = sequence
  return tidy({
    source: 'text', src: FULL, dst: { x: width / 2, y: (settings.y + motion.dy) * height, w: 0, h: 0 },
    scale: motion.scale, opacity: motion.opacity,
    text: {
      style: settings.style, mode, maxWidth: width * 0.86,
      words: cue.words.map((w, i) => ({
        text: w.text, state: i === current ? 'current' : i < current ? 'spoken' : mode === 'words' ? 'hidden' : 'normal',
      })),
    },
  })
}

/** What to draw at a frame. Preview and export both go through here. */
export function evaluateFrame(sequence: Sequence, assets: Record<string, Asset>, frame: number, plan: SourcePlan): Scene {
  const { width, height } = sequence
  const fps = sequence.fps.num / sequence.fps.den
  const layers: Layer[] = []
  const overlays: Layer[] = []
  const change = layoutAt(sequence, frame)
  const fx = effectsAt(sequence, frame)
  const none = noFx()
  const areas: Partial<Record<'facecam' | 'gameplay', Rect>> = {}

  for (const track of sequence.tracks) {
    if (track.disabled || (track.kind !== 'video' && track.kind !== 'overlay')) continue
    for (const original of track.clips) {
      const local = frame - original.startFrame
      if (local < 0 || local >= original.durationFrames) continue
      const { content } = original
      if (track.kind === 'overlay') {
        const look = original.look ?? {}
        const { box, rotation, opacity, scale } = transformed(clipPixels(original, sequence), original, local, look, sequence, none)
        const shared = { opacity, rotation, shadow: look.shadow, blend: look.blend }
        if (content?.type === 'image') {
          overlays.push(tidy({
            source: `image:${content.itemId}`, src: FULL, dst: box, ...shared, time: local / fps, flip: look.flip,
            radius: (look.radius ?? 0) * Math.min(box.w, box.h), border: look.border, borderColor: look.borderColor,
          }))
        }
        if (content?.type === 'text' && content.text.trim()) {
          const motion = textMotion(content.animation, local, original.durationFrames - local, fps)
          const shown = content.animation === 'typewriter' ? [...content.text].slice(0, Math.ceil(((local + 1) / fps) * 18)).join('') : content.text
          overlays.push(tidy({
            source: 'text', src: FULL, ...shared, opacity: opacity * motion.opacity, scale: scale * motion.scale,
            dst: { x: box.x + box.w / 2, y: box.y + box.h / 2 + motion.dy * height, w: 0, h: 0 },
            text: {
              style: content.style, mode: 'plain', maxWidth: original.region.w * width,
              words: shown.split(/(?<=\n)|[^\S\n]+/).filter(Boolean).map((text) => ({ text, state: 'normal' })),
            },
          }))
        }
        continue
      }
      const asset = assets[original.assetId]
      const run = plan.runOfClip.get(original.id)
      if (!asset || !run) continue
      const { region, look } = placed(original, change)
      const f = original.role === 'facecam' ? fx.facecam : original.role === 'broll' ? none : fx.gameplay
      const clip: Clip = { ...original, region }
      if (original.keys?.zoom || original.keys?.focusX || original.keys?.focusY) {
        const c = original.crop
        const at = original.framing ?? { x: c.x + c.w / 2, y: c.y + c.h / 2, zoom: 1 }
        clip.framing = { x: keyed(original, 'focusX', local, at.x), y: keyed(original, 'focusY', local, at.y), zoom: keyed(original, 'zoom', local, at.zoom) }
      }
      const { box, rotation, opacity } = transformed(clipPixels(clip, sequence), clip, local, look, sequence, f)
      const src = visibleSource(clip, asset, sequence)
      const main = original.role !== 'facecam' && original.role !== 'broll'
      if (sequence.background?.type === 'blur' && main && !layers.length) {
        layers.push({ source: run.id, src: coverCrop(original.crop, asset.width / asset.height, width / height), dst: { x: 0, y: 0, w: width, h: height }, blur: 1 })
      }
      if (original.role !== 'broll') areas[original.role === 'facecam' ? 'facecam' : 'gameplay'] = box
      if (opacity <= 0 || box.w < 0.5 || box.h < 0.5) continue
      layers.push(tidy({
        source: run.id, src: camera(src, f, original.role === 'facecam' ? original.crop : FULL), dst: box, opacity, rotation,
        radius: (look.radius ?? 0) * Math.min(box.w, box.h), border: look.border, borderColor: look.borderColor, shadow: look.shadow,
        flip: look.flip, blend: look.blend === 'normal' ? undefined : look.blend,
        color: colored(original.color, f), lutId: original.lutId, key: original.key, cover: original.cover,
      }))
    }
  }

  const passes: Pass[] = []
  for (const role of ['gameplay', 'facecam'] as const) {
    if (fx.passes[role] && areas[role]) passes.push({ ...fx.passes[role], area: areas[role] })
  }
  if (fx.passes.all) passes.push({ ...fx.passes.all, area: { x: 0, y: 0, w: width, h: height } })
  const captions = plan.captions
  if (captions && !captions.settings.hidden) {
    const cue = captions.cues.find((c) => c.startFrame <= frame && frame < c.endFrame)
    if (cue) overlays.unshift(captionLayer(cue, captions, sequence, frame, fps))
  }
  return { width, height, layers, passes, overlays, ...(sequence.background?.type === 'color' && { background: sequence.background.color }) }
}

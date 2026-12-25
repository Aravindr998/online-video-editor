import type { Clip, ColorSettings, Background, CaptionSettings, Look, Processing, Rect, Sequence, Track } from './model.ts'
import { backdrop } from './backdrops.ts'
import { layoutAt } from './effects.ts'
import { alsoInside, expandCompounds } from './compound.ts'
import { DEFAULT_FACECAM_CROP, FULL, applyShortsLayout, getFacecamCrop, hasShortsLayout, setFacecamCrop } from './edit.ts'

/** Null hides the layer. */
export interface Placement { region: Rect; look?: Look }
export interface Layout {
  id: string
  name: string
  facecam: Placement | null
  gameplay: Placement | null
  background?: Background
}

const split = (id: string, name: string, share: number, top: boolean): Layout => ({
  id, name,
  facecam: { region: { x: 0, y: top ? 0 : 1 - share, w: 1, h: share } },
  gameplay: { region: { x: 0, y: top ? share : 0, w: 1, h: 1 - share } },
})

/** Gameplay pushed down (or up) as if the facecam had the full width, melting into what is behind it. */
const LOWERED: Placement = { region: { x: 0, y: 0.26, w: 1, h: 0.74 }, look: { fade: 0.16 } }
const RAISED: Placement = { region: { x: 0, y: 0, w: 1, h: 0.74 }, look: { fade: 0.16 } }
const CARD: Look = { radius: 0.1, border: 6, borderColor: '#ffffff', shadow: 0.6 }
const ROUND: Look = { radius: 0.5, border: 8, borderColor: '#ffffff', shadow: 0.6 }

export const LAYOUTS: Layout[] = [
  split('top-30', 'Facecam top 30/70', 0.3, true),
  split('top-25', 'Facecam top 25/75', 0.25, true),
  split('top-40', 'Facecam top 40/60', 0.4, true),
  split('equal', 'Equal 50/50', 0.5, true),
  split('bottom-25', 'Facecam bottom 25/75', 0.25, false),
  split('bottom-30', 'Facecam bottom 30/70', 0.3, false),
  { id: 'gameplay-full', name: 'Fullscreen gameplay', facecam: null, gameplay: { region: FULL } },
  { id: 'facecam-full', name: 'Fullscreen facecam', facecam: { region: FULL }, gameplay: { region: FULL } },
  {
    id: 'floating', name: 'Floating facecam', gameplay: { region: FULL },
    facecam: { region: { x: 0.27, y: 0.05, w: 0.46, h: 0.2 }, look: { radius: 0.1, border: 6, borderColor: '#ffffff', shadow: 0.6 } },
  },
  {
    id: 'circle', name: 'Circular floating', gameplay: { region: FULL },
    facecam: { region: { x: 0.31, y: 0.05, w: 0.38, h: 0.38 * 9 / 16 }, look: { radius: 0.5, border: 8, borderColor: '#ffffff', shadow: 0.6 } },
  },
  {
    id: 'blurred', name: 'Whole gameplay on blur', background: { type: 'blur' },
    facecam: { region: { x: 0.1, y: 0.06, w: 0.8, h: 0.27 }, look: { radius: 0.06, shadow: 0.5 } },
    gameplay: { region: { x: 0, y: 0.38, w: 1, h: 9 / 16 * 9 / 16 }, look: { shadow: 0.5 } },
  },
  { id: 'backdrop-card', name: 'Floating on backdrop', background: backdrop('liquid'), gameplay: LOWERED, facecam: { region: { x: 0.22, y: 0.045, w: 0.56, h: 0.23 }, look: CARD } },
  { id: 'backdrop-circle', name: 'Circle on backdrop', background: backdrop('aurora'), gameplay: LOWERED, facecam: { region: { x: 0.29, y: 0.04, w: 0.42, h: 0.42 * 9 / 16 }, look: ROUND } },
  { id: 'backdrop-wide', name: 'Wide on backdrop', background: backdrop('bokeh'), gameplay: { ...LOWERED, region: { x: 0, y: 0.31, w: 1, h: 0.69 } }, facecam: { region: { x: 0.06, y: 0.04, w: 0.88, h: 0.28 }, look: { ...CARD, radius: 0.07 } } },
  { id: 'backdrop-bottom', name: 'Backdrop at the bottom', background: backdrop('grid'), gameplay: RAISED, facecam: { region: { x: 0.22, y: 0.725, w: 0.56, h: 0.23 }, look: CARD } },
  { id: 'backdrop-blur', name: 'Floating on blur', background: { type: 'blur' }, gameplay: LOWERED, facecam: { region: { x: 0.22, y: 0.045, w: 0.56, h: 0.23 }, look: CARD } },
]
export const getLayout = (id: string) => LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[0]!

const HIDDEN: Look = { opacity: 0 }

function place(clip: Clip, placement: Placement | null): Clip {
  const { look: old, ...rest } = clip
  // Settings a layout says nothing about, such as mirroring, stay as they were.
  const kept: Look = { ...(old?.flip && { flip: true }), ...(old?.blend && { blend: old.blend }) }
  const look = { ...kept, ...(placement ? placement.look : HIDDEN) }
  const next = { ...rest, region: placement?.region ?? clip.region }
  return Object.keys(look).length ? { ...next, look } : next
}

export function applyLayout(sequence: Sequence, layout: Layout): Sequence {
  const { background: _, ...rest } = sequence
  return alsoInside({ ...rest, ...(layout.background && { background: layout.background }) }, (q) => ({
    ...q,
    tracks: q.tracks.map((t) => (t.kind !== 'video' ? t : {
      ...t,
      clips: t.clips.map((c) => (c.role === 'facecam' ? place(c, layout.facecam) : c.role === 'gameplay' ? place(c, layout.gameplay) : c)),
    })),
  }))
}

/** How softly the gameplay melts into the background. */
export const gameplayFade = (sequence: Sequence) => firstClip(sequence, 'gameplay')?.look?.fade ?? 0
export const setGameplayFade = (sequence: Sequence, fade: number): Sequence => alsoInside(sequence, (q) => ({
  ...q,
  tracks: q.tracks.map((t) => (t.kind !== 'video' ? t : { ...t, clips: t.clips.map((c) => (c.role === 'gameplay' ? { ...c, look: { ...c.look, fade } } : c)) })),
}))

/**
 * The line where full-width gameplay begins or ends, or null. The facecam has the rest of the canvas,
 * or with `floating` it lies on top of the background there and stays where it is.
 */
export function divider(sequence: Sequence): { y: number; facecamOnTop: boolean; floating?: true } | null {
  const clips = expandCompounds(sequence).tracks.flatMap((t) => (t.kind === 'video' && !t.disabled ? t.clips : []))
  const cam = clips.find((c) => c.role === 'facecam')
  const game = clips.find((c) => c.role === 'gameplay')
  if (!cam || !game || cam.look?.opacity === 0 || game.region.w !== 1) return null
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
  if (cam.region.w !== 1) {
    if (game.region.h >= 1) return null
    if (near(game.region.y + game.region.h, 1)) return { y: game.region.y, facecamOnTop: true, floating: true }
    return near(game.region.y, 0) ? { y: game.region.h, facecamOnTop: false, floating: true } : null
  }
  if (near(cam.region.y, 0) && near(cam.region.h, game.region.y)) return { y: cam.region.h, facecamOnTop: true }
  if (near(game.region.y, 0) && near(game.region.h, cam.region.y)) return { y: cam.region.y, facecamOnTop: false }
  return null
}

export function setDivider(sequence: Sequence, y: number): Sequence {
  const now = divider(sequence)
  if (!now) return sequence
  const at = Math.min(0.85, Math.max(0.15, y))
  const top = { x: 0, y: 0, w: 1, h: at }
  const bottom = { x: 0, y: at, w: 1, h: 1 - at }
  return alsoInside(sequence, (q) => ({
    ...q,
    tracks: q.tracks.map((t) => (t.kind !== 'video' ? t : {
      ...t,
      clips: t.clips.map((c) => (c.role === 'facecam' ? (now.floating ? c : { ...c, region: now.facecamOnTop ? top : bottom })
        : c.role === 'gameplay' ? { ...c, region: now.facecamOnTop ? bottom : top } : c)),
    })),
  }))
}

/** The facecam clip at a frame, if it floats and sits where it was put. During a layout change the layout decides. */
export function floatingFacecam(sequence: Sequence, frame: number): Clip | null {
  if (layoutAt(sequence, frame)) return null
  const clip = expandCompounds(sequence).tracks.filter((t) => t.kind === 'video' && !t.disabled).flatMap((t) => t.clips)
    .find((c) => c.role === 'facecam' && c.startFrame <= frame && frame < c.startFrame + c.durationFrames)
  return clip && clip.region.w < 1 && clip.look?.opacity !== 0 ? clip : null
}

/** Changes every facecam clip that shares this clip's place, so cuts stay alike and clips placed by hand stay put. */
export function changeFacecam(sequence: Sequence, clip: Clip, change: (clip: Clip) => Clip): Sequence {
  const old = clip.region
  const alike = (r: Rect) => r.x === old.x && r.y === old.y && r.w === old.w && r.h === old.h
  return alsoInside(sequence, (q) => ({
    ...q,
    tracks: q.tracks.map((t) => (t.kind !== 'video' ? t : { ...t, clips: t.clips.map((c) => (c.role === 'facecam' && alike(c.region) ? change(c) : c)) })),
  }))
}
export const placeFacecam = (sequence: Sequence, clip: Clip, region: Rect): Sequence => changeFacecam(sequence, clip, (c) => ({ ...c, region }))

const SMALLEST = 0.1
/** Full width would make it a split layout instead of a floating one. */
const LARGEST = 0.98

/**
 * A box after dragging one of its handles by dx, dy (canvas pixels). The opposite side stays where it is.
 * `side` is -1, 0 or 1 across and down; corners keep the shape. `scale` and `rotation` are how the box is shown.
 */
export function resizeBox(region: Rect, side: [number, number], dx: number, dy: number, canvas: { width: number; height: number }, scale: [number, number] = [1, 1], rotation = 0): Rect {
  const a = (rotation * Math.PI) / 180
  const [cos, sin] = [Math.cos(a), Math.sin(a)]
  const [w, h] = [region.w * canvas.width * scale[0], region.h * canvas.height * scale[1]]
  const wider = side[0] * (dx * cos + dy * sin)
  const taller = side[1] * (dy * cos - dx * sin)
  const low = SMALLEST * canvas.width
  const [mostW, mostH] = [LARGEST * canvas.width, LARGEST * canvas.height]
  const clamp = (v: number, from: number, to: number) => Math.min(to, Math.max(from, v))
  let [nextW, nextH] = [w, h]
  if (side[0] && side[1]) {
    // Follow the pointer along the diagonal.
    const factor = clamp(1 + (wider * w + taller * h) / (w * w + h * h), low / Math.min(w, h), Math.min(mostW / w, mostH / h))
    nextW = w * factor
    nextH = h * factor
  } else if (side[0]) nextW = clamp(w + wider, low, mostW)
  else nextH = clamp(h + taller, low, mostH)
  const [moveX, moveY] = [(side[0] * (nextW - w)) / 2, (side[1] * (nextH - h)) / 2]
  const cx = region.x + region.w / 2 + (moveX * cos - moveY * sin) / canvas.width
  const cy = region.y + region.h / 2 + (moveX * sin + moveY * cos) / canvas.height
  const size = { w: nextW / scale[0] / canvas.width, h: nextH / scale[1] / canvas.height }
  return { x: cx - size.w / 2, y: cy - size.h / 2, ...size }
}

/** Everything about a Short's look and sound that carries over to the next one. */
export interface Template {
  id: string
  name: string
  layout: Layout
  /** Source-relative, so it also fits other recordings made with the same scene. */
  facecamCrop: Rect | null
  captions?: CaptionSettings
  gameplayColor?: ColorSettings
  facecamColor?: ColorSettings
  hideEmbedded?: 'blur' | 'pixelate' | 'solid'
  audio?: { volume?: number; processing?: Processing }
  master?: Sequence['master']
  exportSettings?: Sequence['exportSettings']
}

const firstClip = (sequence: Sequence, role: Clip['role']) =>
  expandCompounds(sequence).tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips).find((c) => c.role === role)
const originalAudio = (sequence: Sequence): Track | undefined =>
  sequence.tracks.find((t) => t.kind === 'audio' && t.clips.some((c) => c.assetId))

export function makeTemplate(sequence: Sequence, name: string): Template {
  const cam = firstClip(sequence, 'facecam')
  const game = firstClip(sequence, 'gameplay')
  const audio = originalAudio(sequence)
  const placement = (c?: Clip): Placement | null =>
    (!c || c.look?.opacity === 0 ? null : { region: c.region, ...(c.look && { look: c.look }) })
  const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T
  return defined({
    id: crypto.randomUUID(), name, facecamCrop: getFacecamCrop(sequence),
    layout: defined({ id: 'custom', name, facecam: placement(cam), gameplay: placement(game) ?? { region: FULL }, background: sequence.background }) as Layout,
    captions: sequence.captions, gameplayColor: game?.color, facecamColor: cam?.color, hideEmbedded: game?.cover?.mode,
    audio: audio && (audio.volume !== undefined || audio.processing) ? defined({ volume: audio.volume, processing: audio.processing }) : undefined,
    master: sequence.master, exportSettings: sequence.exportSettings,
  })
}

/** Uses the crop known for this recording first, then the template's own. */
export function applyTemplate(sequence: Sequence, template: Template, knownCrop?: Rect): Sequence {
  const crop = knownCrop ?? template.facecamCrop ?? DEFAULT_FACECAM_CROP
  let next = hasShortsLayout(sequence) ? setFacecamCrop(sequence, crop) : applyShortsLayout(sequence, crop)
  next = applyLayout(next, template.layout)
  const audio = originalAudio(next)
  return {
    ...next,
    ...(template.captions && { captions: template.captions }),
    ...(template.master && { master: template.master }),
    ...(template.exportSettings && { exportSettings: template.exportSettings }),
    tracks: next.tracks.map((t) => (t === audio ? { ...t, ...template.audio } : t.kind !== 'video' ? t : {
      ...t,
      clips: t.clips.map((c) => {
        const color = c.role === 'facecam' ? template.facecamColor : c.role === 'gameplay' ? template.gameplayColor : undefined
        const cover = c.role === 'gameplay' && template.hideEmbedded ? { rect: crop, mode: template.hideEmbedded } : undefined
        return { ...c, ...(color && { color }), ...(cover && { cover }) }
      }),
    })),
  }
}

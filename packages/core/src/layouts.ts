import type { Clip, ColorSettings, Background, CaptionSettings, Look, Processing, Rect, Sequence, Track } from './model.ts'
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
  return {
    ...rest, ...(layout.background && { background: layout.background }),
    tracks: sequence.tracks.map((t) => (t.kind !== 'video' ? t : {
      ...t,
      clips: t.clips.map((c) => (c.role === 'facecam' ? place(c, layout.facecam) : c.role === 'gameplay' ? place(c, layout.gameplay) : c)),
    })),
  }
}

/** The line between a facecam and gameplay that share the canvas top and bottom, or null. */
export function divider(sequence: Sequence): { y: number; facecamOnTop: boolean } | null {
  const clips = sequence.tracks.flatMap((t) => (t.kind === 'video' && !t.disabled ? t.clips : []))
  const cam = clips.find((c) => c.role === 'facecam')
  const game = clips.find((c) => c.role === 'gameplay')
  if (!cam || !game || cam.look?.opacity === 0 || cam.region.w !== 1 || game.region.w !== 1) return null
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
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
  return {
    ...sequence,
    tracks: sequence.tracks.map((t) => (t.kind !== 'video' ? t : {
      ...t,
      clips: t.clips.map((c) => (c.role === 'facecam' ? { ...c, region: now.facecamOnTop ? top : bottom }
        : c.role === 'gameplay' ? { ...c, region: now.facecamOnTop ? bottom : top } : c)),
    })),
  }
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
  sequence.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips).find((c) => c.role === role)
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

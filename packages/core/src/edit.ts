import type { Asset, Clip, Highlight, Rect, Sequence } from './model.ts'
import { alsoInside, expandCompounds } from './compound.ts'
import { usToFrames } from './time.ts'

export const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 }
export const DEFAULT_FACECAM_CROP: Rect = { x: 0, y: 0.7, w: 0.28, h: 0.3 }
/** Facecam top 30%, gameplay bottom 70%. More presets are milestone 3. */
export const FACECAM_REGION: Rect = { x: 0, y: 0, w: 1, h: 0.3 }
export const GAMEPLAY_REGION: Rect = { x: 0, y: 0.3, w: 1, h: 0.7 }

const newId = () => crypto.randomUUID()

/** References the source by ID and time range; never copies media. */
export function createSequence(highlight: Highlight, asset: Asset): Sequence {
  const durationFrames = Math.max(1, usToFrames(highlight.outUs - highlight.inUs, asset.fps))
  const linkId = newId()
  const clip = (): Clip => ({
    id: newId(), assetId: asset.id, startFrame: 0, durationFrames, sourceInUs: highlight.inUs,
    role: 'none', linkId, crop: FULL, region: FULL,
  })
  return {
    id: newId(), name: highlight.name, width: 1080, height: 1920, fps: asset.fps, durationFrames,
    tracks: [
      { id: newId(), kind: 'video', name: 'Gameplay', clips: [clip()] },
      ...(asset.audioCodec
        ? [{ id: newId(), kind: 'audio' as const, name: 'Original audio', clips: [clip()] }]
        : []),
    ],
  }
}

export const hasShortsLayout = (sequence: Sequence) =>
  expandCompounds(sequence).tracks.some((t) => t.clips.some((c) => c.role === 'facecam'))

/** Duplicates the video only, so the original audio still plays exactly once. */
export function applyShortsLayout(sequence: Sequence, facecamCrop: Rect): Sequence {
  if (hasShortsLayout(sequence)) return setFacecamCrop(sequence, facecamCrop)
  const base = sequence.tracks.find((t) => t.kind === 'video')
  if (!base) return sequence
  const gameplay = {
    ...base,
    clips: base.clips.map((c): Clip => ({ ...c, role: 'gameplay', region: GAMEPLAY_REGION })),
  }
  const facecam = {
    id: newId(), kind: 'video' as const, name: 'Facecam',
    clips: base.clips.map(({ framing: _, ...c }): Clip => ({
      ...c, id: newId(), role: 'facecam', crop: facecamCrop, region: FACECAM_REGION,
    })),
  }
  return {
    ...sequence,
    tracks: sequence.tracks.flatMap((t) => (t === base ? [gameplay, facecam] : [t])),
  }
}

export function setFacecamCrop(sequence: Sequence, crop: Rect): Sequence {
  return alsoInside(sequence, (q) => ({
    ...q,
    tracks: q.tracks.map((t) => ({
      ...t, clips: t.clips.map((c) => (c.role === 'facecam' ? { ...c, crop } : c)),
    })),
  }))
}

export const getFacecamCrop = (sequence: Sequence): Rect | null =>
  expandCompounds(sequence).tracks.flatMap((t) => t.clips).find((c) => c.role === 'facecam')?.crop ?? null

/**
 * A crop that keeps its shape. `aspect` is width over height in fractions of the frame, and `side` the handle being
 * dragged, -1, 0 or 1 across and down. The opposite side or corner stays where it is.
 */
export function cropWithAspect(from: Rect, side: [number, number], to: { x: number; y: number }, aspect: number): Rect {
  const [cx, cy] = [from.x + from.w / 2, from.y + from.h / 2]
  const fixed = { x: side[0] < 0 ? from.x + from.w : side[0] > 0 ? from.x : cx, y: side[1] < 0 ? from.y + from.h : side[1] > 0 ? from.y : cy }
  const across = Math.abs(to.x - fixed.x)
  const down = Math.abs(to.y - fixed.y) * aspect
  // The largest that still fits in the frame on the side it grows towards.
  const roomX = side[0] < 0 ? fixed.x : side[0] > 0 ? 1 - fixed.x : 2 * Math.min(fixed.x, 1 - fixed.x)
  const roomY = side[1] < 0 ? fixed.y : side[1] > 0 ? 1 - fixed.y : 2 * Math.min(fixed.y, 1 - fixed.y)
  const w = Math.max(Math.min(0.02, roomX, roomY * aspect), Math.min(roomX, roomY * aspect, side[0] && side[1] ? Math.max(across, down) : side[0] ? across : down))
  const h = w / aspect
  return { x: side[0] < 0 ? fixed.x - w : side[0] > 0 ? fixed.x : fixed.x - w / 2, y: side[1] < 0 ? fixed.y - h : side[1] > 0 ? fixed.y : fixed.y - h / 2, w, h }
}

/** The nearest crop of a shape to an existing one: same middle, same area, inside the frame. */
export function fitAspect(crop: Rect, aspect: number): Rect {
  const w = Math.min(1, aspect, Math.sqrt(crop.w * crop.h * aspect))
  const h = w / aspect
  return { x: Math.min(1 - w, Math.max(0, crop.x + crop.w / 2 - w / 2)), y: Math.min(1 - h, Math.max(0, crop.y + crop.h / 2 - h / 2)), w, h }
}

/** Keeps a crop inside the frame and no smaller than `min` on each side. */
export function clampRect(r: Rect, min = 0.01): Rect {
  const w = Math.min(1, Math.max(min, r.w))
  const h = Math.min(1, Math.max(min, r.h))
  return { x: Math.min(1 - w, Math.max(0, r.x)), y: Math.min(1 - h, Math.max(0, r.y)), w, h }
}

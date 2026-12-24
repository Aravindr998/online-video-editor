import type { Asset, Clip, Highlight, Rect, Sequence } from './model.ts'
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
  sequence.tracks.some((t) => t.clips.some((c) => c.role === 'facecam'))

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
  return {
    ...sequence,
    tracks: sequence.tracks.map((t) => ({
      ...t, clips: t.clips.map((c) => (c.role === 'facecam' ? { ...c, crop } : c)),
    })),
  }
}

export const getFacecamCrop = (sequence: Sequence): Rect | null =>
  sequence.tracks.flatMap((t) => t.clips).find((c) => c.role === 'facecam')?.crop ?? null

/** Keeps a crop inside the frame and no smaller than `min` on each side. */
export function clampRect(r: Rect, min = 0.01): Rect {
  const w = Math.min(1, Math.max(min, r.w))
  const h = Math.min(1, Math.max(min, r.h))
  return { x: Math.min(1 - w, Math.max(0, r.x)), y: Math.min(1 - h, Math.max(0, r.y)), w, h }
}

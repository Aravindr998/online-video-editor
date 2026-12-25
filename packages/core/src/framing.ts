import type { Asset, Clip, Framing, Rect, Sequence } from './model.ts'
import { alsoInside, expandCompounds } from './compound.ts'

/*
 * Gameplay position and zoom. Zoom 1 is the smallest size that still fills the region,
 * so however it is moved or zoomed there is never an empty edge or any distortion.
 */

export const MAX_ZOOM = 4
const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n))

/** Trims the crop around its centre so it covers the destination without distortion. */
export function coverCrop(crop: Rect, sourceAspect: number, dstAspect: number): Rect {
  const cropAspect = (crop.w / crop.h) * sourceAspect
  if (cropAspect > dstAspect) {
    const w = crop.w * (dstAspect / cropAspect)
    return { ...crop, x: crop.x + (crop.w - w) / 2, w }
  }
  const h = crop.h * (cropAspect / dstAspect)
  return { ...crop, y: crop.y + (crop.h - h) / 2, h }
}

/** Where a clip goes, in canvas pixels. */
export function clipPixels(clip: Clip, { width, height }: Sequence): Rect {
  const x = Math.round(clip.region.x * width)
  const y = Math.round(clip.region.y * height)
  return {
    x, y,
    w: Math.round((clip.region.x + clip.region.w) * width) - x,
    h: Math.round((clip.region.y + clip.region.h) * height) - y,
  }
}

/** The part of the source a clip shows, 0–1, after filling its region and applying its framing. */
export function visibleSource(clip: Clip, asset: Asset, sequence: Sequence): Rect {
  const dst = clipPixels(clip, sequence)
  const base = coverCrop(clip.crop, asset.width / asset.height, dst.w / dst.h)
  if (!clip.framing) return base
  const zoom = clamp(clip.framing.zoom, 1, MAX_ZOOM)
  const w = base.w / zoom
  const h = base.h / zoom
  return {
    x: clamp(clip.framing.x - w / 2, clip.crop.x, clip.crop.x + clip.crop.w - w),
    y: clamp(clip.framing.y - h / 2, clip.crop.y, clip.crop.y + clip.crop.h - h),
    w, h,
  }
}

/** The framing in effect: centred at zoom 1 by default, and never beyond the edge of the picture. */
export function getFraming(clip: Clip, asset: Asset, sequence: Sequence): Framing {
  const r = visibleSource(clip, asset, sequence)
  return { x: r.x + r.w / 2, y: r.y + r.h / 2, zoom: clamp(clip.framing?.zoom ?? 1, 1, MAX_ZOOM) }
}

/** Framing after dragging the picture by canvas pixels. */
export function panFraming(clip: Clip, asset: Asset, sequence: Sequence, dx: number, dy: number): Framing {
  const now = getFraming(clip, asset, sequence)
  const visible = visibleSource(clip, asset, sequence)
  const dst = clipPixels(clip, sequence)
  const framing = { ...now, x: now.x - (dx / dst.w) * visible.w, y: now.y - (dy / dst.h) * visible.h }
  return getFraming({ ...clip, framing }, asset, sequence)
}

/** Framing after zooming, keeping the picture under a point (0–1 of the region) where it is. */
export function zoomFraming(clip: Clip, asset: Asset, sequence: Sequence, zoom: number, at = { x: 0.5, y: 0.5 }): Framing {
  const before = visibleSource(clip, asset, sequence)
  const ratio = getFraming(clip, asset, sequence).zoom / clamp(zoom, 1, MAX_ZOOM)
  const framing = {
    x: before.x + at.x * before.w + (0.5 - at.x) * before.w * ratio,
    y: before.y + at.y * before.h + (0.5 - at.y) * before.h * ratio,
    zoom,
  }
  return getFraming({ ...clip, framing }, asset, sequence)
}

/** The gameplay clip on screen at a frame, if its track is visible. */
export const gameplayAt = (sequence: Sequence, frame: number): Clip | null =>
  expandCompounds(sequence).tracks.filter((t) => t.kind === 'video' && !t.disabled).flatMap((t) => t.clips)
    .find((c) => c.role !== 'facecam' && c.role !== 'broll' && c.startFrame <= frame && frame < c.startFrame + c.durationFrames) ?? null

/** Frames one gameplay clip, or all of them. Null goes back to centred. */
export function setFraming(sequence: Sequence, framing: Framing | null, clipId?: string): Sequence {
  // A clip inside a compound has the compound's ID in front of its own.
  const id = clipId?.split(':').at(-1)
  return alsoInside(sequence, (q) => ({
    ...q,
    tracks: q.tracks.map((t) => (t.kind !== 'video' ? t : {
      ...t,
      clips: t.clips.map((c) => {
        if (c.content || c.role === 'facecam' || c.role === 'broll' || (id && c.id !== id)) return c
        const { framing: _, ...rest } = c
        return framing ? { ...rest, framing } : rest
      }),
    })),
  }))
}

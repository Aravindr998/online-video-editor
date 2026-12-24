import { describe, expect, it } from 'vitest'
import {
  applyShortsLayout, clipPixels, createSequence, gameplayAt, getFacecamCrop, getFraming, panFraming, setFraming,
  splitClips, visibleSource, zoomFraming, type Asset, type Sequence,
} from './index.ts'

const asset: Asset = {
  id: 'a', name: 'x.mp4', size: 1, width: 1920, height: 1080,
  fps: { num: 60, den: 1 }, durationUs: 60_000_000, videoCodec: 'avc', audioCodec: 'aac',
}
const plain = createSequence({ id: 'h', assetId: 'a', name: 'x', inUs: 0, outUs: 10_000_000 }, asset)
const crop = { x: 0, y: 0.7, w: 0.25, h: 0.3 }
const short = applyShortsLayout(plain, crop)
const seen = (s: Sequence, frame = 0) => visibleSource(gameplayAt(s, frame)!, asset, s)
const pan = (s: Sequence, dx: number, dy: number) => setFraming(s, panFraming(gameplayAt(s, 0)!, asset, s, dx, dy))
const zoom = (s: Sequence, z: number, at?: { x: number; y: number }) => setFraming(s, zoomFraming(gameplayAt(s, 0)!, asset, s, z, at))

describe('framing', () => {
  it('starts centred and filling', () => {
    expect(getFraming(gameplayAt(short, 0)!, asset, short)).toEqual({ x: 0.5, y: 0.5, zoom: 1 })
  })
  it('follows the pointer exactly', () => {
    const before = seen(short)
    const after = seen(pan(short, 100, 0))
    expect(((before.x - after.x) / after.w) * clipPixels(gameplayAt(short, 0)!, short).w).toBeCloseTo(100)
  })
  it('keeps the point under the pointer still while zooming', () => {
    const at = { x: 0.3, y: 0.8 }
    const point = (s: Sequence) => { const r = seen(s); return [r.x + at.x * r.w, r.y + at.y * r.h] }
    const start = zoom(short, 1.5)
    point(zoom(start, 2.5, at)).forEach((v, i) => expect(v).toBeCloseTo(point(start)[i]!))
  })
  it('never leaves the picture, distorts it, or goes past the zoom limits', () => {
    for (const z of [0.1, 1, 1.7, 99]) {
      for (const [dx, dy] of [[1e5, 1e5], [-1e5, -1e5], [30, -50]] as const) {
        const r = seen(pan(zoom(short, z), dx, dy))
        expect(Math.min(r.x, r.y)).toBeGreaterThanOrEqual(-1e-9)
        expect(Math.max(r.x + r.w, r.y + r.h)).toBeLessThanOrEqual(1 + 1e-9)
        expect((r.w * 1920) / (r.h * 1080)).toBeCloseTo(1080 / 1344)
        expect(r.h).toBeGreaterThanOrEqual(0.25 - 1e-9)
      }
    }
  })
  it('has no dead zone after dragging past the edge', () => {
    expect(seen(pan(pan(short, 1e5, 0), -10, 0)).x).toBeGreaterThan(0)
  })
  it('is kept by splits, and can differ between them', () => {
    const cut = splitClips(pan(short, 200, 0), 300)
    expect(seen(cut, 400)).toEqual(seen(cut, 0))
    const one = setFraming(cut, { x: 0.9, y: 0.5, zoom: 2 }, gameplayAt(cut, 400)!.id)
    expect(seen(one, 0)).toEqual(seen(cut, 0))
    expect(seen(one, 400)).not.toEqual(seen(cut, 400))
  })
  it('never changes the facecam, even when set before the layout', () => {
    const later = applyShortsLayout(zoom(plain, 3), crop)
    const cam = later.tracks.flatMap((t) => t.clips).find((c) => c.role === 'facecam')!
    expect(cam.framing).toBeUndefined()
    expect(getFacecamCrop(later)).toEqual(crop)
    expect(getFraming(gameplayAt(later, 0)!, asset, later).zoom).toBe(3)
  })
  it('resets', () => expect(setFraming(zoom(short, 2), null)).toEqual(short))
})

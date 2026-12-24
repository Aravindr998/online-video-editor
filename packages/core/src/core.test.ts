import { describe, expect, it } from 'vitest'
import {
  applyShortsLayout, clampRect, coverCrop, createSequence, evaluateFrame, framesToUs, planSources,
  parseTime, snapFps, usToFrames, type Asset,
} from './index.ts'

const asset: Asset = {
  id: 'a', name: 'x.mp4', size: 1, width: 1920, height: 1080,
  fps: { num: 60000, den: 1001 }, durationUs: 3.6e10, videoCodec: 'h264', audioCodec: 'aac',
}
const highlight = { id: 'h', assetId: 'a', name: 'Fail', inUs: 5_000_000, outUs: 15_010_000 }
const crop = { x: 0, y: 0.7, w: 0.25, h: 0.3 }

describe('time', () => {
  it('round-trips frames through microseconds over ten hours', () => {
    for (const fps of [{ num: 30000, den: 1001 }, { num: 60000, den: 1001 }, { num: 24, den: 1 }]) {
      for (let f = 0; f < 2_160_000; f += 997) expect(usToFrames(framesToUs(f, fps), fps)).toBe(f)
    }
  })
  it('snaps measured rates', () => {
    expect(snapFps(59.6)).toEqual({ num: 60000, den: 1001 })
    expect(snapFps(29.97)).toEqual({ num: 30000, den: 1001 })
    expect(snapFps(144)).toEqual({ num: 60, den: 1 })
    expect(snapFps(NaN)).toEqual({ num: 30, den: 1 })
  })
  it('parses times', () => {
    expect(parseTime('1:02:03.5')).toBe(3_723_500_000)
    expect(parseTime('95')).toBe(95_000_000)
    expect(parseTime('abc')).toBeNull()
    expect(parseTime('')).toBeNull()
  })
})

describe('shorts layout', () => {
  const laidOut = applyShortsLayout(createSequence(highlight, asset), crop)
  const plan = planSources(laidOut)

  it('duplicates video but not audio', () => {
    expect(laidOut.tracks.map((t) => t.kind)).toEqual(['video', 'video', 'audio'])
    expect(laidOut.durationFrames).toBe(600)
  })
  it('draws both layers from one decoded source', () => {
    const { layers } = evaluateFrame(laidOut, { a: asset }, 123, plan)
    expect(layers).toHaveLength(2)
    expect(layers[0]!.source).toBe(layers[1]!.source)
    expect(plan.runs).toHaveLength(1)
  })
  it('fills the canvas with no gap between regions', () => {
    const [game, cam] = evaluateFrame(laidOut, { a: asset }, 0, plan).layers
    expect(cam!.dst).toEqual({ x: 0, y: 0, w: 1080, h: 576 })
    expect(game!.dst).toEqual({ x: 0, y: 576, w: 1080, h: 1344 })
  })
  it('re-applying changes the crop without adding a track', () => {
    expect(applyShortsLayout(laidOut, { ...crop, x: 0.5 }).tracks).toHaveLength(3)
  })
  it('draws nothing outside the sequence', () => {
    expect(evaluateFrame(laidOut, { a: asset }, 600, plan).layers).toHaveLength(0)
  })
})

describe('crops', () => {
  it('covers without distortion', () => {
    for (const dstAspect of [0.5, 1, 1.875, 4]) {
      const r = coverCrop(crop, 16 / 9, dstAspect)
      expect((r.w / r.h) * (16 / 9)).toBeCloseTo(dstAspect)
      expect(r.x).toBeGreaterThanOrEqual(crop.x)
      expect(r.y + r.h).toBeLessThanOrEqual(crop.y + crop.h + 1e-9)
    }
  })
  it('clamps into the frame', () => {
    expect(clampRect({ x: 0.9, y: -1, w: 0.5, h: 0 })).toEqual({ x: 0.5, y: 0, w: 0.5, h: 0.01 })
  })
})

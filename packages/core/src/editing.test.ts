import { describe, expect, it } from 'vitest'
import {
  allClips, applyLayout, applyShortsLayout, bezier, breakCompound, captionCues, clipEnd, copyClips, createSequence, cropWithAspect, deleteClips, describeMotion, drawnMask,
  ease, evaluateFrame, expandCompounds, fitAspect, framesAt, freezeFrame, getFacecamCrop, getLayout, hasShortsLayout, keyed, LAYOUTS, makeCompound, maskOutline, moveClips, pasteClips,
  planSources, restoreAudio, retimeWord, reverseClips, runSeconds, sequenceAssetId, setFacecamCrop, setGrouped, setLinked, setSpeed, setSpeedCurve, shownBox, slideClips, slipClips,
  sourceAt, sourceRange, SPEED_CURVES, splitClips, suggestHighlights, trimClip, updateClips, type Asset, type Clip, type Sequence, type SpeedPoint,
} from './index.ts'

const asset: Asset = { id: 'a', name: 'x.mp4', size: 1, width: 1920, height: 1080, fps: { num: 60, den: 1 }, durationUs: 60e6, videoCodec: 'avc', audioCodec: 'aac' }
const assets = { a: asset }
const whole = applyShortsLayout(createSequence({ id: 'h', assetId: 'a', name: 'x', inUs: 10e6, outUs: 20e6 }, asset), { x: 0, y: 0, w: 0.3, h: 0.3 })
const [cam, game, sound] = [0, 1, 2].map((i) => i)
const clip = (s: Sequence, track = 0, index = 0) => s.tracks[track]!.clips[index]!
const shape = (s: Sequence) => s.tracks.map((t) => t.clips.map((c) => [c.startFrame, clipEnd(c)]))
const every = (row: number[][]) => [row, row, row]
/** What each track shows at a frame, in seconds of the recording. */
const shows = (s: Sequence, frame: number) => expandCompounds(s).tracks.map((t) => {
  const c = t.clips.find((o) => o.startFrame <= frame && frame < clipEnd(o))
  return c ? +(sourceAt(c, frame - c.startFrame, s.fps) / 1e6).toFixed(3) : null
})
const curve: SpeedPoint[] = [{ us: 11e6, speed: 2 }, { us: 13e6, speed: 0.5 }, { us: 16e6, speed: 0.5 }, { us: 18e6, speed: 3 }]

describe('speed', () => {
  it('finds the position for a frame and the frame for a position', () => {
    for (const c of [{ sourceInUs: 10e6 }, { sourceInUs: 10e6, speed: 2.5 }, { sourceInUs: 19e6, speed: -1 }, { sourceInUs: 10e6, curve }, { sourceInUs: 19e6, speed: -0.5, curve }]) {
      for (const frame of [-20, 0, 7, 100, 250, 600]) expect(framesAt(c, sourceAt(c, frame, whole.fps), whole.fps)).toBeCloseTo(frame, 4)
    }
  })
  it('follows the curve: the measured speed is the one asked for', () => {
    const c = { sourceInUs: 10e6, curve }
    for (const [us, speed] of [[10.5e6, 2], [12e6, 1.25], [14e6, 0.5], [17e6, 1.75], [19e6, 3]] as const) {
      const f = framesAt(c, us, whole.fps)
      expect((sourceAt(c, f + 0.01, whole.fps) - sourceAt(c, f - 0.01, whole.fps)) / (0.02 * 1e6 / 60)).toBeCloseTo(speed, 2)
    }
  })
  it('keeps showing the same part of the recording', () => {
    for (const make of [(s: Sequence) => setSpeedCurve(s, [clip(s).id], curve), (s: Sequence) => setSpeed(s, [clip(s).id], 2), (s: Sequence) => reverseClips(s, [clip(s).id])]) {
      const s = make(whole)
      for (const c of allClips(s)) {
        const [from, to] = sourceRange(c, s.fps)
        expect(Math.abs(from - 10e6)).toBeLessThan(60_000)
        expect(Math.abs(to - 20e6)).toBeLessThan(60_000)
      }
      expect(new Set(s.tracks.map((t) => t.clips[0]!.durationFrames)).size).toBe(1)
    }
    const back = setSpeedCurve(setSpeedCurve(whole, [clip(whole).id], curve), [clip(whole).id], null)
    expect(Math.abs(back.durationFrames - 600)).toBeLessThan(2)
  })
  it('plays backwards from the end', () => {
    const s = reverseClips(whole, [clip(whole).id])
    expect(shows(s, 0)).toEqual([20, 20, 20])
    expect(shows(s, 300)).toEqual([15, 15, 15])
    expect(runSeconds(planSources(s).runs[0]!, 0, s)).toBeCloseTo(20 - 0.5 / 60, 5)
    expect(runSeconds(planSources(s).runs[0]!, 599, s)).toBeCloseTo(10 + 0.5 / 60, 5)
    expect(reverseClips(s, [clip(s).id])).toEqual(whole)
  })
  it('survives cuts and trims without changing what is shown', () => {
    for (const s of [reverseClips(whole, [clip(whole).id]), setSpeedCurve(whole, [clip(whole).id], curve), reverseClips(setSpeedCurve(whole, [clip(whole).id], curve), [clip(whole).id])]) {
      const frames = [0, 50, 149, 150, 151, 290, 400].filter((f) => f < s.durationFrames)
      const cut = splitClips(s, 150)
      expect(frames.map((f) => shows(cut, f))).toEqual(frames.map((f) => shows(s, f)))
      expect(planSources(cut).runs).toHaveLength(1)
      const trimmed = trimClip(s, assets, clip(s).id, 'start', 40, false)
      expect(shows(trimmed, 150)).toEqual(shows(s, 150))
      expect(shows(trimClip(trimmed, assets, clip(trimmed).id, 'start', -40, false), 20)).toEqual(shows(s, 20))
    }
  })
  it('can only be trimmed out as far as the recording goes', () => {
    const s = reverseClips(whole, [clip(whole).id])
    const out = trimClip(s, assets, clip(s).id, 'end', 99999, false)
    expect(sourceRange(clip(out), s.fps)[0]).toBeGreaterThanOrEqual(-1)
    expect(clip(out).durationFrames).toBe(1200)
    const early = trimClip(moveClips(s, [clip(s).id], 9000), assets, clip(s).id, 'start', -99999, false)
    expect(sourceRange(clip(early), s.fps)[1]).toBeCloseTo(60e6, -2)
  })
  it('slips within the recording in every direction', () => {
    for (const s of [reverseClips(whole, [clip(whole).id]), setSpeedCurve(whole, [clip(whole).id], curve)]) {
      for (const d of [99999, -99999]) {
        const [from, to] = sourceRange(clip(slipClips(s, assets, [clip(s).id], d)), s.fps)
        expect(from).toBeGreaterThanOrEqual(-2)
        expect(to).toBeLessThanOrEqual(60e6 + 2)
      }
    }
  })
  it('holds the frame that was shown', () => {
    const s = freezeFrame(reverseClips(whole, [clip(whole).id]), 300, 60)
    const held = s.tracks[0]!.clips.find((c) => c.speed === 0)!
    expect(held.sourceInUs).toBeCloseTo(15e6 - 1e6 / 60, -1)
  })
  it('puts captions where the words are, and none on reversed speech', () => {
    const words = { a: [{ text: 'hello', startUs: 14e6, endUs: 14.5e6 }] }
    const s = setSpeedCurve(whole, [clip(whole).id], curve)
    const cue = captionCues(s, words, 4)[0]!
    expect(cue.words[0]!.startFrame).toBe(Math.round(framesAt(clip(s), 14e6, s.fps)))
    expect(captionCues(reverseClips(whole, [clip(whole).id]), words, 4)).toEqual([])
  })
  it('offers curves that work', () => {
    for (const { points } of SPEED_CURVES) {
      const s = setSpeedCurve(whole, [clip(whole).id], points.map((p) => ({ us: 10e6 + p.at * 10e6, speed: p.speed })))
      expect(s.durationFrames).toBeGreaterThan(100)
    }
  })
})

describe('slide', () => {
  const three = splitClips(splitClips(whole, 200), 400)
  it('moves a clip while its neighbours make room', () => {
    const s = slideClips(three, assets, clip(three, 0, 1).id, 30)
    expect(shape(s)).toEqual(every([[0, 230], [230, 430], [430, 600]]))
    expect(shows(s, 230)[0]).toBeCloseTo(10 + 200 / 60, 2)
    expect(shows(s, 500)).toEqual(shows(three, 500))
  })
  it('stops when a neighbour would vanish', () => {
    expect(shape(slideClips(three, assets, clip(three, 0, 1).id, 9999))).toEqual(every([[0, 399], [399, 599], [599, 600]]))
    expect(shape(slideClips(three, assets, clip(three, 0, 1).id, -9999))).toEqual(every([[0, 1], [1, 201], [201, 600]]))
  })
  it('moves within free space when nothing touches', () => {
    const gap = moveClips(whole, [clip(whole).id], 100)
    expect(shape(slideClips(gap, assets, clip(gap).id, -500))).toEqual(every([[0, 600]]))
  })
})

describe('groups', () => {
  const split = splitClips(whole, 300)
  const parts = setLinked(split, allClips(split).map((c) => c.id), false)
  const [a, b] = [clip(parts, 0, 1).id, clip(parts, 1, 1).id]
  const grouped = setGrouped(parts, [a, b], true)
  it('move and are deleted together but are cut alone', () => {
    expect(shape(moveClips(grouped, [a], 20)).map((t) => t[1]![0])).toEqual([320, 320, 300])
    expect(allClips(deleteClips(grouped, [a], false))).toHaveLength(allClips(grouped).length - 2)
    expect(allClips(splitClips(grouped, 400, [a]))).toHaveLength(allClips(grouped).length + 1)
  })
  it('come apart again, and copies form their own group', () => {
    expect(allClips(setGrouped(grouped, [a], false)).some((c) => c.groupId)).toBe(false)
    const pasted = pasteClips(grouped, copyClips(grouped, [a])!, 700)
    expect(new Set(allClips(pasted).map((c) => c.groupId).filter(Boolean)).size).toBe(2)
  })
})

describe('compound clips', () => {
  const three = splitClips(splitClips(whole, 200), 400)
  const ids = [clip(three, 0, 1).id, clip(three, 0, 2).id]
  const made = makeCompound(three, ids, 'Bit')!
  const strip = (s: Sequence) => s.tracks.map((t) => t.clips.map(({ id: _, linkId: __, ...c }) => c))
  it('is one clip that shows exactly what was joined', () => {
    expect(made.sequence.tracks.flatMap((t) => t.clips).filter((c) => c.content?.type === 'compound')).toHaveLength(1)
    expect(made.sequence.durationFrames).toBe(600)
    expect(strip(expandCompounds(made.sequence))).toEqual(strip(three))
    for (const f of [0, 199, 200, 350, 401, 599]) expect(shows(made.sequence, f)).toEqual(shows(three, f))
    expect(planSources(made.sequence).runs).toEqual(planSources(three).runs)
  })
  it('draws the same picture', () => {
    const simple = (s: Sequence, f: number) => evaluateFrame(s, assets, f, planSources(s)).layers.map(({ source, dst, src }) => ({ source, dst, src }))
    for (const f of [100, 250, 450]) expect(simple(made.sequence, f)).toEqual(simple(three, f))
  })
  it('can be cut, trimmed and moved like any clip', () => {
    const cut = splitClips(made.sequence, 300)
    expect(new Set(allClips(expandCompounds(cut)).map((c) => c.id)).size).toBe(allClips(expandCompounds(cut)).length)
    for (const f of [250, 299, 300, 420, 599]) expect(shows(cut, f)).toEqual(shows(three, f))
    const short = trimClip(made.sequence, assets, made.id, 'start', 50, false)
    expect(shows(short, 300)).toEqual(shows(three, 300))
    expect(shows(short, 220)).toEqual([null, null, null])
    expect(trimClip(made.sequence, assets, made.id, 'end', 500, false)).toEqual(made.sequence)
    expect(shows(moveClips(made.sequence, [made.id], 100), 350)).toEqual(shows(three, 250))
  })
  it('comes apart again', () => {
    expect(strip(breakCompound(made.sequence, made.id))).toEqual(strip(three))
    const parts = breakCompound(splitClips(made.sequence, 300), allClips(splitClips(made.sequence, 300)).find((c) => c.content)!.id)
    expect(parts.tracks).toHaveLength(3)
  })
  it('takes part in changes to the whole layer', () => {
    const all = makeCompound(whole, [clip(whole).id], 'All')!.sequence
    expect(hasShortsLayout(all)).toBe(true)
    expect(sequenceAssetId(all)).toBe('a')
    const crop = { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }
    expect(getFacecamCrop(setFacecamCrop(all, crop))).toEqual(crop)
    const layout = getLayout('equal')
    expect(strip(expandCompounds(applyLayout(all, layout)))).toEqual(strip(applyLayout(whole, layout)))
  })
  it('holds other compounds', () => {
    const outer = makeCompound(made.sequence, allClips(made.sequence).map((c) => c.id), 'Outer')!
    for (const f of [0, 250, 599]) expect(shows(outer.sequence, f)).toEqual(shows(three, f))
  })
  it('describes its edits as movement without failing', () => {
    expect(() => describeMotion(three, made.sequence)).not.toThrow()
  })
})

describe('original audio', () => {
  it('comes back wherever it is missing', () => {
    const cut = splitClips(whole, 300)
    const silent = deleteClips(setLinked(cut, allClips(cut).map((c) => c.id), false), [clip(cut, sound, 1).id], false)
    const s = restoreAudio(silent, assets)
    expect(shape(s)[sound!]).toEqual([[0, 300], [300, 600]])
    expect(shows(s, 400)).toEqual(shows(whole, 400))
    expect(clip(s, sound, 1).linkId).toBe(clip(s, game, 1).linkId)
    expect(restoreAudio(s, assets)).toBe(s)
    expect(restoreAudio(whole, assets)).toBe(whole)
  })
  it('comes back when its whole track is gone, at the right speed', () => {
    const fast = setSpeed(whole, [clip(whole).id], 2)
    const s = restoreAudio({ ...fast, tracks: fast.tracks.filter((t) => t.kind === 'video') }, assets)
    expect(shows(s, 100)).toEqual(shows(fast, 100))
    expect(s.tracks.at(-1)!.clips[0]!.speed).toBe(2)
  })
})

describe('shape and place', () => {
  const boxOf = (change: Partial<Clip>, frame = 0) => { const s = updateClips(whole, [clip(whole, game).id], (c) => ({ ...c, ...change })); return shownBox(clip(s, game), s, frame) }
  const plain = boxOf({}).box
  it('stretches each way on its own', () => {
    const { box } = boxOf({ look: { scaleX: 2, scaleY: 0.5 } })
    expect([box.w / plain.w, box.h / plain.h]).toEqual([2, 0.5])
    expect(box.x + box.w / 2).toBeCloseTo(plain.x + plain.w / 2)
  })
  it('keeps the anchor where it is', () => {
    const spot = ({ box, rotation }: ReturnType<typeof boxOf>, ax: number, ay: number) => {
      const a = (rotation * Math.PI) / 180
      const [dx, dy] = [(ax - 0.5) * box.w, (ay - 0.5) * box.h]
      return [box.x + box.w / 2 + dx * Math.cos(a) - dy * Math.sin(a), box.y + box.h / 2 + dx * Math.sin(a) + dy * Math.cos(a)]
    }
    const turned = spot(boxOf({ look: { scale: 1.7, scaleX: 0.6, rotation: 35, anchor: { x: 0.2, y: 0.9 } } }), 0.2, 0.9)
    const still = spot(boxOf({}), 0.2, 0.9)
    expect(turned[0]).toBeCloseTo(still[0]!)
    expect(turned[1]).toBeCloseTo(still[1]!)
  })
  it('locks the shape of a crop', () => {
    for (const side of [[1, 1], [-1, -1], [1, 0], [0, -1], [-1, 1]] as [number, number][]) {
      for (const to of [{ x: 0.9, y: 0.8 }, { x: 0.05, y: 0.02 }, { x: 0.5, y: 0.99 }]) {
        const r = cropWithAspect({ x: 0.3, y: 0.3, w: 0.2, h: 0.2 }, side, to, 1.5)
        expect(r.w / r.h).toBeCloseTo(1.5)
        expect(Math.min(r.x, r.y)).toBeGreaterThanOrEqual(-1e-9)
        expect(Math.max(r.x + r.w, r.y + r.h)).toBeLessThanOrEqual(1 + 1e-9)
      }
    }
    expect(fitAspect({ x: 0.8, y: 0.8, w: 0.2, h: 0.2 }, 0.5)).toMatchObject({ w: expect.closeTo(0.1414, 3) })
  })
  it('turns a drawn line into a few points', () => {
    const circle = Array.from({ length: 300 }, (_, i) => ({ x: 0.5 + 0.3 * Math.cos(i / 47.7), y: 0.5 + 0.3 * Math.sin(i / 47.7) }))
    const points = drawnMask(circle)
    expect(points.length).toBeLessThanOrEqual(40)
    expect(points.length).toBeGreaterThan(6)
    const outline = maskOutline({ points, smooth: true, feather: 0 })
    expect(outline.length).toBeLessThanOrEqual(256)
    for (let i = 0; i < outline.length; i += 2) expect(Math.hypot(outline[i]! - 0.5, outline[i + 1]! - 0.5)).toBeCloseTo(0.3, 1)
  })
})

describe('keyframe curves', () => {
  it('draws the CSS curves', () => {
    expect(bezier([0.42, 0, 0.58, 1], 0.5)).toBeCloseTo(0.5)
    expect(bezier([0.25, 0.1, 0.25, 1], 0.5)).toBeCloseTo(0.8024, 3)
    expect(ease('bezier', 0.3, [1 / 3, 1 / 3, 2 / 3, 2 / 3])).toBeCloseTo(0.3)
  })
  it('is used between keyframes', () => {
    const c = { ...clip(whole), keys: { scale: [{ frame: 0, value: 1, ease: 'bezier', curve: [0, 1, 0, 1] }, { frame: 100, value: 2, ease: 'linear' }] } } as Clip
    expect(keyed(c, 'scale', 20, 1)).toBeGreaterThan(1.8)
  })
})

describe('words', () => {
  const words = [0, 1, 2].map((i) => ({ text: `${i}`, startUs: i * 1e6, endUs: i * 1e6 + 9e5 }))
  it('push their neighbours but never swap', () => {
    const early = retimeWord(words, 1, 'start', 4e5)
    expect(early.map((w) => [w.startUs, w.endUs])).toEqual([[0, 4e5], [4e5, 19e5], [2e6, 29e5]])
    for (const part of ['start', 'end', 'move'] as const) for (const us of [-9e9, 0, 15e5, 9e9]) {
      const next = retimeWord(words, 1, part, us)
      next.forEach((w, i) => { expect(w.endUs - w.startUs).toBeGreaterThanOrEqual(40_000); if (i) expect(w.startUs).toBeGreaterThanOrEqual(next[i - 1]!.endUs) })
    }
  })
})

it('suggests moments with laughter and sudden changes', () => {
  const levels = new Float32Array(6000).fill(0.05)
  const laughter = new Array(600).fill(0.02); laughter[100] = laughter[101] = 0.9
  const changes = new Array(600).fill(0.03); changes[400] = 0.8
  const found = suggestHighlights({ levels, laughter, changes, durationUs: 600e6, count: 2, before: 5, after: 5 } as never)
  expect(found.map((f) => f.reasons).flat().sort()).toEqual(['laughter', 'picture'])
})
void [cam, LAYOUTS]

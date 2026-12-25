import { describe, expect, it } from 'vitest'
import {
  allClips, applyShortsLayout, clipEnd, closeGaps, createSequence, deleteClips, describeMotion, moveClips, planSources, removeRange, setLinked,
  splitClips, trimClip, toggleTrack, uncutRange, updateTrack, type Asset, type Sequence,
} from './index.ts'

const asset: Asset = {
  id: 'a', name: 'x.mp4', size: 1, width: 1920, height: 1080,
  fps: { num: 60000, den: 1001 }, durationUs: 60_060_000, videoCodec: 'avc', audioCodec: 'aac',
}
const assets = { a: asset }
// 600 frames starting 10.01 s (600 frames) into a 3600-frame recording.
const whole = applyShortsLayout(
  createSequence({ id: 'h', assetId: 'a', name: 'x', inUs: 10_010_000, outUs: 20_020_000 }, asset),
  { x: 0, y: 0, w: 0.3, h: 0.3 },
)
const three = splitClips(splitClips(whole, 200), 400)
/** [start, end] of each clip per track. */
const shape = (s: Sequence) => s.tracks.map((t) => t.clips.map((c) => [c.startFrame, clipEnd(c)]))
const every = (row: number[][]) => [row, row, row]
const at = (s: Sequence, track: number, index: number) => s.tracks[track]!.clips[index]!

/** Rules no edit may break. */
function check(s: Sequence) {
  for (const t of s.tracks) {
    t.clips.forEach((c, i) => {
      expect(c.startFrame).toBeGreaterThanOrEqual(i ? clipEnd(t.clips[i - 1]!) : 0)
      expect(c.durationFrames).toBeGreaterThan(0)
      expect(c.sourceInUs).toBeGreaterThanOrEqual(0)
      expect(c.sourceInUs + (c.durationFrames * 1001e6) / 60000).toBeLessThan(asset.durationUs + 20_000)
    })
  }
  expect(s.durationFrames).toBe(Math.max(1, ...allClips(s).map(clipEnd)))
  return s
}

describe('split', () => {
  it('cuts every track and keeps showing the same source', () => {
    expect(shape(check(three))).toEqual(every([[0, 200], [200, 400], [400, 600]]))
    expect(planSources(three).runs).toHaveLength(1)
  })
  it('links the new halves to each other, not to the old ones', () => {
    const ids = three.tracks.map((t) => t.clips[1]!.linkId)
    expect(new Set(ids).size).toBe(1)
    expect(ids[0]).not.toBe(at(three, 0, 0).linkId)
  })
  it('does nothing at an existing cut', () => expect(shape(splitClips(three, 200))).toEqual(shape(three)))
  it('splits only the selection when it is under the playhead', () => {
    const loose = setLinked(whole, [at(whole, 0, 0).id], false)
    expect(shape(splitClips(loose, 100, [at(loose, 2, 0).id])).map((t) => t.length)).toEqual([1, 1, 2])
  })
})

describe('delete', () => {
  it('cuts out the middle and closes the space on all tracks', () => {
    const cut = check(deleteClips(three, [at(three, 0, 1).id], true))
    expect(shape(cut)).toEqual(every([[0, 200], [200, 400]]))
    expect(planSources(cut).runs).toHaveLength(2)
  })
  it('can leave a gap, and close it later', () => {
    const gap = check(deleteClips(three, [at(three, 0, 1).id], false))
    expect(shape(gap)).toEqual(every([[0, 200], [400, 600]]))
    expect(shape(check(closeGaps(gap)))).toEqual(every([[0, 200], [200, 400]]))
  })
  it('keeps sync by not closing space another track still uses', () => {
    const loose = setLinked(three, [at(three, 2, 1).id], false)
    const cut = check(deleteClips(loose, [at(loose, 2, 1).id], true))
    expect(shape(cut)[0]).toEqual([[0, 200], [200, 400], [400, 600]])
    expect(shape(cut)[2]).toEqual([[0, 200], [400, 600]])
  })
  it('survives deleting everything', () => {
    expect(check(deleteClips(three, allClips(three).map((c) => c.id), true)).durationFrames).toBe(1)
  })
})

describe('trim', () => {
  const middle = at(three, 0, 1).id
  it('shortens with and without closing the space', () => {
    expect(shape(check(trimClip(three, assets, middle, 'end', -50, true)))).toEqual(every([[0, 200], [200, 350], [350, 550]]))
    expect(shape(check(trimClip(three, assets, middle, 'end', -50, false)))).toEqual(every([[0, 200], [200, 350], [400, 600]]))
    expect(shape(check(trimClip(three, assets, middle, 'start', 50, false)))).toEqual(every([[0, 200], [250, 400], [400, 600]]))
  })
  it('trimming the start skips footage', () => {
    const t = check(trimClip(three, assets, middle, 'start', 50, true))
    expect(shape(t)).toEqual(every([[0, 200], [200, 350], [350, 550]]))
    expect(at(t, 0, 1).sourceInUs - at(three, 0, 1).sourceInUs).toBeCloseTo((50 * 1001e6) / 60000, -1)
  })
  it('brings back footage from outside the highlight', () => {
    const first = at(three, 0, 0).id
    const t = check(trimClip(three, assets, first, 'start', -100, true))
    expect(shape(t)).toEqual(every([[0, 300], [300, 500], [500, 700]]))
  })
  it('stops at the ends of the recording', () => {
    const start = check(trimClip(whole, assets, at(whole, 0, 0).id, 'start', -99999, true))
    expect(at(start, 0, 0).sourceInUs).toBe(0)
    expect(start.durationFrames).toBe(1200)
    expect(check(trimClip(whole, assets, at(whole, 0, 0).id, 'end', 99999, true)).durationFrames).toBe(3000)
  })
  it('stops at a neighbour when not rippling, and keeps at least a frame', () => {
    expect(shape(trimClip(three, assets, middle, 'end', 50, false))).toEqual(shape(three))
    expect(shape(check(trimClip(three, assets, middle, 'end', -9999, true)))).toEqual(every([[0, 200], [200, 201], [201, 401]]))
  })
})

describe('move', () => {
  it('jumps to the nearest place that fits', () => {
    const last = at(three, 1, 2).id
    expect(shape(moveClips(three, [last], -30))).toEqual(shape(three))
    expect(shape(check(moveClips(three, [last], 80)))).toEqual(every([[0, 200], [200, 400], [480, 680]]))
    const moved = check(moveClips(three, [at(three, 0, 0).id], 650))
    expect(shape(moved)).toEqual(every([[200, 400], [400, 600], [650, 850]]))
    expect(shape(check(closeGaps(moved)))).toEqual(every([[0, 200], [200, 400], [400, 600]]))
  })
  it('never goes before zero', () => expect(shape(check(moveClips(three, [at(three, 0, 0).id], -500)))).toEqual(shape(three)))
  it('unlinked layers need their own source', () => {
    const loose = setLinked(whole, [at(whole, 0, 0).id], false)
    const moved = check(moveClips(loose, [at(loose, 1, 0).id], 30))
    expect(planSources(moved).runs).toHaveLength(2)
    expect(planSources(toggleTrack(moved, moved.tracks[1]!.id)).runs).toHaveLength(1)
  })
})

describe('trim to a cut', () => {
  it('finds the cuts around a frame, and nothing at a cut', () => {
    expect(uncutRange(three, 250)).toEqual({ from: 200, to: 400 })
    expect(uncutRange(three, 200)).toBeNull()
    expect(uncutRange(three, 0)).toBeNull()
    expect(uncutRange(deleteClips(three, [at(three, 0, 1).id], false), 250)).toBeNull()
  })
  it('removes up to the next cut, or back to the previous one', () => {
    const after = check(removeRange(three, 250, 400))
    expect(shape(after)).toEqual(every([[0, 200], [200, 250], [250, 450]]))
    const back = check(removeRange(three, 200, 250))
    expect(shape(back)).toEqual(every([[0, 200], [200, 350], [350, 550]]))
    expect(at(back, 0, 1).id).toBe(at(three, 0, 1).id)
    expect(at(back, 0, 1).sourceInUs - at(three, 0, 1).sourceInUs).toBeCloseTo((50 * 1001e6) / 60000, -1)
  })
  it('cuts the middle out of a longer clip on another track', () => {
    const audio = at(whole, 2, 0).id
    const loose = splitClips(setLinked(whole, [audio], false), 200)
    const joined = { ...loose, tracks: loose.tracks.map((t, i) => (i === 2 ? whole.tracks[2]! : t)) }
    const cut = check(removeRange(joined, 200, 260))
    expect(shape(cut)[2]).toEqual([[0, 200], [200, 540]])
    expect(at(cut, 2, 0).linkId).not.toBe(at(cut, 2, 1).linkId)
  })
  it('leaves locked tracks alone, and then keeps the space', () => {
    const locked = updateTrack(three, three.tracks[2]!.id, { locked: true })
    const cut = check(removeRange(locked, 250, 400))
    expect(shape(cut)[2]).toEqual([[0, 200], [200, 400], [400, 600]])
    expect(shape(cut)[0]).toEqual([[0, 200], [200, 250], [400, 600]])
  })
})

describe('motion of an edit', () => {
  const gone = (m: ReturnType<typeof describeMotion>) => m.removed.filter((r) => r.trackId === three.tracks[0]!.id).map((r) => [r.clip.startFrame, clipEnd(r.clip)])
  it('shows nothing for a split, or for undoing one', () => {
    for (const [a, b] of [[whole, three], [three, whole]] as const) {
      const m = describeMotion(a, b)
      expect(m.removed).toEqual([])
      for (const c of allClips(b)) expect(m.moves.get(c.id)).toEqual({ from: c.startFrame, newStart: 0, newEnd: 0 })
    }
  })
  it('a deleted clip is gone and the next one slides', () => {
    const cut = deleteClips(three, [at(three, 0, 1).id], true)
    const m = describeMotion(three, cut)
    expect(gone(m)).toEqual([[200, 400]])
    expect(m.moves.get(at(cut, 0, 1).id)).toEqual({ from: 400, newStart: 0, newEnd: 0 })
    const back = describeMotion(cut, three)
    expect(back.removed).toEqual([])
    expect(back.moves.has(at(three, 0, 1).id)).toBe(false)
  })
  it('a trimmed part is gone and the rest slides, and undo brings it back', () => {
    const end = removeRange(three, 250, 400)
    expect(gone(describeMotion(three, end))).toEqual([[250, 400]])
    expect(describeMotion(end, three).moves.get(at(three, 0, 1).id)).toEqual({ from: 200, newStart: 0, newEnd: 150 })
    const start = removeRange(three, 200, 250)
    const m = describeMotion(three, start)
    expect(gone(m)).toEqual([[200, 250]])
    expect(m.moves.get(at(start, 0, 1).id)).toEqual({ from: 250, newStart: 0, newEnd: 0 })
    expect(describeMotion(start, three).moves.get(at(three, 0, 1).id)).toEqual({ from: 150, newStart: 50, newEnd: 0 })
  })
  it('follows a cut and a delete made at once', () => {
    const m = describeMotion(whole, removeRange(whole, 100, 300))
    expect(gone(m)).toEqual([[100, 300]])
  })
})

it('stays valid through random edits', () => {
  let seed = 7
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  let s = whole
  for (let i = 0; i < 3000; i++) {
    const clips = allClips(s)
    const id = clips[random(clips.length || 1)]?.id
    const d = random(400) - 200
    const ripple = !random(2)
    switch (random(id ? 8 : 1)) {
      case 0: if (!id || clips.length > 60) s = whole; else s = splitClips(s, random(s.durationFrames), ripple ? [id] : []); break
      case 1: s = trimClip(s, assets, id!, 'start', d, ripple); break
      case 2: s = trimClip(s, assets, id!, 'end', d, ripple); break
      case 3: s = moveClips(s, [id!], d); break
      case 4: if (!random(3)) s = deleteClips(s, [id!], ripple); break
      case 5: s = setLinked(s, [id!], false); break
      case 6: s = closeGaps(s); break
      case 7: {
        const range = uncutRange(s, random(s.durationFrames))
        if (range && allClips(s).length > 3) s = removeRange(s, range.from + (ripple ? random(range.to - range.from) : 0), range.to)
        break
      }
    }
    check(s)
  }
})

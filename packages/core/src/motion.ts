import type { Clip, Sequence } from './model.ts'
import { framesAt, rateKey, sourceAt } from './speed.ts'
import { allClips, clipEnd, clipSpeed } from './timeline.ts'

/*
 * What an edit did to the clips, so the timeline can show it as movement.
 * Everything is described in frames of the timeline as it was before the edit.
 */

export interface ClipMove {
  /** Where the clip's first frame was before the edit. */
  from: number
  /** Frames at each end that were not on the timeline before. */
  newStart: number
  newEnd: number
}
export interface Motion {
  /** By clip ID. A clip that isn't listed is entirely new. */
  moves: Map<string, ClipMove>
  /** Parts of clips that are gone, with their old positions. */
  removed: { trackId: string; clip: Clip }[]
}

type Range = [number, number]
/** What is left of a range after taking others out of it. */
const subtract = (range: Range, taken: Range[]) => taken.reduce<Range[]>((left, [from, to]) =>
  left.flatMap(([a, b]): Range[] => (to <= a || from >= b ? [[a, b]] : [[a, from], [to, b]].filter(([x, y]) => y! > x!) as Range[])), [range])

export function describeMotion(before: Sequence, after: Sequence): Motion {
  /** The recording's position in timeline frames, or null where a clip has no moving source. */
  const source = (c: Clip) => (c.content || !clipSpeed(c) ? null : framesAt({ sourceInUs: 0, speed: c.speed, curve: c.curve }, c.sourceInUs, before.fps))
  const old = before.tracks.flatMap((t) => t.clips.map((clip) => ({ clip, trackId: t.id })))
  const byId = new Map(old.map((o) => [o.clip.id, o]))
  const moves = new Map<string, ClipMove>()
  /** Old timeline ranges that are still shown, by the clip they were part of. */
  const kept = new Map<string, Range[]>()
  const keep = (id: string, range: Range) => kept.set(id, [...(kept.get(id) ?? []), range])

  /** Clips of a track that continue each other look like one, so a cut between them doesn't matter. */
  const continues = (a: Clip, b: Clip) => {
    const [x, y] = [source(a), source(b)]
    if (a.assetId !== b.assetId || rateKey(a) !== rateKey(b)) return false
    return x === null || y === null ? a.content === b.content && a.speed === b.speed : Math.abs((a.startFrame - x) - (b.startFrame - y)) < 0.5
  }

  for (const track of after.tracks) {
    for (const clip of track.clips) {
      const same = byId.get(clip.id)?.clip
      if (same && (same.durationFrames === clip.durationFrames || rateKey(same) !== rateKey(clip))) {
        // Moved, slipped or changed speed: the same clip as before, all of it.
        moves.set(clip.id, { from: same.startFrame, newStart: 0, newEnd: 0 })
        keep(same.id, [same.startFrame, clipEnd(same)])
        continue
      }
      const position = source(clip)
      const origin = same ?? old.find(({ clip: o, trackId }) => {
        if (trackId !== track.id || o.assetId !== clip.assetId || rateKey(o) !== rateKey(clip)) return false
        const start = source(o)
        if (start === null || position === null) return !!o.content && o.content === clip.content
        return position > start - 0.5 && position + clip.durationFrames < start + o.durationFrames + 0.5
      })?.clip
      if (!origin) continue
      const start = source(origin)
      const from = start !== null && position !== null ? origin.startFrame + Math.round(position - start)
        : clipEnd(origin) === clipEnd(clip) ? clip.startFrame : origin.startFrame
      const range: Range = [from, from + clip.durationFrames]
      const seen = old.filter((o) => o.trackId === track.id && continues(o.clip, origin)).map((o) => o.clip)
      for (const o of seen) keep(o.id, range)
      const fresh = subtract(range, seen.map((o) => [o.startFrame, clipEnd(o)]))
      moves.set(clip.id, {
        from,
        newStart: Math.max(0, ...fresh.filter(([a]) => a === range[0]).map(([a, b]) => b - a)),
        newEnd: Math.max(0, ...fresh.filter(([, b]) => b === range[1]).map(([a, b]) => b - a)),
      })
    }
  }

  const removed = old.flatMap(({ clip, trackId }) => subtract([clip.startFrame, clipEnd(clip)], kept.get(clip.id) ?? []).map(([a, b]) => ({
    trackId, clip: {
      ...clip, keys: undefined, startFrame: a, durationFrames: b - a,
      sourceInUs: Math.round(sourceAt(clip, a - clip.startFrame, before.fps)),
    },
  })))
  return { moves, removed }
}

/** Whether two versions of a Short have their clips in the same places. */
export const sameClips = (a: Sequence, b: Sequence) => {
  const [x, y] = [allClips(a), allClips(b)]
  return x.length === y.length && x.every((c, i) => c.id === y[i]!.id && c.startFrame === y[i]!.startFrame && c.durationFrames === y[i]!.durationFrames)
}

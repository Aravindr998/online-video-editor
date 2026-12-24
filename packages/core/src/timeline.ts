import type { Asset, Clip, Sequence } from './model.ts'
import { framesToUs, usToFrames } from './time.ts'

/*
 * Timeline edits. Each returns a new sequence and never changes the one it was given.
 * Clips on one track never overlap. Linked clips (picture, facecam, sound) are edited together.
 * "Ripple" closes or opens space on every track at once, so tracks can't slip out of sync.
 */

type Assets = Record<string, Asset>
export type Edge = 'start' | 'end'

export const clipEnd = (clip: Clip) => clip.startFrame + clip.durationFrames
export const allClips = (sequence: Sequence) => sequence.tracks.flatMap((t) => t.clips)
export const sequenceAssetId = (sequence: Sequence) => allClips(sequence)[0]?.assetId ?? null

/** Adds every clip linked to the given ones. */
export function withLinked(sequence: Sequence, ids: Iterable<string>): Set<string> {
  const chosen = new Set(ids)
  const clips = allClips(sequence)
  const links = new Set(clips.filter((c) => chosen.has(c.id) && c.linkId).map((c) => c.linkId))
  return new Set(clips.filter((c) => chosen.has(c.id) || (c.linkId && links.has(c.linkId))).map((c) => c.id))
}

/** Applies a change to every clip; return [] to remove it or several to split it. */
function mapClips(sequence: Sequence, change: (clip: Clip) => Clip[]): Sequence {
  const tracks = sequence.tracks.map((t) => ({
    ...t, clips: t.clips.flatMap(change).sort((a, b) => a.startFrame - b.startFrame),
  }))
  const durationFrames = Math.max(1, ...tracks.flatMap((t) => t.clips.map(clipEnd)))
  return { ...sequence, tracks, durationFrames }
}

/** Removes an empty range from all tracks. Does nothing if any track still uses it. */
function closeRange(sequence: Sequence, from: number, to: number): Sequence {
  if (to <= from || allClips(sequence).some((c) => c.startFrame < to && clipEnd(c) > from)) return sequence
  return mapClips(sequence, (c) => [c.startFrame >= to ? { ...c, startFrame: c.startFrame - (to - from) } : c])
}

/** Splits the clips under a frame. Uses the selection if it is there, otherwise every track. */
export function splitClips(sequence: Sequence, frame: number, selected: Iterable<string> = []): Sequence {
  const under = (c: Clip) => c.startFrame < frame && clipEnd(c) > frame
  const chosen = withLinked(sequence, selected)
  const useSelection = allClips(sequence).some((c) => chosen.has(c.id) && under(c))
  const rightLinks = new Map<string, string>()
  return mapClips(sequence, (c) => {
    if (!under(c) || (useSelection && !chosen.has(c.id))) return [c]
    const left = frame - c.startFrame
    if (c.linkId && !rightLinks.has(c.linkId)) rightLinks.set(c.linkId, crypto.randomUUID())
    return [
      { ...c, durationFrames: left },
      {
        ...c, id: crypto.randomUUID(), linkId: c.linkId && rightLinks.get(c.linkId)!,
        startFrame: frame, durationFrames: c.durationFrames - left,
        sourceInUs: c.sourceInUs + framesToUs(left, sequence.fps),
      },
    ]
  })
}

export function deleteClips(sequence: Sequence, ids: Iterable<string>, ripple: boolean): Sequence {
  const chosen = withLinked(sequence, ids)
  const removed = allClips(sequence).filter((c) => chosen.has(c.id))
  const result = mapClips(sequence, (c) => (chosen.has(c.id) ? [] : [c]))
  return ripple ? closeGaps(result, removed) : result
}

/** Closes space that no track uses. With `within`, only where those clips used to be. */
export function closeGaps(sequence: Sequence, within?: Clip[]): Sequence {
  const gaps: [number, number][] = []
  let end = 0
  for (const clip of allClips(sequence).sort((a, b) => a.startFrame - b.startFrame)) {
    if (clip.startFrame > end) gaps.push([end, clip.startFrame])
    end = Math.max(end, clipEnd(clip))
  }
  const ranges = within
    ? gaps.flatMap(([from, to]) => merge(within.map((c) => [Math.max(from, c.startFrame), Math.min(to, clipEnd(c))])))
    : gaps
  return ranges.sort((a, b) => b[0] - a[0]).reduce((result, [from, to]) => closeRange(result, from, to), sequence)
}

function merge(ranges: [number, number][]) {
  const merged: [number, number][] = []
  for (const [from, to] of ranges.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  return merged
}

/** Moves one edge of a clip (and its linked clips) by `delta` frames, as far as footage and neighbours allow. */
export function trimClip(sequence: Sequence, assets: Assets, id: string, edge: Edge, delta: number, ripple: boolean): Sequence {
  const chosen = withLinked(sequence, [id])
  const group = allClips(sequence).filter((c) => chosen.has(c.id))
  const target = group.find((c) => c.id === id)
  if (!target || !delta) return sequence
  const extending = edge === 'start' ? delta < 0 : delta > 0
  const at = edge === 'start' ? target.startFrame : clipEnd(target)

  // Footage available beyond the edge, and at least one frame left inside it.
  let limit = Math.abs(delta)
  for (const c of group) {
    const spare = edge === 'start'
      ? Math.floor((c.sourceInUs * sequence.fps.num) / (sequence.fps.den * 1e6) + 0.01)
      : usToFrames(assets[c.assetId]!.durationUs - c.sourceInUs, sequence.fps) - c.durationFrames
    limit = Math.min(limit, extending ? Math.max(0, spare) : c.durationFrames - 1)
  }

  const canOpen = ripple && !allClips(sequence).some((c) => c.startFrame < at && clipEnd(c) > at)
  let base = sequence
  if (extending && canOpen) {
    base = mapClips(sequence, (c) => [c.startFrame >= at ? { ...c, startFrame: c.startFrame + limit } : c])
  } else if (extending) {
    for (const track of sequence.tracks) {
      for (const c of track.clips.filter((c) => chosen.has(c.id))) {
        const others = track.clips.filter((o) => !chosen.has(o.id))
        const room = edge === 'start'
          ? c.startFrame - Math.max(0, ...others.filter((o) => clipEnd(o) <= c.startFrame).map(clipEnd))
          : Math.min(Infinity, ...others.filter((o) => o.startFrame >= clipEnd(c)).map((o) => o.startFrame)) - clipEnd(c)
        limit = Math.min(limit, room)
      }
    }
  }
  const amount = Math.sign(delta) * limit
  const trimmed = mapClips(base, (c) => {
    if (!chosen.has(c.id)) return [c]
    if (edge === 'end') return [{ ...c, durationFrames: c.durationFrames + amount }]
    const shift = Math.sign(amount) * framesToUs(Math.abs(amount), sequence.fps)
    return [{
      ...c, startFrame: c.startFrame + amount, durationFrames: c.durationFrames - amount,
      sourceInUs: Math.max(0, c.sourceInUs + shift),
    }]
  })
  if (!ripple || extending) return trimmed
  return edge === 'start' ? closeRange(trimmed, at, at + limit) : closeRange(trimmed, at - limit, at)
}

/** Moves clips by `delta` frames, or to the nearest place where they fit without overlapping anything. */
export function moveClips(sequence: Sequence, ids: Iterable<string>, delta: number): Sequence {
  const chosen = withLinked(sequence, ids)
  const pairs = sequence.tracks.flatMap((t) => {
    const still = t.clips.filter((c) => !chosen.has(c.id))
    return t.clips.filter((c) => chosen.has(c.id)).map((clip) => ({ clip, still }))
  })
  if (!pairs.length || !delta) return sequence
  const floor = -Math.min(...pairs.map(({ clip }) => clip.startFrame))
  const fits = (d: number) => d >= floor && pairs.every(({ clip, still }) =>
    still.every((s) => clip.startFrame + d >= clipEnd(s) || clipEnd(clip) + d <= s.startFrame))
  const places = [delta, floor, 0, ...pairs.flatMap(({ clip, still }) =>
    still.flatMap((s) => [clipEnd(s) - clip.startFrame, s.startFrame - clipEnd(clip)]))]
  const best = places.filter(fits).sort((a, b) => Math.abs(a - delta) - Math.abs(b - delta))[0] ?? 0
  return best ? mapClips(sequence, (c) => [chosen.has(c.id) ? { ...c, startFrame: c.startFrame + best } : c]) : sequence
}

/** Linked clips move, trim, split and delete together. */
export function setLinked(sequence: Sequence, ids: Iterable<string>, linked: boolean): Sequence {
  const chosen = withLinked(sequence, ids)
  const linkId = linked ? crypto.randomUUID() : null
  return mapClips(sequence, (c) => [chosen.has(c.id) ? { ...c, linkId } : c])
}

export function toggleTrack(sequence: Sequence, trackId: string): Sequence {
  return { ...sequence, tracks: sequence.tracks.map((t) => (t.id === trackId ? { ...t, disabled: !t.disabled } : t)) }
}

/** An unbroken stretch of one recording. Clips showing the same moment share a run, so it is decoded once. */
export interface SourceRun {
  id: string
  assetId: string
  startFrame: number
  /** Exclusive. */
  endFrame: number
  sourceInUs: number
}
export interface SourcePlan { runs: SourceRun[]; runOfClip: Map<string, SourceRun> }

export function planSources(sequence: Sequence): SourcePlan {
  const clips = sequence.tracks.filter((t) => t.kind === 'video' && !t.disabled).flatMap((t) => t.clips)
    .sort((a, b) => a.startFrame - b.startFrame)
  const runs: SourceRun[] = []
  const runOfClip = new Map<string, SourceRun>()
  for (const clip of clips) {
    const run = runs.find((r) => r.assetId === clip.assetId && clip.startFrame <= r.endFrame
      // Splitting rounds to a microsecond, so allow a little difference.
      && Math.abs(r.sourceInUs + framesToUs(clip.startFrame - r.startFrame, sequence.fps) - clip.sourceInUs) < 100)
    if (run) run.endFrame = Math.max(run.endFrame, clipEnd(clip))
    else runs.push({ id: '', assetId: clip.assetId, startFrame: clip.startFrame, endFrame: clipEnd(clip), sourceInUs: clip.sourceInUs })
    runOfClip.set(clip.id, run ?? runs.at(-1)!)
  }
  for (const r of runs) r.id = [r.assetId, r.startFrame, r.endFrame, r.sourceInUs].join('|')
  return { runs, runOfClip }
}

/** Seconds into the recording for a timeline frame. Aims mid-frame so rounding can't pick a neighbour. */
export const runSeconds = (run: SourceRun, frame: number, sequence: Sequence) =>
  (run.sourceInUs + framesToUs(frame - run.startFrame + 0.5, sequence.fps)) / 1e6

export const audioClips = (sequence: Sequence) =>
  sequence.tracks.filter((t) => t.kind === 'audio' && !t.disabled).flatMap((t) => t.clips)
    .sort((a, b) => a.startFrame - b.startFrame)

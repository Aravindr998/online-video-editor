import type { Asset, Clip, Content, Sequence, SpeedPoint, Track, TrackKind, TextStyle, TextAnimation, EffectTarget } from './model.ts'
import { shiftKeys } from './anim.ts'
import { captionCues, type CaptionPlan, type Transcripts } from './captions.ts'
import { FULL } from './edit.ts'
import { getEffect, type Combo } from './effects.ts'
import { clipWindow, expandCompounds, isCompound } from './compound.ts'
import { framesAt, rateKey, sourceAt, sourceRange, tidyCurve } from './speed.ts'
import { framesToUs, usToFrames } from './time.ts'

/*
 * Timeline edits. Each returns a new sequence and never changes the one it was given.
 * Clips on one track never overlap. Linked clips (picture, facecam, sound) are edited together.
 * "Ripple" closes or opens space on every track at once, so tracks can't slip out of sync.
 * Clips with `content` (text, effects, layout changes, added sounds) are followers: they never
 * block a ripple, and are cut or dropped along with the footage under them.
 */

type Assets = Record<string, Asset>
export type Edge = 'start' | 'end'

export const clipEnd = (clip: Clip) => clip.startFrame + clip.durationFrames
export const allClips = (sequence: Sequence) => sequence.tracks.flatMap((t) => t.clips)
export const sequenceAssetId = (sequence: Sequence) => allClips(expandCompounds(sequence)).find((c) => c.assetId)?.assetId ?? null

export const sequenceAssetIds = (sequence: Sequence) => [...new Set(allClips(expandCompounds(sequence)).map((c) => c.assetId).filter(Boolean))]
/** Takes up space: footage sets the length of a Short, and everything else follows it. */
export const isFootage = (clip: Clip): boolean => !clip.content || (isCompound(clip) && clip.content.tracks.some((t) => t.clips.some(isFootage)))
export const clipSpeed = (clip: Clip) => clip.speed ?? 1
/** Source time covered by a number of timeline frames. Below 0 when played backwards. */
const sourceSpan = (clip: Clip, frames: number, sequence: Sequence) => Math.round(sourceAt(clip, frames, sequence.fps) - clip.sourceInUs)

/** Adds every clip linked to the given ones. */
export function withLinked(sequence: Sequence, ids: Iterable<string>): Set<string> {
  const chosen = new Set(ids)
  const clips = allClips(sequence)
  const links = new Set(clips.filter((c) => chosen.has(c.id) && c.linkId).map((c) => c.linkId))
  return new Set(clips.filter((c) => chosen.has(c.id) || (c.linkId && links.has(c.linkId))).map((c) => c.id))
}

/** Adds every clip in the same group or linked to one that is. */
export function withGrouped(sequence: Sequence, ids: Iterable<string>): Set<string> {
  let chosen = withLinked(sequence, ids)
  const clips = allClips(sequence)
  for (let size = -1; size !== chosen.size;) {
    size = chosen.size
    const groups = new Set(clips.filter((c) => chosen.has(c.id) && c.groupId).map((c) => c.groupId))
    if (!groups.size) break
    chosen = withLinked(sequence, [...chosen, ...clips.filter((c) => groups.has(c.groupId)).map((c) => c.id)])
  }
  return chosen
}

/** Grouped clips keep their own cuts and links. A clip is in one group at most. */
export function setGrouped(sequence: Sequence, ids: Iterable<string>, grouped: boolean): Sequence {
  const chosen = withGrouped(sequence, ids)
  const groupId = crypto.randomUUID()
  return mapClips(sequence, (c) => {
    if (!chosen.has(c.id)) return [c]
    const { groupId: _, ...rest } = c
    return [grouped ? { ...rest, groupId } : rest]
  })
}

/** Applies a change to every clip; return [] to remove it or several to split it. */
export function mapClips(sequence: Sequence, change: (clip: Clip) => Clip[]): Sequence {
  const tracks = sequence.tracks.map((t) => ({
    ...t, clips: t.clips.flatMap(change).sort((a, b) => a.startFrame - b.startFrame),
  }))
  // The footage sets the length, so an effect or sound can't leave a black tail.
  const footage = tracks.flatMap((t) => t.clips.filter(isFootage).map(clipEnd))
  const durationFrames = Math.max(1, ...(footage.length ? footage : tracks.flatMap((t) => t.clips.map(clipEnd))))
  return { ...sequence, tracks, durationFrames }
}

const moveMarkers = (sequence: Sequence, move: (frame: number) => number | null): Sequence => (!sequence.markers ? sequence : {
  ...sequence, markers: sequence.markers.flatMap((m) => { const frame = move(m.frame); return frame === null ? [] : [{ ...m, frame }] }),
})

/** Makes room on every track. Followers that span the point keep their place. */
function openRange(sequence: Sequence, at: number, length: number): Sequence {
  if (length <= 0) return sequence
  return moveMarkers(mapClips(sequence, (c) => [c.startFrame >= at ? { ...c, startFrame: c.startFrame + length } : c]), (f) => (f >= at ? f + length : f))
}

/** Removes an empty range from all tracks. Does nothing if any footage still uses it. */
function closeRange(sequence: Sequence, from: number, to: number): Sequence {
  if (to <= from || allClips(sequence).some((c) => isFootage(c) && c.startFrame < to && clipEnd(c) > from)) return sequence
  const removed = to - from
  const closed = mapClips(sequence, (c) => {
    if (c.startFrame >= to) return [{ ...c, startFrame: c.startFrame - removed }]
    if (clipEnd(c) <= from) return [c]
    const inside = Math.min(clipEnd(c), to) - Math.max(c.startFrame, from)
    if (inside >= c.durationFrames) return []
    if (c.startFrame >= from) {
      const skipped = to - c.startFrame
      return [{ ...shiftKeys(c, skipped), startFrame: from, durationFrames: c.durationFrames - inside, sourceInUs: c.sourceInUs + sourceSpan(c, skipped, sequence) }]
    }
    return [{ ...c, durationFrames: c.durationFrames - inside }]
  })
  return moveMarkers(closed, (f) => (f >= to ? f - removed : f >= from ? null : f))
}

/** Splits the clips under a frame. Uses the selection if it is there, otherwise every track. */
export function splitClips(sequence: Sequence, frame: number, selected: Iterable<string> = []): Sequence {
  const locked = new Set(sequence.tracks.filter((t) => t.locked).flatMap((t) => t.clips))
  const under = (c: Clip) => c.startFrame < frame && clipEnd(c) > frame && !locked.has(c)
  const chosen = withLinked(sequence, selected)
  const useSelection = allClips(sequence).some((c) => chosen.has(c.id) && under(c))
  // Without a selection, cutting the footage leaves text and effects whole.
  const cuts = (c: Clip) => under(c) && (useSelection ? chosen.has(c.id) : isFootage(c))
  if (!allClips(sequence).some(cuts)) return sequence
  const rightLinks = new Map<string, string>()
  return mapClips(sequence, (c) => {
    if (!cuts(c)) return [c]
    const left = frame - c.startFrame
    if (c.linkId && !rightLinks.has(c.linkId)) rightLinks.set(c.linkId, crypto.randomUUID())
    return [
      { ...c, durationFrames: left, ...(c.fadeOutFrames && { fadeOutFrames: 0 }) },
      {
        ...shiftKeys(c, left), ...(c.fadeInFrames && { fadeInFrames: 0 }), id: crypto.randomUUID(), linkId: c.linkId && rightLinks.get(c.linkId)!,
        startFrame: frame, durationFrames: c.durationFrames - left,
        sourceInUs: c.sourceInUs + sourceSpan(c, left, sequence),
      },
    ]
  })
}

export function deleteClips(sequence: Sequence, ids: Iterable<string>, ripple: boolean): Sequence {
  const chosen = withGrouped(sequence, ids)
  const removed = allClips(sequence).filter((c) => chosen.has(c.id))
  const result = mapClips(sequence, (c) => (chosen.has(c.id) ? [] : [c]))
  return ripple ? closeGaps(result, removed.filter(isFootage)) : result
}

/** The stretch around a frame that has no cut in it, on any unlocked track. Null at a cut, or where there is no footage. */
export function uncutRange(sequence: Sequence, frame: number): { from: number; to: number } | null {
  const footage = sequence.tracks.filter((t) => !t.locked).flatMap((t) => t.clips.filter(isFootage))
  if (footage.some((c) => c.startFrame === frame || clipEnd(c) === frame)) return null
  const under = footage.filter((c) => c.startFrame < frame && clipEnd(c) > frame)
  if (!under.length) return null
  const cuts = footage.flatMap((c) => [c.startFrame, clipEnd(c)])
  return { from: Math.max(...cuts.filter((c) => c < frame)), to: Math.min(...cuts.filter((c) => c > frame)) }
}

/** Cuts a stretch of the timeline out of the footage on every unlocked track and closes the space. */
export function removeRange(sequence: Sequence, from: number, to: number): Sequence {
  if (to <= from) return sequence
  const locked = new Set(sequence.tracks.filter((t) => t.locked).flatMap((t) => t.clips))
  const touched = (c: Clip) => isFootage(c) && !locked.has(c) && c.startFrame < to && clipEnd(c) > from
  // Where a clip is left on both sides, everything linked to it after the cut needs a link of its own.
  const links = new Map(allClips(sequence).filter((c) => touched(c) && c.linkId && c.startFrame < from && clipEnd(c) > to)
    .map((c) => [c.linkId, crypto.randomUUID()]))
  const cut = mapClips(sequence, (c) => {
    if (!touched(c)) return [c]
    const left = from - c.startFrame
    const skipped = to - c.startFrame
    return [
      ...(left > 0 ? [{ ...c, durationFrames: left, ...(c.fadeOutFrames && { fadeOutFrames: 0 }) }] : []),
      ...(skipped < c.durationFrames ? [{
        ...shiftKeys(c, skipped), ...(c.fadeInFrames && { fadeInFrames: 0 }),
        id: left > 0 ? crypto.randomUUID() : c.id, linkId: links.get(c.linkId) ?? c.linkId,
        startFrame: to, durationFrames: c.durationFrames - skipped, sourceInUs: c.sourceInUs + sourceSpan(c, skipped, sequence),
      }] : []),
    ]
  })
  return closeRange(cut, from, to)
}

/** Closes space that no track uses. With `within`, only where those clips used to be. */
export function closeGaps(sequence: Sequence, within?: Clip[]): Sequence {
  const gaps: [number, number][] = []
  let end = 0
  for (const clip of allClips(sequence).filter(isFootage).sort((a, b) => a.startFrame - b.startFrame)) {
    if (clip.startFrame > end) gaps.push([end, clip.startFrame])
    end = Math.max(end, clipEnd(clip))
  }
  const ranges = within
    ? gaps.flatMap(([from, to]) => merge(within.map((c) => [Math.max(from, c.startFrame), Math.min(to, clipEnd(c))])))
    : gaps
  return ranges.sort((a, b) => b[0] - a[0]).reduce((result, [from, to]) => closeRange(result, from, to), sequence)
}

export function merge(ranges: [number, number][]) {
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
    const length = c.content?.type === 'sound' || c.content?.type === 'compound' ? c.content.durationUs : c.content ? Infinity : assets[c.assetId]!.durationUs
    const speed = clipSpeed(c)
    // Played backwards, a clip starts at the late end of what it shows.
    const [first, last] = speed < 0 ? [length, 0] : [0, length]
    const spare = length === Infinity || speed === 0 ? (edge === 'start' ? c.startFrame : Infinity) : edge === 'start'
      ? Math.floor(-framesAt(c, first, sequence.fps) + 0.01)
      : Math.round(framesAt(c, last, sequence.fps)) - c.durationFrames
    limit = Math.min(limit, extending ? Math.max(0, spare) : c.durationFrames - 1)
  }

  // Followers never push the footage around.
  const rippling = ripple && isFootage(target)
  const canOpen = rippling && !allClips(sequence).some((c) => isFootage(c) && c.startFrame < at && clipEnd(c) > at)
  let base = sequence
  if (extending && canOpen) {
    base = openRange(sequence, at, limit)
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
    const hasSource = !c.content || c.content.type === 'sound' || c.content.type === 'compound'
    return [{
      ...shiftKeys(c, amount), startFrame: c.startFrame + amount, durationFrames: c.durationFrames - amount,
      sourceInUs: hasSource ? Math.max(0, c.sourceInUs + sourceSpan(c, amount, sequence)) : 0,
    }]
  })
  if (!rippling || extending) return trimmed
  return edge === 'start' ? closeRange(trimmed, at, at + limit) : closeRange(trimmed, at - limit, at)
}

/** Moves clips by `delta` frames, or to the nearest place where they fit without overlapping anything. */
export function moveClips(sequence: Sequence, ids: Iterable<string>, delta: number): Sequence {
  const chosen = withGrouped(sequence, ids)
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

/**
 * Moves a clip (and its linked clips) between its neighbours: the one before gets longer as the one after gets shorter,
 * so nothing else moves. Where nothing touches the clip, it moves into the free space.
 */
export function slideClips(sequence: Sequence, assets: Assets, id: string, delta: number): Sequence {
  const chosen = withLinked(sequence, [id])
  if (!delta) return sequence
  const locked = new Set(sequence.tracks.filter((t) => t.locked).flatMap((t) => t.clips.map((c) => c.id)))
  const before = new Set<string>()
  const after = new Set<string>()
  let [least, most] = [-Infinity, Infinity]
  /** Frames an edge can be pulled out before the recording ends. */
  const spare = (c: Clip, edge: Edge) => {
    const length = c.content?.type === 'sound' || c.content?.type === 'compound' ? c.content.durationUs : c.content ? Infinity : assets[c.assetId]!.durationUs
    const speed = clipSpeed(c)
    if (length === Infinity || speed === 0) return Infinity
    const [first, last] = speed < 0 ? [length, 0] : [0, length]
    return Math.max(0, edge === 'start' ? Math.floor(-framesAt(c, first, sequence.fps) + 0.01) : Math.round(framesAt(c, last, sequence.fps)) - c.durationFrames)
  }
  for (const track of sequence.tracks) {
    track.clips.forEach((c, i) => {
      if (!chosen.has(c.id)) return
      const [previous, next] = [track.clips[i - 1], track.clips[i + 1]]
      if (locked.has(c.id)) { least = most = 0; return }
      if (previous && !chosen.has(previous.id) && clipEnd(previous) === c.startFrame) {
        before.add(previous.id)
        least = Math.max(least, 1 - previous.durationFrames)
        most = Math.min(most, spare(previous, 'end'))
      } else if (!previous || !chosen.has(previous.id)) least = Math.max(least, (previous ? clipEnd(previous) : 0) - c.startFrame)
      if (next && !chosen.has(next.id) && next.startFrame === clipEnd(c)) {
        after.add(next.id)
        most = Math.min(most, next.durationFrames - 1)
        least = Math.max(least, -spare(next, 'start'))
      } else if (next && !chosen.has(next.id)) most = Math.min(most, next.startFrame - clipEnd(c))
    })
  }
  const by = Math.max(least, Math.min(most, delta))
  if (!by || !Number.isFinite(by)) return sequence
  return mapClips(sequence, (c) => {
    if (chosen.has(c.id)) return [{ ...c, startFrame: c.startFrame + by }]
    const longer = before.has(c.id) ? { ...c, durationFrames: c.durationFrames + by } : c
    if (!after.has(c.id)) return [longer]
    return [{ ...shiftKeys(longer, by), startFrame: c.startFrame + by, durationFrames: longer.durationFrames - by, sourceInUs: Math.max(0, c.sourceInUs + sourceSpan(c, by, sequence)) }]
  })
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
  speed: number
  curve?: SpeedPoint[]
}
export interface SourcePlan { runs: SourceRun[]; runOfClip: Map<string, SourceRun>; captions?: CaptionPlan }

/** Pass the transcripts to have captions drawn. */
export function planSources(whole: Sequence, transcripts?: Transcripts): SourcePlan {
  const sequence = expandCompounds(whole)
  const clips = sequence.tracks.filter((t) => t.kind === 'video' && !t.disabled).flatMap((t) => t.clips.filter(isFootage))
    .sort((a, b) => a.startFrame - b.startFrame)
  const runs: SourceRun[] = []
  const runOfClip = new Map<string, SourceRun>()
  for (const clip of clips) {
    const speed = clipSpeed(clip)
    const run = runs.find((r) => r.assetId === clip.assetId && clip.startFrame <= r.endFrame && rateKey(r) === rateKey(clip)
      // Splitting rounds to a microsecond, so allow a little difference.
      && Math.abs(sourceAt(r, clip.startFrame - r.startFrame, sequence.fps) - clip.sourceInUs) < 100)
    if (run) run.endFrame = Math.max(run.endFrame, clipEnd(clip))
    else runs.push({ id: '', assetId: clip.assetId, startFrame: clip.startFrame, endFrame: clipEnd(clip), sourceInUs: clip.sourceInUs, speed, ...(clip.curve?.length && { curve: clip.curve }) })
    runOfClip.set(clip.id, run ?? runs.at(-1)!)
  }
  for (const r of runs) r.id = [r.assetId, r.startFrame, r.endFrame, r.sourceInUs, rateKey(r)].join('|')
  const captions = sequence.captions && transcripts
    && { settings: sequence.captions, cues: captionCues(sequence, transcripts, sequence.captions.maxWords) }
  return { runs, runOfClip, ...(captions && { captions }) }
}

/** Seconds into the recording for a timeline frame. Aims mid-frame so rounding can't pick a neighbour. */
export const runSeconds = (run: SourceRun, frame: number, sequence: Sequence) =>
  // Backwards, the first frame shown is the one that ends where the run starts.
  (sourceAt(run, frame - run.startFrame, sequence.fps) + framesToUs(0.5, sequence.fps) * (run.speed < 0 ? -1 : 1)) / 1e6

/** Audio tracks that are heard: with any track on solo, only those. */
export function heardTracks(whole: Sequence): Track[] {
  const sequence = expandCompounds(whole)
  const audio = sequence.tracks.filter((t) => t.kind === 'audio' && !t.disabled)
  return audio.some((t) => t.solo) ? audio.filter((t) => t.solo) : audio
}
export const audioClips = (sequence: Sequence) =>
  heardTracks(sequence).flatMap((t) => t.clips).filter((c) => (c.content ? c.content.type === 'sound' : clipSpeed(c) !== 0))
    .sort((a, b) => a.startFrame - b.startFrame)

// --- Adding things

const TRACK_NAMES: Record<TrackKind, string> = { video: 'Video', audio: 'Sounds', overlay: 'Text and images', effect: 'Effects', layout: 'Layout' }
const newClip = (content: Content, startFrame: number, durationFrames: number): Clip => ({
  id: crypto.randomUUID(), assetId: '', startFrame, durationFrames: Math.max(1, durationFrames), sourceInUs: 0,
  role: 'none', linkId: null, crop: FULL, region: FULL, content,
})
const kindOf = (clip: Clip): TrackKind => {
  switch (clip.content?.type) {
    case 'text': case 'image': return 'overlay'
    case 'effect': return 'effect'
    case 'layout': return 'layout'
    case 'sound': return 'audio'
    case 'compound': return isFootage(clip) ? 'video' : clip.content.tracks[0]!.kind
    default: return 'video'
  }
}
export const hasRoom = (track: Track, clip: Clip) => track.clips.every((c) => c.id === clip.id || c.startFrame >= clipEnd(clip) || clipEnd(c) <= clip.startFrame)

/** Puts a clip on the first track of its kind with room, adding a track if none has any. */
export function placeClip(sequence: Sequence, clip: Clip, kind = kindOf(clip)): Sequence {
  const fits = (t: Track) => t.kind === kind && !t.locked && hasRoom(t, clip) && !(t.clips.length ? t.clips.some((c) => isFootage(c) !== isFootage(clip)) : false)
    && !(kind === 'video' && t.clips.some((c) => c.role !== 'broll'))
  const found = sequence.tracks.find(fits)
  const tracks = found ? sequence.tracks : [...sequence.tracks, { id: crypto.randomUUID(), kind, name: TRACK_NAMES[kind], clips: [] }]
  const id = (found ?? tracks.at(-1)!).id
  return mapClips({ ...sequence, tracks: tracks.map((t) => (t.id === id ? { ...t, clips: [...t.clips, clip] } : t)) }, (c) => [c])
}

const seconds = (sequence: Sequence, n: number) => Math.max(1, Math.round((n * sequence.fps.num) / sequence.fps.den))

export function addText(sequence: Sequence, frame: number, text: string, style: TextStyle, animation: TextAnimation): Sequence {
  const clip = newClip({ type: 'text', text, style, animation }, frame, Math.min(seconds(sequence, 2.5), Math.max(seconds(sequence, 0.5), sequence.durationFrames - frame)))
  return placeClip(sequence, { ...clip, region: { x: 0.08, y: 0.4, w: 0.84, h: 0.12 } })
}

/** Fits an image in the middle half of the canvas. */
export function addImage(sequence: Sequence, frame: number, itemId: string, width: number, height: number): Sequence {
  const aspect = (width / height) * (sequence.height / sequence.width)
  const w = Math.min(0.5, 0.35 * aspect)
  const h = w / aspect
  const clip = newClip({ type: 'image', itemId }, frame, Math.min(seconds(sequence, 3), Math.max(seconds(sequence, 0.5), sequence.durationFrames - frame)))
  return placeClip(sequence, { ...clip, region: { x: 0.5 - w / 2, y: 0.4 - h / 2, w, h } })
}

export const addSound = (sequence: Sequence, frame: number, soundId: string, durationUs: number): Sequence =>
  placeClip(sequence, newClip({ type: 'sound', soundId, durationUs }, frame, usToFrames(durationUs, sequence.fps)))

export function addEffect(sequence: Sequence, frame: number, effect: string, target?: EffectTarget, length?: number): Sequence {
  const type = getEffect(effect)
  if (!type) return sequence
  // A transition goes over the nearest cut, with its middle on it.
  const duration = length ?? seconds(sequence, type.seconds)
  let start = frame
  if (type.kind === 'Transition' && effect !== 'fade-in' && effect !== 'fade-out') {
    const cuts = allClips(sequence).filter((c) => isFootage(c) && c.startFrame > 0).map((c) => c.startFrame)
    const cut = cuts.sort((a, b) => Math.abs(a - frame) - Math.abs(b - frame))[0]
    if (cut !== undefined && Math.abs(cut - frame) < seconds(sequence, 1.5)) start = Math.max(0, cut - Math.floor(duration / 2))
  }
  if (effect === 'fade-in') start = 0
  if (effect === 'fade-out') start = Math.max(0, sequence.durationFrames - duration)
  return placeClip(sequence, newClip({ type: 'effect', effect, target: target ?? type.target, intensity: 1 }, start, duration))
}

/** Replaces any layout change it lands on, as only one layout can show at a time. */
export function addLayoutChange(sequence: Sequence, frame: number, layout: string, length: number, transition: Extract<Content, { type: 'layout' }>['transition'] = 'smooth'): Sequence {
  const end = frame + Math.max(1, length)
  const cleared = mapClips(sequence, (c) => {
    if (c.content?.type !== 'layout' || c.startFrame >= end || clipEnd(c) <= frame) return [c]
    return [
      ...(c.startFrame < frame ? [{ ...c, durationFrames: frame - c.startFrame }] : []),
      ...(clipEnd(c) > end ? [{ ...c, id: crypto.randomUUID(), startFrame: end, durationFrames: clipEnd(c) - end }] : []),
    ]
  })
  return placeClip(cleared, newClip({ type: 'layout', layout, transition, transitionFrames: seconds(sequence, 0.25) }, frame, end - frame))
}

/** `target` puts all of its effects on one layer. Layout changes stay as they are. */
export function addCombo(sequence: Sequence, frame: number, combo: Combo, target?: EffectTarget): Sequence {
  return combo.items.reduce((q, { at, seconds: length, content }) => {
    const start = frame + Math.round((at * q.fps.num) / q.fps.den)
    if (start >= q.durationFrames) return q
    if (content.type === 'layout') return addLayoutChange(q, start, content.layout, seconds(q, length), content.transition)
    return placeClip(q, newClip({ ...content, target: target ?? content.target }, start, seconds(q, length)))
  }, sequence)
}

/** Lays a piece of a recording over the Short at a frame. */
export function addFootage(sequence: Sequence, frame: number, asset: Asset, inUs: number, outUs: number): Sequence {
  const durationFrames = Math.max(1, usToFrames(outUs - inUs, sequence.fps))
  const linkId = crypto.randomUUID()
  const h = Math.min(1, (asset.height / asset.width) * (sequence.width / sequence.height))
  const clip: Clip = {
    id: crypto.randomUUID(), assetId: asset.id, startFrame: frame, durationFrames, sourceInUs: inUs, role: 'broll', linkId,
    crop: FULL, region: { x: 0, y: (1 - h) / 2, w: 1, h },
  }
  const withVideo = placeClip(sequence, clip, 'video')
  if (!asset.audioCodec) return withVideo
  const sound = { ...clip, id: crypto.randomUUID(), role: 'none' as const }
  // Sound of added footage shares a track where it fits, but never the track of the main recording.
  const added = new Set(allClips(sequence).filter((c) => c.role === 'broll' && c.linkId).map((c) => c.linkId))
  const found = withVideo.tracks.find((t) => t.kind === 'audio' && !t.locked && t.clips.length > 0 && t.clips.every((c) => added.has(c.linkId)) && hasRoom(t, sound))
  return mapClips({
    ...withVideo, tracks: found
      ? withVideo.tracks.map((t) => (t === found ? { ...t, clips: [...t.clips, sound] } : t))
      : [...withVideo.tracks, { id: crypto.randomUUID(), kind: 'audio', name: 'Added footage', clips: [sound] }],
  }, (c) => [c])
}

// --- Changing clips

export const updateClips = (sequence: Sequence, ids: Iterable<string>, change: (clip: Clip) => Clip): Sequence => {
  const chosen = new Set(ids)
  return mapClips(sequence, (c) => [chosen.has(c.id) ? change(c) : c])
}

/** The loudest a clip can be made. */
const MAX_VOLUME = 8
/**
 * Makes sound clips louder or quieter together, by what takes one of them from volume `from` to `to`.
 * Volume keyframes all change by the same amount, so their curve keeps its shape. Locked tracks stay as they are.
 */
export function changeVolume(sequence: Sequence, ids: Iterable<string>, from: number, to: number): Sequence {
  if (from === to) return sequence
  const chosen = new Set(ids)
  // Silence can't be multiplied into sound, so what was silent goes straight to the new volume.
  const change = (v: number) => Math.min(MAX_VOLUME, from > 0 ? (v * to) / from : v || to)
  return {
    ...sequence,
    tracks: sequence.tracks.map((t) => (t.kind !== 'audio' || t.locked ? t : {
      ...t,
      clips: t.clips.map((c) => {
        if (!chosen.has(c.id)) return c
        const keys = c.keys?.volume
        return keys ? { ...c, keys: { ...c.keys, volume: keys.map((k) => ({ ...k, value: change(k.value) })) } } : { ...c, volume: change(c.volume ?? 1) }
      }),
    })),
  }
}

/** Plays clips (and their linked clips) in another way. They keep showing the same part of the recording, and later clips move to fit. */
function retime(sequence: Sequence, ids: Iterable<string>, change: (clip: Clip) => { speed: number; curve?: SpeedPoint[] }): Sequence {
  const chosen = withLinked(sequence, ids)
  const group = allClips(sequence).filter((c) => chosen.has(c.id) && !c.content && clipSpeed(c) !== 0)
  if (!group.length) return sequence
  const next = new Map(group.map((c) => {
    const { speed: _, curve: __, ...rest } = c
    const { speed, curve } = change(c)
    const timed: Clip = { ...rest, ...(speed !== 1 && { speed }), ...(curve?.length && { curve }) }
    const frames = framesAt(timed, sourceAt(c, c.durationFrames, sequence.fps), sequence.fps)
    return [c.id, { ...timed, durationFrames: Math.max(1, Math.round(frames)) }]
  }))
  const oldEnd = Math.max(...group.map(clipEnd))
  const newEnd = Math.max(...[...next.values()].map(clipEnd))
  const apply = (q: Sequence) => mapClips(q, (c) => [next.get(c.id) ?? c])
  return newEnd > oldEnd ? apply(openRange(sequence, oldEnd, newEnd - oldEnd)) : closeRange(apply(sequence), newEnd, oldEnd)
}

/** Changes how fast clips play, keeping their direction and speed curve. */
export const setSpeed = (sequence: Sequence, ids: Iterable<string>, speed: number): Sequence =>
  (speed <= 0 ? sequence : retime(sequence, ids, (c) => ({ speed: clipSpeed(c) < 0 ? -speed : speed, curve: c.curve })))

/** Gives clips a speed that changes along the recording. Null goes back to an even speed. */
export const setSpeedCurve = (sequence: Sequence, ids: Iterable<string>, points: SpeedPoint[] | null): Sequence =>
  retime(sequence, ids, (c) => ({ speed: clipSpeed(c), curve: points ? tidyCurve(points) : undefined }))

/** Plays the same part of the recording in the other direction. */
export function reverseClips(sequence: Sequence, ids: Iterable<string>): Sequence {
  const chosen = withLinked(sequence, ids)
  return mapClips(sequence, (c) => {
    if (!chosen.has(c.id) || c.content || clipSpeed(c) === 0) return [c]
    const { speed: _, ...rest } = c
    const speed = -clipSpeed(c)
    return [{ ...rest, sourceInUs: Math.max(0, Math.round(sourceAt(c, c.durationFrames, sequence.fps))), ...(speed !== 1 && { speed }) }]
  })
}

/** Holds the picture at a frame for a while. The sound carries on, so nothing slips out of sync. */
export function freezeFrame(sequence: Sequence, frame: number, length: number): Sequence {
  const under = (c: Clip) => !c.content && c.startFrame <= frame && clipEnd(c) > frame
  const held = sequence.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips).filter((c) => under(c) && clipSpeed(c) !== 0)
  if (!held.length) return sequence
  const until = Math.min(frame + length, ...held.map(clipEnd))
  const cut = splitClips(splitClips(sequence, frame), until)
  const video = new Set(cut.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips))
  return mapClips(cut, (c) => {
    if (!video.has(c) || c.content || c.startFrame !== frame || clipEnd(c) !== until) return [c]
    const { curve: _, ...rest } = c
    // A clip played backwards shows the frame before its position.
    return [{ ...rest, speed: 0, ...(clipSpeed(c) < 0 && { sourceInUs: Math.max(0, c.sourceInUs - framesToUs(1, sequence.fps)) }) }]
  })
}

/** Changes which part of the recording a clip shows, without moving the clip. */
export function slipClips(sequence: Sequence, assets: Assets, ids: Iterable<string>, frames: number): Sequence {
  const chosen = withLinked(sequence, ids)
  const group = allClips(sequence).filter((c) => chosen.has(c.id) && !c.content)
  if (!group.length) return sequence
  const fps = sequence.fps
  let us = Math.sign(frames) * framesToUs(Math.abs(frames), fps) * (clipSpeed(group[0]!) < 0 ? -1 : 1)
  // With a speed curve the length of what is shown depends on where it is, so the second look can still find a little.
  for (let i = 0; i < 4; i++) {
    for (const c of group) {
      const [from, to] = sourceRange({ ...c, sourceInUs: c.sourceInUs + us }, fps)
      const over = to - assets[c.assetId]!.durationUs
      if (over > 0) us -= Math.ceil(over)
      if (from < 0) us += Math.ceil(-from)
    }
  }
  return us ? mapClips(sequence, (c) => [chosen.has(c.id) && !c.content ? { ...c, sourceInUs: Math.max(0, c.sourceInUs + us) } : c]) : sequence
}

/** Puts back the recording's own sound wherever the picture plays without it, linked to that picture. */
export function restoreAudio(sequence: Sequence, assets: Assets): Sequence {
  const { fps } = sequence
  let result = sequence
  for (const { id } of sequence.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips)) {
    const clip = allClips(result).find((c) => c.id === id)!
    if (clip.content || clip.role === 'facecam' || !assets[clip.assetId]?.audioCodec || clipSpeed(clip) === 0) continue
    const covered = result.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips).filter((a) => !a.content && a.assetId === clip.assetId
      && rateKey(a) === rateKey(clip) && a.startFrame < clipEnd(clip) && clipEnd(a) > clip.startFrame
      && Math.abs(sourceAt(a, clip.startFrame - a.startFrame, fps) - clip.sourceInUs) < 2000).map((a): [number, number] => [a.startFrame, clipEnd(a)])
    const missing: [number, number][] = []
    let from = clip.startFrame
    for (const [a, b] of [...merge(covered), [clipEnd(clip), clipEnd(clip)] as [number, number]]) {
      if (a > from) missing.push([from, Math.min(a, clipEnd(clip))])
      from = Math.max(from, b)
    }
    if (!missing.length) continue
    const linkId = clip.linkId ?? crypto.randomUUID()
    const twin = (c: Clip) => !c.linkId && c.assetId === clip.assetId && c.startFrame === clip.startFrame && c.durationFrames === clip.durationFrames && c.sourceInUs === clip.sourceInUs
    result = mapClips(result, (c) => [twin(c) ? { ...c, linkId } : c])
    for (const [start, end] of missing) {
      const { id: _, groupId: __, look: ___, framing: ____, color: _____, lutId: ______, key: _______, cover: ________, mask: _________, keys: __________, ...plain } = clip
      const sound = clipWindow({ ...plain, id: crypto.randomUUID(), role: 'none', crop: FULL, region: FULL, linkId }, start, end, sequence)!
      const home = result.tracks.find((t) => t.kind === 'audio' && !t.locked && t.clips.some((c) => c.assetId === clip.assetId) && hasRoom(t, sound))
        ?? result.tracks.find((t) => t.kind === 'audio' && !t.locked && !t.clips.length)
      result = mapClips({
        ...result, tracks: home ? result.tracks.map((t) => (t === home ? { ...t, clips: [...t.clips, sound] } : t))
          : [...result.tracks, { id: crypto.randomUUID(), kind: 'audio', name: 'Original audio', clips: [sound] }],
      }, (c) => [c])
    }
  }
  return result
}

/** Moves one clip to another track of the same kind, if it fits there. */
export function moveToTrack(sequence: Sequence, id: string, trackId: string): Sequence {
  const from = sequence.tracks.find((t) => t.clips.some((c) => c.id === id))
  const to = sequence.tracks.find((t) => t.id === trackId)
  const clip = from?.clips.find((c) => c.id === id)
  if (!from || !to || !clip || from === to || from.kind !== to.kind || to.locked || !hasRoom(to, clip)) return sequence
  return mapClips({
    ...sequence,
    tracks: sequence.tracks.map((t) => (t === from ? { ...t, clips: t.clips.filter((c) => c.id !== id) } : t === to ? { ...t, clips: [...t.clips, clip] } : t)),
  }, (c) => [c])
}

export interface Clipboard { items: { clip: Clip; kind: TrackKind; trackId: string }[]; from: number; length: number }

export function copyClips(sequence: Sequence, ids: Iterable<string>): Clipboard | null {
  const chosen = withGrouped(sequence, ids)
  const items = sequence.tracks.flatMap((t) => t.clips.filter((c) => chosen.has(c.id)).map((clip) => ({ clip, kind: t.kind, trackId: t.id })))
  if (!items.length) return null
  const from = Math.min(...items.map(({ clip }) => clip.startFrame))
  return { items, from, length: Math.max(...items.map(({ clip }) => clipEnd(clip))) - from }
}

/** Pasted footage opens space for itself. Text, effects and sounds go on top of what is there. */
export function pasteClips(sequence: Sequence, clipboard: Clipboard, frame: number): Sequence {
  const links = new Map<string, string>()
  const footage = clipboard.items.some(({ clip }) => isFootage(clip))
  const base = footage ? openRange(splitClips(sequence, frame), frame, clipboard.length) : sequence
  return clipboard.items.reduce((q, { clip, kind, trackId }) => {
    for (const id of [clip.linkId, clip.groupId]) if (id && !links.has(id)) links.set(id, crypto.randomUUID())
    const copy: Clip = {
      ...clip, id: crypto.randomUUID(), linkId: clip.linkId && links.get(clip.linkId)!, startFrame: frame + clip.startFrame - clipboard.from,
      ...(clip.groupId && { groupId: links.get(clip.groupId)! }),
    }
    const track = q.tracks.find((t) => t.id === trackId && hasRoom(t, copy)) ?? (isFootage(clip) ? q.tracks.find((t) => t.kind === kind && hasRoom(t, copy)
      && (t.clips.length === 0 || t.clips.some((c) => isFootage(c) && c.role === clip.role))) : undefined)
    if (!track) return placeClip(q, copy, kind)
    return mapClips({ ...q, tracks: q.tracks.map((t) => (t === track ? { ...t, clips: [...t.clips, copy] } : t)) }, (c) => [c])
  }, base)
}

// --- Tracks

export const updateTrack = (sequence: Sequence, trackId: string, change: Partial<Track>): Sequence =>
  ({ ...sequence, tracks: sequence.tracks.map((t) => (t.id === trackId ? { ...t, ...change } : t)) })

export function addTrack(sequence: Sequence, kind: TrackKind): Sequence {
  return { ...sequence, tracks: [...sequence.tracks, { id: crypto.randomUUID(), kind, name: TRACK_NAMES[kind], clips: [] }] }
}
export const removeTrack = (sequence: Sequence, trackId: string): Sequence =>
  mapClips({ ...sequence, tracks: sequence.tracks.filter((t) => t.id !== trackId) }, (c) => [c])

export function duplicateTrack(sequence: Sequence, trackId: string): Sequence {
  const tracks = sequence.tracks.flatMap((t) => (t.id !== trackId ? [t] : [t, {
    ...t, id: crypto.randomUUID(), name: `${t.name} copy`, clips: t.clips.map(({ groupId: _, ...c }) => ({ ...c, id: crypto.randomUUID() })),
  }]))
  return { ...sequence, tracks }
}

/** Swaps a track with the next one of its kind, up being towards the front. */
export function reorderTrack(sequence: Sequence, trackId: string, up: boolean): Sequence {
  const index = sequence.tracks.findIndex((t) => t.id === trackId)
  const track = sequence.tracks[index]
  if (!track) return sequence
  const step = up ? 1 : -1
  let other = index + step
  while (sequence.tracks[other] && sequence.tracks[other]!.kind !== track.kind) other += step
  if (!sequence.tracks[other]) return sequence
  const tracks = [...sequence.tracks]
  ;[tracks[index], tracks[other]] = [tracks[other]!, tracks[index]!]
  return { ...sequence, tracks }
}

export const addMarker = (sequence: Sequence, frame: number): Sequence => ({
  ...sequence, markers: sequence.markers?.some((m) => m.frame === frame)
    ? sequence.markers.filter((m) => m.frame !== frame)
    : [...(sequence.markers ?? []), { id: crypto.randomUUID(), frame, name: '' }].sort((a, b) => a.frame - b.frame),
})

/** A separate Short with the same edit. */
export function duplicateSequence(sequence: Sequence): Sequence {
  const links = new Map<string, string>()
  const link = (id: string | null) => {
    if (!id) return null
    if (!links.has(id)) links.set(id, crypto.randomUUID())
    return links.get(id)!
  }
  return {
    ...sequence, id: crypto.randomUUID(), name: `${sequence.name} copy`,
    tracks: sequence.tracks.map((t) => ({
      ...t, id: crypto.randomUUID(), clips: t.clips.map((c) => ({ ...c, id: crypto.randomUUID(), linkId: link(c.linkId), ...(c.groupId && { groupId: link(c.groupId)! }) })),
    })),
  }
}

/** Cuts stretches of a recording (such as silences) out of every track and closes the space. */
export function cutSourceRanges(sequence: Sequence, assetId: string, ranges: [number, number][]): Sequence {
  const spoken = sequence.tracks.find((t) => t.kind === 'audio' && t.clips.some((c) => c.assetId === assetId))
    ?? sequence.tracks.find((t) => t.kind === 'video' && t.clips.some((c) => c.assetId === assetId))
  const cuts: [number, number][] = []
  for (const clip of spoken?.clips ?? []) {
    const speed = clipSpeed(clip)
    if (clip.assetId !== assetId || !speed) continue
    const at = (us: number) => Math.min(clipEnd(clip), Math.max(clip.startFrame, clip.startFrame + Math.round(framesAt(clip, us, sequence.fps))))
    for (const range of ranges) {
      const [from, to] = range.map(at).sort((a, b) => a - b) as [number, number]
      if (to - from > 1) cuts.push([from, to])
    }
  }
  return cuts.sort((a, b) => b[0] - a[0]).reduce((q, [from, to]) => {
    const cut = splitClips(splitClips(q, from), to)
    const inside = allClips(cut).filter((c) => isFootage(c) && c.startFrame >= from && clipEnd(c) <= to)
    // Never cut the Short down to nothing.
    if (allClips(cut).filter(isFootage).length === inside.length) return q
    return deleteClips(cut, inside.map((c) => c.id), true)
  }, sequence)
}

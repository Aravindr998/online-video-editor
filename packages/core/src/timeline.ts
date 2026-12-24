import type { Asset, Clip, Content, Sequence, Track, TrackKind, TextStyle, TextAnimation, EffectTarget } from './model.ts'
import { shiftKeys } from './anim.ts'
import { captionCues, type CaptionPlan, type Transcripts } from './captions.ts'
import { FULL } from './edit.ts'
import { getEffect, type Combo } from './effects.ts'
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
export const sequenceAssetId = (sequence: Sequence) => allClips(sequence).find((c) => c.assetId)?.assetId ?? null

export const sequenceAssetIds = (sequence: Sequence) => [...new Set(allClips(sequence).map((c) => c.assetId).filter(Boolean))]
const isFootage = (clip: Clip) => !clip.content
export const clipSpeed = (clip: Clip) => clip.speed ?? 1
/** Source time covered by a number of timeline frames. */
const sourceSpan = (clip: Clip, frames: number, sequence: Sequence) => Math.round(framesToUs(frames, sequence.fps) * clipSpeed(clip))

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
  const rightLinks = new Map<string, string>()
  return mapClips(sequence, (c) => {
    // Without a selection, cutting the footage leaves text and effects whole.
    if (!under(c) || (useSelection ? !chosen.has(c.id) : !isFootage(c))) return [c]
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
  const chosen = withLinked(sequence, ids)
  const removed = allClips(sequence).filter((c) => chosen.has(c.id))
  const result = mapClips(sequence, (c) => (chosen.has(c.id) ? [] : [c]))
  return ripple ? closeGaps(result, removed.filter(isFootage)) : result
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
    const length = c.content?.type === 'sound' ? c.content.durationUs : c.content ? Infinity : assets[c.assetId]!.durationUs
    const speed = clipSpeed(c)
    const spare = length === Infinity || speed === 0 ? (edge === 'start' ? c.startFrame : Infinity) : edge === 'start'
      ? Math.floor((c.sourceInUs / speed) * sequence.fps.num / (sequence.fps.den * 1e6) + 0.01)
      : usToFrames((length - c.sourceInUs) / speed, sequence.fps) - c.durationFrames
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
    const shift = Math.sign(amount) * sourceSpan(c, Math.abs(amount), sequence)
    return [{
      ...shiftKeys(c, amount), startFrame: c.startFrame + amount, durationFrames: c.durationFrames - amount,
      sourceInUs: c.content && c.content.type !== 'sound' ? 0 : Math.max(0, c.sourceInUs + shift),
    }]
  })
  if (!rippling || extending) return trimmed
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
  speed: number
}
export interface SourcePlan { runs: SourceRun[]; runOfClip: Map<string, SourceRun>; captions?: CaptionPlan }

/** Pass the transcripts to have captions drawn. */
export function planSources(sequence: Sequence, transcripts?: Transcripts): SourcePlan {
  const clips = sequence.tracks.filter((t) => t.kind === 'video' && !t.disabled).flatMap((t) => t.clips.filter(isFootage))
    .sort((a, b) => a.startFrame - b.startFrame)
  const runs: SourceRun[] = []
  const runOfClip = new Map<string, SourceRun>()
  for (const clip of clips) {
    const speed = clipSpeed(clip)
    const run = runs.find((r) => r.assetId === clip.assetId && clip.startFrame <= r.endFrame && r.speed === speed
      // Splitting rounds to a microsecond, so allow a little difference.
      && Math.abs(r.sourceInUs + framesToUs(clip.startFrame - r.startFrame, sequence.fps) * speed - clip.sourceInUs) < 100)
    if (run) run.endFrame = Math.max(run.endFrame, clipEnd(clip))
    else runs.push({ id: '', assetId: clip.assetId, startFrame: clip.startFrame, endFrame: clipEnd(clip), sourceInUs: clip.sourceInUs, speed })
    runOfClip.set(clip.id, run ?? runs.at(-1)!)
  }
  for (const r of runs) r.id = [r.assetId, r.startFrame, r.endFrame, r.sourceInUs, r.speed].join('|')
  const captions = sequence.captions && transcripts
    && { settings: sequence.captions, cues: captionCues(sequence, transcripts, sequence.captions.maxWords) }
  return { runs, runOfClip, ...(captions && { captions }) }
}

/** Seconds into the recording for a timeline frame. Aims mid-frame so rounding can't pick a neighbour. */
export const runSeconds = (run: SourceRun, frame: number, sequence: Sequence) =>
  (run.sourceInUs + framesToUs(frame - run.startFrame, sequence.fps) * run.speed + framesToUs(0.5, sequence.fps)) / 1e6

/** Audio tracks that are heard: with any track on solo, only those. */
export function heardTracks(sequence: Sequence): Track[] {
  const audio = sequence.tracks.filter((t) => t.kind === 'audio' && !t.disabled)
  return audio.some((t) => t.solo) ? audio.filter((t) => t.solo) : audio
}
export const audioClips = (sequence: Sequence) =>
  heardTracks(sequence).flatMap((t) => t.clips).filter((c) => (isFootage(c) ? clipSpeed(c) > 0 : c.content!.type === 'sound'))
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
    default: return 'video'
  }
}
const hasRoom = (track: Track, clip: Clip) => track.clips.every((c) => c.id === clip.id || c.startFrame >= clipEnd(clip) || clipEnd(c) <= clip.startFrame)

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

/** `soundLength` gives the length of a built-in sound in microseconds. */
export function addCombo(sequence: Sequence, frame: number, combo: Combo, soundLength: (id: string) => number): Sequence {
  return combo.items.reduce((q, { at, seconds: length, content }) => {
    const start = frame + Math.round((at * q.fps.num) / q.fps.den)
    if (start >= q.durationFrames) return q
    if (content.type === 'sound') return addSound(q, start, content.soundId, soundLength(content.soundId))
    if (content.type === 'layout') return addLayoutChange(q, start, content.layout, seconds(q, length), content.transition)
    return placeClip(q, newClip(content, start, seconds(q, length)))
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
  const track: Track = { id: crypto.randomUUID(), kind: 'audio', name: 'Added footage', clips: [sound] }
  return mapClips({ ...withVideo, tracks: [...withVideo.tracks, track] }, (c) => [c])
}

// --- Changing clips

export const updateClips = (sequence: Sequence, ids: Iterable<string>, change: (clip: Clip) => Clip): Sequence => {
  const chosen = new Set(ids)
  return mapClips(sequence, (c) => [chosen.has(c.id) ? change(c) : c])
}

/** Changes how fast clips (and their linked clips) play. Later clips move to fit. */
export function setSpeed(sequence: Sequence, ids: Iterable<string>, speed: number): Sequence {
  const chosen = withLinked(sequence, ids)
  const group = allClips(sequence).filter((c) => chosen.has(c.id) && isFootage(c) && clipSpeed(c) > 0)
  if (!group.length || speed <= 0) return sequence
  const lengths = new Map(group.map((c) => [c.id, Math.max(1, Math.round((c.durationFrames * clipSpeed(c)) / speed))]))
  const oldEnd = Math.max(...group.map(clipEnd))
  const newEnd = Math.max(...group.map((c) => c.startFrame + lengths.get(c.id)!))
  const change = (q: Sequence) => mapClips(q, (c) => {
    if (!lengths.has(c.id)) return [c]
    const { speed: _, ...rest } = c
    return [{ ...rest, durationFrames: lengths.get(c.id)!, ...(speed !== 1 && { speed }) }]
  })
  return newEnd > oldEnd ? change(openRange(sequence, oldEnd, newEnd - oldEnd)) : closeRange(change(sequence), newEnd, oldEnd)
}

/** Holds the picture at a frame for a while. The sound carries on, so nothing slips out of sync. */
export function freezeFrame(sequence: Sequence, frame: number, length: number): Sequence {
  const under = (c: Clip) => isFootage(c) && c.startFrame <= frame && clipEnd(c) > frame
  const held = sequence.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips).filter((c) => under(c) && clipSpeed(c) > 0)
  if (!held.length) return sequence
  const until = Math.min(frame + length, ...held.map(clipEnd))
  const cut = splitClips(splitClips(sequence, frame), until)
  const video = new Set(cut.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips))
  return mapClips(cut, (c) => [video.has(c) && isFootage(c) && c.startFrame === frame && clipEnd(c) === until ? { ...c, speed: 0 } : c])
}

/** Changes which part of the recording a clip shows, without moving the clip. */
export function slipClips(sequence: Sequence, assets: Assets, ids: Iterable<string>, frames: number): Sequence {
  const chosen = withLinked(sequence, ids)
  const group = allClips(sequence).filter((c) => chosen.has(c.id) && isFootage(c))
  if (!group.length) return sequence
  const fps = sequence.fps
  let us = Math.sign(frames) * framesToUs(Math.abs(frames), fps)
  for (const c of group) {
    us = Math.max(-c.sourceInUs, Math.min(assets[c.assetId]!.durationUs - sourceSpan(c, c.durationFrames, sequence) - c.sourceInUs, us))
  }
  return us ? mapClips(sequence, (c) => [chosen.has(c.id) && isFootage(c) ? { ...c, sourceInUs: c.sourceInUs + us } : c]) : sequence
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
  const chosen = withLinked(sequence, ids)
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
    if (clip.linkId && !links.has(clip.linkId)) links.set(clip.linkId, crypto.randomUUID())
    const copy = { ...clip, id: crypto.randomUUID(), linkId: clip.linkId && links.get(clip.linkId)!, startFrame: frame + clip.startFrame - clipboard.from }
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
    ...t, id: crypto.randomUUID(), name: `${t.name} copy`, clips: t.clips.map((c) => ({ ...c, id: crypto.randomUUID() })),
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
      ...t, id: crypto.randomUUID(), clips: t.clips.map((c) => ({ ...c, id: crypto.randomUUID(), linkId: link(c.linkId) })),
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
    const at = (us: number) => Math.min(clipEnd(clip), Math.max(clip.startFrame, clip.startFrame + usToFrames((us - clip.sourceInUs) / speed, sequence.fps)))
    for (const [from, to] of ranges) if (at(to) - at(from) > 1) cuts.push([at(from), at(to)])
  }
  return cuts.sort((a, b) => b[0] - a[0]).reduce((q, [from, to]) => {
    const cut = splitClips(splitClips(q, from), to)
    const inside = allClips(cut).filter((c) => isFootage(c) && c.startFrame >= from && clipEnd(c) <= to)
    // Never cut the Short down to nothing.
    if (allClips(cut).filter(isFootage).length === inside.length) return q
    return deleteClips(cut, inside.map((c) => c.id), true)
  }, sequence)
}

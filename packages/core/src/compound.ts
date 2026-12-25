import type { Clip, Content, Sequence, Track } from './model.ts'
import { shiftKeys } from './anim.ts'
import { framesToUs, usToFrames } from './time.ts'
import { sourceAt } from './speed.ts'
import { clipEnd, hasRoom, isFootage, mapClips, placeClip, withGrouped } from './timeline.ts'

/*
 * A compound clip holds other clips, with the tracks they came from. On the timeline it is cut, trimmed and moved like
 * any clip. Before anything is played, drawn or exported, `expandCompounds()` puts its contents back on their tracks,
 * so the engine and the renderer never meet one.
 */

type Compound = Clip & { content: Extract<Content, { type: 'compound' }> }
export const isCompound = (clip: Clip): clip is Compound => clip.content?.type === 'compound'
const hasCompound = (sequence: Sequence) => sequence.tracks.some((t) => t.clips.some(isCompound))

/** The part of a clip between two frames of its own timeline, or null. Fades don't start again at a new edge. */
export function clipWindow(clip: Clip, from: number, to: number, sequence: Sequence): Clip | null {
  const start = Math.max(clip.startFrame, from)
  const end = Math.min(clipEnd(clip), to)
  if (end <= start) return null
  const skipped = start - clip.startFrame
  return {
    ...shiftKeys(clip, skipped), startFrame: start, durationFrames: end - start,
    ...(skipped && { sourceInUs: Math.round(sourceAt(clip, skipped, sequence.fps)) }),
    ...(skipped && clip.fadeInFrames && { fadeInFrames: 0 }), ...(end < clipEnd(clip) && clip.fadeOutFrames && { fadeOutFrames: 0 }),
  }
}

/** Takes a compound off its track and puts what it shows on the tracks it came from, or on copies of them if those are taken. */
function unpack(sequence: Sequence, compound: Compound, rename: (clip: Clip) => Clip): Sequence {
  const skipped = usToFrames(compound.sourceInUs, sequence.fps)
  const shift = compound.startFrame - skipped
  const host = sequence.tracks.find((t) => t.clips.includes(compound))!
  let tracks = sequence.tracks.map((t) => (t === host ? { ...t, clips: t.clips.filter((c) => c !== compound) } : t))
  if (host.disabled) return { ...sequence, tracks }
  let after = host.id
  for (const inner of compound.content.tracks) {
    const clips = inner.clips.flatMap((c) => {
      const part = clipWindow(c, skipped, skipped + compound.durationFrames, sequence)
      return part ? [rename({ ...part, startFrame: part.startFrame + shift })] : []
    })
    if (!clips.length) continue
    const home = tracks.find((t) => t.id === inner.id && t.kind === inner.kind)
    if (home) after = home.id
    if (home && clips.every((c) => hasRoom(home, c))) {
      tracks = tracks.map((t) => (t === home ? { ...t, clips: [...t.clips, ...clips].sort((a, b) => a.startFrame - b.startFrame) } : t))
      continue
    }
    const added: Track = { ...(home ?? inner), id: `${inner.id}:${compound.id}`, clips }
    tracks = tracks.flatMap((t) => (t.id === after ? [t, added] : [t]))
    after = added.id
  }
  return { ...sequence, tracks }
}

const expanded = new WeakMap<Sequence, Sequence>()
/** The same Short with every compound replaced by its contents. Unchanged Shorts give the same object each time. */
export function expandCompounds(sequence: Sequence): Sequence {
  if (!hasCompound(sequence)) return sequence
  const known = expanded.get(sequence)
  if (known) return known
  let result = sequence
  for (let next; (next = result.tracks.flatMap((t) => t.clips).find(isCompound));) {
    const { id } = next
    // The two halves of a cut compound hold the same clips, so their IDs need the compound's in front.
    result = unpack(result, next, (c) => ({ ...c, id: `${id}:${c.id}`, linkId: c.linkId && `${id}:${c.linkId}` }))
  }
  expanded.set(sequence, result)
  return result
}

/** Applies a change to a Short and, separately, to the contents of its compounds. For changes to a whole layer. */
export function alsoInside(sequence: Sequence, change: (sequence: Sequence) => Sequence): Sequence {
  const changed = change(sequence)
  if (!hasCompound(changed)) return changed
  return {
    ...changed,
    tracks: changed.tracks.map((t) => (!t.clips.some(isCompound) ? t : {
      ...t, clips: t.clips.map((c) => (isCompound(c)
        ? { ...c, content: { ...c.content, tracks: alsoInside({ ...changed, tracks: c.content.tracks }, change).tracks } } : c)),
    })),
  }
}

/** Joins clips into one. Null if there are fewer than two, or one is on a locked track. */
export function makeCompound(sequence: Sequence, ids: Iterable<string>, name: string): { sequence: Sequence; id: string } | null {
  const chosen = withGrouped(sequence, ids)
  const involved = sequence.tracks.filter((t) => t.clips.some((c) => chosen.has(c.id)))
  const clips = involved.flatMap((t) => t.clips.filter((c) => chosen.has(c.id)))
  if (clips.length < 2 || involved.some((t) => t.locked)) return null
  const from = Math.min(...clips.map((c) => c.startFrame))
  const durationFrames = Math.max(...clips.map(clipEnd)) - from
  const compound: Compound = {
    id: crypto.randomUUID(), assetId: '', startFrame: from, durationFrames, sourceInUs: 0, role: 'none', linkId: null,
    crop: { x: 0, y: 0, w: 1, h: 1 }, region: { x: 0, y: 0, w: 1, h: 1 },
    content: {
      type: 'compound', name, durationUs: framesToUs(durationFrames, sequence.fps),
      tracks: involved.map(({ height: _, ...t }) => ({
        ...t, clips: t.clips.filter((c) => chosen.has(c.id)).map(({ groupId: _, ...c }) => ({ ...c, startFrame: c.startFrame - from })),
      })),
    },
  }
  const rest = { ...sequence, tracks: sequence.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => !chosen.has(c.id)) })) }
  // A track with footage comes first: the compound then takes up space there, as its contents did.
  const order = [...involved.filter((t) => t.clips.some((c) => chosen.has(c.id) && isFootage(c))), ...involved]
  const host = order.map((t) => rest.tracks.find((r) => r.id === t.id)!).find((t) => hasRoom(t, compound))
  const placed = host
    ? mapClips({ ...rest, tracks: rest.tracks.map((t) => (t === host ? { ...t, clips: [...t.clips, compound] } : t)) }, (c) => [c])
    : placeClip(rest, compound, order[0]!.kind)
  return { sequence: placed, id: compound.id }
}

/** Puts the contents of a compound back on the timeline, as much of them as it shows. */
export function breakCompound(sequence: Sequence, id: string): Sequence {
  const compound = sequence.tracks.flatMap((t) => t.clips).find((c) => c.id === id)
  if (!compound || !isCompound(compound)) return sequence
  const links = new Map<string, string>()
  const fresh = (old: string | null) => old && (links.get(old) ?? (links.set(old, crypto.randomUUID()), links.get(old)!))
  const known = new Set(sequence.tracks.map((t) => t.id))
  // Clips keep their IDs where they can, because the pattern of random effects follows from them.
  const taken = new Set(sequence.tracks.flatMap((t) => t.clips.map((c) => c.id)))
  const open = unpack({ ...sequence, tracks: sequence.tracks.map((t) => ({ ...t, disabled: t.clips.includes(compound) ? false : t.disabled })) }, compound,
    (c) => ({ ...c, id: taken.has(c.id) ? crypto.randomUUID() : c.id, linkId: fresh(c.linkId) }))
  return mapClips({
    ...open, tracks: open.tracks.map((t) => (known.has(t.id) ? { ...t, disabled: sequence.tracks.find((o) => o.id === t.id)!.disabled } : { ...t, id: crypto.randomUUID() })),
  }, (c) => [c])
}

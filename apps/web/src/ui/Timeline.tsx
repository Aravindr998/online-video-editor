import { Eye, EyeOff, Link2, Link2Off, Magnet, Maximize2, Scissors, Trash2, Flag, Lock, LockOpen, MoreVertical, Volume2, VolumeX, ZoomIn, ZoomOut, FoldHorizontal } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  addMarker, addTrack, allClips, clipEnd, clipSpeed, duplicateTrack, getEffect, getLayout, getSound, moveToTrack, removeTrack, reorderTrack, slipClips, updateTrack, closeGaps, deleteClips, formatTime, framesToUs, moveClips, setLinked, splitClips, toggleTrack, trimClip,
  withLinked, type Clip, type Edge, type LibraryItem, type Sequence, type Track,
} from '@editor/core'
import useStore, { useActiveSequence } from '../store.ts'
import { ClipStrip } from './ClipStrip.tsx'
import { program } from './ProgramMonitor.tsx'
import { focusMonitor, playhead } from './transport.tsx'

const LANE = { video: 48, audio: 44, overlay: 28, effect: 28, layout: 28 }
const laneHeight = (t: Track) => t.height ?? (t.kind === 'audio' && !t.clips.some((c) => c.assetId) ? 28 : LANE[t.kind])
const SNAP_PIXELS = 8
const MAX_SCALE = 24
const END_SPACE = 60

/** Zoom commands for the keyboard. */
export const timelineView = { zoom: (_: number) => {}, fit: () => {} }

type Drag = { kind: 'move' | 'slip' | Edge; id: string; startX: number; before: Sequence; points: number[]; edges: number[]; moved: boolean }

export function Timeline({ connected }: { connected: boolean }) {
  const sequence = useActiveSequence()
  const assets = useStore((s) => s.assets)
  const selection = useStore((s) => s.selection)
  const ripple = useStore((s) => s.ripple)
  const library = useStore((s) => s.library)
  const { edit, previewEdit, commitEdit } = useStore.getState()
  const scroll = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [height, setHeight] = useState(232)
  const [view, setView] = useState({ left: 0, width: 800 })
  /** Pixels per frame. Null keeps the whole Short in view. */
  const [zoom, setZoom] = useState<number | null>(null)
  const [snapped, setSnapped] = useState<number | null>(null)

  const duration = sequence?.durationFrames ?? 1
  const fitScale = Math.max(0.005, (view.width - END_SPACE) / duration)
  // A drag that changes the length must not rescale the timeline under the pointer.
  const fixedScale = useRef(fitScale)
  if (!drag.current) fixedScale.current = Math.min(MAX_SCALE, zoom ?? fitScale)
  const scale = fixedScale.current
  const latest = useRef({ scale, fitScale })
  latest.current = { scale, fitScale }

  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    const update = () => setView({ left: el.scrollLeft, width: el.clientWidth })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    el.addEventListener('scroll', update)
    return () => { observer.disconnect(); el.removeEventListener('scroll', update) }
  }, [!!sequence])

  useEffect(() => { setZoom(null) }, [sequence?.id])

  useEffect(() => {
    const place = (frame: number) => {
      const el = scroll.current
      if (!el || !line.current) return
      const x = frame * latest.current.scale
      line.current.style.transform = `translateX(${x}px)`
      if (playhead.playing && (x > el.scrollLeft + el.clientWidth - 20 || x < el.scrollLeft)) el.scrollLeft = x - 40
    }
    place(playhead.frame)
    playhead.listeners.add(place)
    return () => { playhead.listeners.delete(place) }
  }, [scale, !!sequence])

  /** Zooms around a point, the playhead by default. */
  const zoomBy = (factor: number, anchorX?: number) => {
    const el = scroll.current
    if (!el) return
    const { scale, fitScale } = latest.current
    const next = Math.min(MAX_SCALE, Math.max(fitScale, scale * factor))
    const frame = anchorX === undefined ? playhead.frame : (anchorX + el.scrollLeft) / scale
    const offset = anchorX ?? Math.min(el.clientWidth, Math.max(0, frame * scale - el.scrollLeft))
    setZoom(next <= fitScale ? null : next)
    requestAnimationFrame(() => { el.scrollLeft = frame * next - offset })
  }
  timelineView.zoom = zoomBy
  timelineView.fit = () => setZoom(null)

  useEffect(() => {
    const el = scroll.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault() // Needs a non-passive listener, or the whole page would zoom.
      zoomBy(Math.exp(-e.deltaY / 200), e.clientX - el.getBoundingClientRect().left)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [!!sequence])

  const seekTo = (e: PointerEvent) => {
    const box = scroll.current!.getBoundingClientRect()
    program.player?.seek((e.clientX - box.left + scroll.current!.scrollLeft) / scale)
  }

  const startDrag = (e: PointerEvent, wanted: Drag['kind'], id: string) => {
    const kind = wanted === 'move' && e.altKey ? 'slip' : wanted
    if (e.button !== 0 || !sequence || sequence.tracks.some((t) => t.locked && t.clips.some((c) => c.id === id))) return
    e.stopPropagation()
    focusMonitor('program')
    const linked = withLinked(sequence, [id])
    const isSelected = selection.includes(id)
    const next = e.shiftKey
      ? isSelected ? selection.filter((s) => !linked.has(s)) : [...selection, ...linked]
      : isSelected ? selection : [...linked]
    // The clicked clip first: the inspector shows that one of a linked group.
    useStore.setState({ selection: next.includes(id) ? [id, ...next.filter((s) => s !== id)] : next })
    if (e.shiftKey) return
    const clip = allClips(sequence).find((c) => c.id === id)!
    const moving = kind === 'move' ? withLinked(sequence, next) : linked
    drag.current = {
      kind, id, startX: e.clientX, before: sequence, moved: false,
      points: [0, playhead.frame, ...allClips(sequence).filter((c) => !moving.has(c.id)).flatMap((c) => [c.startFrame, clipEnd(c)])],
      edges: kind === 'slip' ? [] : kind === 'move'
        ? allClips(sequence).filter((c) => moving.has(c.id)).flatMap((c) => [c.startFrame, clipEnd(c)])
        : [kind === 'start' ? clip.startFrame : clipEnd(clip)],
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onDrag = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const pixels = e.clientX - d.startX
    if (!d.moved && Math.abs(pixels) < 3) return // A click, not a drag.
    d.moved = true
    let delta = Math.round(pixels / scale)
    let snap: number | null = null
    let nearest = SNAP_PIXELS / scale
    for (const edge of d.edges) {
      for (const point of d.points) {
        const distance = Math.abs(edge + pixels / scale - point)
        if (distance < nearest) { nearest = distance; delta = point - edge; snap = point }
      }
    }
    const over = d.kind === 'move' && selection.length === 1
      ? document.elementsFromPoint(e.clientX, e.clientY).map((el) => (el as HTMLElement).dataset?.track).find(Boolean) : undefined
    const next = d.kind === 'slip' ? slipClips(d.before, assets, [d.id], -delta)
      : d.kind === 'move'
      ? over && !d.before.tracks.find((t) => t.id === over)?.clips.some((c) => c.id === d.id) ? moveClips(moveToTrack(d.before, d.id, over), selection, delta) : moveClips(d.before, selection, delta)
      : trimClip(d.before, assets, d.id, d.kind, delta, ripple)
    setSnapped(snap)
    previewEdit(next)
  }

  const endDrag = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    setSnapped(null)
    if (e.type === 'pointercancel') previewEdit(d.before)
    else if (d.moved) commitEdit(d.before)
  }

  const resize = (e: PointerEvent) => {
    const start = { y: e.clientY, height }
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    target.onpointermove = (m) => setHeight(Math.min(innerHeight * 0.6, Math.max(120, start.height + start.y - m.clientY)))
    target.onpointerup = () => { target.onpointermove = null }
  }

  if (!sequence) {
    return <section className="timeline" style={{ height: 60 }} aria-label="Timeline"><div className="empty">Create a Short to edit it on the timeline.</div></section>
  }

  // Top layer first, as in the picture, then sound.
  const tracks = [...(['layout', 'effect', 'overlay', 'video'] as const).flatMap((kind) => sequence.tracks.filter((t) => t.kind === kind).reverse()), ...sequence.tracks.filter((t) => t.kind === 'audio')]
  const chosen = allClips(sequence).filter((c) => selection.includes(c.id))
  const isLinked = chosen.some((c) => c.linkId && allClips(sequence).some((o) => o !== c && o.linkId === c.linkId))
  const fps = sequence.fps.num / sequence.fps.den
  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * fps * scale >= 70) ?? 1200
  const ticks: number[] = []
  for (let s = Math.floor(view.left / scale / fps / step) * step; s * fps * scale < view.left + view.width; s += step) ticks.push(s)
  const label = (seconds: number) => formatTime(Math.round(seconds * 1e6)).slice(3, step === 0.25 ? 11 : step < 1 ? 10 : 8)

  return (
    <section className="timeline" style={{ height }} aria-label="Timeline">
      <div className="grip" onPointerDown={resize} />
      <div className="tools">
        <button title="Split at the playhead (S)" onClick={() => edit((q) => splitClips(q, playhead.frame, selection))}><Scissors size={14} /> Split</button>
        <button title="Delete the selected clips (Delete)" disabled={!chosen.length} onClick={() => edit((q) => deleteClips(q, selection, ripple))}><Trash2 size={14} /> Delete</button>
        <button title={isLinked ? 'Edit picture and sound separately' : 'Edit the selected clips together'} disabled={!isLinked && chosen.length < 2}
          onClick={() => edit((q) => setLinked(q, selection, !isLinked))}>{isLinked ? <><Link2Off size={14} /> Unlink</> : <><Link2 size={14} /> Link</>}</button>
        <button title="Close every gap that no track uses" onClick={() => edit((q) => closeGaps(q))}><FoldHorizontal size={14} /> Close gaps</button>
        <button aria-pressed={ripple} title="When on, trimming and deleting pull later clips back so no gap is left" onClick={() => useStore.setState({ ripple: !ripple })}><Magnet size={14} /> Ripple</button>
        <button className="icon" title="Add or remove a marker at the playhead (M)" onClick={() => edit((q) => addMarker(q, playhead.frame))}><Flag size={14} /></button>
        <select aria-label="Add a track" value="" onChange={(e) => edit((q) => addTrack(q, e.target.value as Track['kind']))}>
          <option value="" disabled>Add track</option><option value="overlay">Text and images</option><option value="effect">Effects</option><option value="audio">Sounds</option>
        </select>
        <div className="spacer" />
        <button className="icon" title="Zoom out (−)" onClick={() => zoomBy(1 / 1.5)}><ZoomOut size={14} /></button>
        <input type="range" aria-label="Timeline zoom" min={0} max={1} step={0.01}
          value={Math.log(scale / fitScale) / Math.log(Math.max(1.01, MAX_SCALE / fitScale))}
          onChange={(e) => zoomBy((fitScale * (MAX_SCALE / fitScale) ** Number(e.target.value)) / scale)} />
        <button className="icon" title="Zoom in (+)" onClick={() => zoomBy(1.5)}><ZoomIn size={14} /></button>
        <button className="icon" title="Fit the whole Short (F)" onClick={() => setZoom(null)}><Maximize2 size={14} /></button>
      </div>
      <div className="body">
        <div className="heads">
          <div style={{ height: 22 }} />
          {tracks.map((t) => <TrackHead key={t.id} track={t} />)}
        </div>
        <div className="scroll" ref={scroll}>
          <div className="content" style={{ width: duration * scale + END_SPACE }}
            onPointerDown={(e) => { if (!(e.target as HTMLElement).closest('.ruler')) useStore.setState({ selection: [] }) }}>
            <div className="ruler"
              onPointerDown={(e) => { focusMonitor('program'); e.currentTarget.setPointerCapture(e.pointerId); seekTo(e) }}
              onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) seekTo(e) }}>
              {sequence.loop && <b className="loop" style={{ left: sequence.loop.from * scale, width: (sequence.loop.to - sequence.loop.from) * scale }} />}
              {sequence.markers?.map((m) => <b key={m.id} className="marker" title="Marker. Click to go there." style={{ left: m.frame * scale }}
                onPointerDown={(e) => { e.stopPropagation(); program.player?.seek(m.frame) }} />)}
              {ticks.map((s) => <i key={s} style={{ left: s * fps * scale }}><span>{label(s)}</span></i>)}
            </div>
            {tracks.map((track) => (
              <div key={track.id} data-track={track.id} className={`lane ${track.disabled ? 'off' : ''} ${track.locked ? 'locked' : ''}`} style={{ height: laneHeight(track) }}>
                {track.clips.filter((c) => clipEnd(c) * scale >= view.left - 50 && c.startFrame * scale <= view.left + view.width + 50).map((clip) => (
                  <div key={clip.id} className={`clip ${track.kind} ${clip.role} ${clip.content?.type ?? ''} ${selection.includes(clip.id) ? 'selected' : ''}`}
                    role="button" aria-label={`${track.name} clip at ${formatTime(framesToUs(clip.startFrame, sequence.fps))}`}
                    style={{ left: clip.startFrame * scale, width: Math.max(2, clip.durationFrames * scale) }}
                    onPointerDown={(e) => startDrag(e, 'move', clip.id)} onPointerMove={onDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
                    {connected && assets[clip.assetId] && (
                      <ClipStrip clip={clip} sequence={sequence} asset={assets[clip.assetId]!} audio={track.kind === 'audio'}
                        scale={scale} height={laneHeight(track) - 6} view={view} />
                    )}
                    <span className="label">{clipLabel(clip, library) ?? `${(clip.durationFrames / fps).toFixed(1)} s${clipSpeed(clip) === 0 ? ' · frozen' : clipSpeed(clip) !== 1 ? ` · ${clipSpeed(clip)}×` : ''}`}</span>
                    {Object.values(clip.keys ?? {}).flat().map((k, i) => k.frame >= 0 && k.frame < clip.durationFrames && <b key={i} className="keymark" style={{ left: k.frame * scale }} />)}
                    <i className="edge start" onPointerDown={(e) => startDrag(e, 'start', clip.id)} />
                    <i className="edge end" onPointerDown={(e) => startDrag(e, 'end', clip.id)} />
                  </div>
                ))}
              </div>
            ))}
            {snapped !== null && <div className="snapline" style={{ left: snapped * scale }} />}
            <div className="playhead" ref={line} />
          </div>
        </div>
      </div>
    </section>
  )
}

function clipLabel(clip: Clip, library: LibraryItem[]): string | null {
  const c = clip.content
  switch (c?.type) {
    case 'text': return c.text
    case 'image': return library.find((i) => i.id === c.itemId)?.name ?? 'Image'
    case 'sound': return getSound(c.soundId)?.name ?? library.find((i) => i.id === c.soundId)?.name ?? 'Sound'
    case 'effect': return getEffect(c.effect)?.name ?? 'Effect'
    case 'layout': return getLayout(c.layout).name
    default: return null
  }
}

function TrackHead({ track }: { track: Track }) {
  const { edit } = useStore.getState()
  const [open, setOpen] = useState(false)
  const sound = track.kind === 'audio'
  const Icon = sound ? (track.disabled ? VolumeX : Volume2) : track.disabled ? EyeOff : Eye
  const action = sound ? (track.disabled ? 'Unmute' : 'Mute') : track.disabled ? 'Show' : 'Hide'
  const run = (change: (q: Sequence) => Sequence) => { setOpen(false); edit(change) }
  return (
    <div className={`head ${track.disabled ? 'off' : ''}`} style={{ height: laneHeight(track) }} onContextMenu={(e) => { e.preventDefault(); setOpen(true) }}>
      <span>{track.name}</span>
      {track.locked && <button className="icon" title={`Unlock ${track.name}`} onClick={() => edit((q) => updateTrack(q, track.id, { locked: false }))}><Lock size={12} /></button>}
      <button className="icon" title={`${action} ${track.name}`} onClick={() => edit((q) => toggleTrack(q, track.id))}><Icon size={14} /></button>
      <button className="icon menu" title={`More for ${track.name}`} onClick={() => setOpen(!open)}><MoreVertical size={12} /></button>
      {open && (
        <div className="popup" onPointerLeave={() => setOpen(false)}>
          <button onClick={() => { const name = prompt('Track name', track.name)?.trim(); if (name) run((q) => updateTrack(q, track.id, { name })); else setOpen(false) }}>Rename</button>
          <button onClick={() => run((q) => updateTrack(q, track.id, { locked: !track.locked }))}><LockOpen size={12} /> {track.locked ? 'Unlock' : 'Lock'}</button>
          <button onClick={() => run((q) => reorderTrack(q, track.id, !sound))}>Move up</button>
          <button onClick={() => run((q) => reorderTrack(q, track.id, sound))}>Move down</button>
          <button onClick={() => run((q) => updateTrack(q, track.id, { height: laneHeight(track) > 60 ? undefined : 84 }))}>{laneHeight(track) > 60 ? 'Normal height' : 'Taller'}</button>
          <button onClick={() => run((q) => duplicateTrack(q, track.id))}>Duplicate track</button>
          <button onClick={() => run((q) => removeTrack(q, track.id))}>Remove track</button>
        </div>
      )}
    </div>
  )
}

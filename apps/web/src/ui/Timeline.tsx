import { ArrowLeftRight, Eye, EyeOff, Link2, Link2Off, Magnet, Maximize2, MousePointer2, Scissors, Slice, Trash2, Flag, Lock, LockOpen, MoreVertical, Volume2, VolumeX, ZoomIn, ZoomOut, FoldHorizontal } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent } from 'react'
import { flushSync } from 'react-dom'
import {
  addMarker, addTrack, allClips, clipEnd, clipSpeed, duplicateTrack, getEffect, getLayout, getSound, moveToTrack, removeTrack, reorderTrack, slipClips, updateTrack, closeGaps, deleteClips, describeMotion, sameClips, slideClips, formatTime, framesToUs, moveClips, setLinked, splitClips, toggleTrack, trimClip,
  withGrouped, withLinked, type Clip, type Edge, type LibraryItem, type Sequence, type Track,
} from '@editor/core'
import { clipMenu } from '../commands.ts'
import { droppedFiles, type Picked } from '../engine/media.ts'
import useStore, { useActiveSequence } from '../store.ts'
import { ClipStrip } from './ClipStrip.tsx'
import { openMenu } from './ContextMenu.tsx'
import { program } from './ProgramMonitor.tsx'
import { focusMonitor, playhead } from './transport.tsx'
import { VolumeLine } from './VolumeLine.tsx'

/** Marks something dragged from the side panel. The data is its ID, as `dropItem` takes it. */
export const MEDIA_DRAG = 'application/x-editor-media'
const LANE = { video: 48, audio: 44, overlay: 28, effect: 28, layout: 28 }
const laneHeight = (t: Track) => t.height ?? (t.kind === 'audio' && !t.clips.some((c) => c.assetId) ? 28 : LANE[t.kind])
const SNAP_PIXELS = 8
const MAX_SCALE = 24
const END_SPACE = 60
/** Clips are drawn this far outside the view, so what slides in is already there. */
const OVERSCAN = 300
const SLIDE = { duration: 260, easing: 'cubic-bezier(.3, .7, .2, 1)' }
const calm = matchMedia('(prefers-reduced-motion: reduce)')

/** Zoom commands for the keyboard. */
export const timelineView = { zoom: (_: number) => {}, fit: () => {}, slidePlayhead: (_from: number) => {} }

interface Drag {
  kind: 'move' | 'slip' | 'slide' | Edge; id: string; before: Sequence; points: number[]; edges: number[]; moved: boolean
  /** Every clip that moves along. */
  ids: Set<string>
  startX: number; startScroll: number
  /** Latest pointer position. Handled once per screen frame. */
  pointer: { x: number; y: number }
  request: number; time: number
  /** Pixels between the pointer and the snap point, reached gradually. */
  nudge: number
  /** Where the lifted clips are drawn, relative to their place. */
  x: number; y: number
  next: Sequence
}
/** Parts of clips that an edit removed, fading out where they were. */
interface Ghosts { batch: number; scale: number; offset: number; items: { trackId: string; clip: Clip }[] }

interface Props {
  connected: boolean
  importing: boolean
  onDropItem(id: string, frame: number): void
  /** Files dropped here. The frame is null when no Short is open. */
  onDropFiles(files: Promise<Picked>[], frame: number | null): void
}

export function Timeline({ connected, importing, onDropFiles, onDropItem }: Props) {
  const stored = useActiveSequence()
  /** A trim or volume change in progress. Only the timeline shows it, because updating the preview on every move would make it stutter. */
  const heads = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<{ before: Sequence; next: Sequence } | null>(null)
  const sequence = draft && draft.before === stored ? draft.next : stored
  const assets = useStore((s) => s.assets)
  const selection = useStore((s) => s.selection)
  const ripple = useStore((s) => s.ripple)
  const tool = useStore((s) => s.tool)
  const library = useStore((s) => s.library)
  const { edit, previewEdit, commitEdit } = useStore.getState()
  const scroll = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const blade = useRef<HTMLDivElement>(null)
  /** Clips that were just dropped, and how far from their place they were drawn. */
  const dropped = useRef<Pick<Drag, 'ids' | 'x' | 'y'> | null>(null)
  const last = useRef<{ sequence: Sequence; scale: number } | null>(null)
  const scrolled = useRef(0)
  /** Clips that follow the pointer, and where they would land. */
  const [lifted, setLifted] = useState<{ ids: Set<string>; key: string; places: { trackId: string; clip: Clip }[] } | null>(null)
  const [ghosts, setGhosts] = useState<Ghosts | null>(null)
  const [height, setHeight] = useState(232)
  const [view, setView] = useState({ left: 0, width: 800 })
  /** Pixels per frame. Null keeps the whole Short in view. */
  const [zoom, setZoom] = useState<number | null>(null)
  /** Where files held over the timeline would be added. */
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [snapped, setSnapped] = useState<number | null>(null)

  const duration = sequence?.durationFrames ?? 1
  // The fitted length only grows by itself: rescaling everything after each trim would be disorienting.
  const fitted = useRef({ id: '', frames: 1 })
  if (!drag.current && sequence && (fitted.current.id !== sequence.id || duration > fitted.current.frames)) fitted.current = { id: sequence.id, frames: duration }
  const fitScale = Math.max(0.005, (view.width - END_SPACE) / fitted.current.frames)
  // A drag that changes the length must not rescale the timeline under the pointer.
  const fixedScale = useRef(fitScale)
  if (!drag.current) fixedScale.current = Math.min(MAX_SCALE, zoom ?? fitScale)
  const scale = fixedScale.current
  const latest = useRef({ scale, fitScale })
  latest.current = { scale, fitScale }

  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    const update = () => {
      scrolled.current = el.scrollLeft
      // The track names follow the tracks up and down, but not sideways.
      heads.current!.style.top = `${-el.scrollTop}px`
      setView((v) => (v.left === el.scrollLeft && v.width === el.clientWidth ? v : { left: el.scrollLeft, width: el.clientWidth }))
    }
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

  // Shows an edit as movement: clips slide to their new place and removed parts fade out where they were.
  useLayoutEffect(() => {
    const el = scroll.current
    const was = last.current
    const drop = dropped.current
    const wasLeft = scrolled.current
    dropped.current = null
    last.current = sequence && { sequence, scale }
    if (!el || !sequence) return
    const left = scrolled.current = el.scrollLeft
    if (!was || was.sequence === sequence) return
    if (was.sequence.id !== sequence.id || drag.current || calm.matches) return setGhosts(null)
    if (sameClips(was.sequence, sequence) && was.scale === scale) return
    const { moves, removed } = describeMotion(was.sequence, sequence)
    const clips = new Map(allClips(sequence).map((c) => [c.id, c]))
    for (const node of el.querySelectorAll<HTMLElement>('[data-clip]')) {
      const clip = clips.get(node.dataset.clip!)
      if (!clip) continue
      const move = moves.get(clip.id)
      if (!move) { node.animate([{ opacity: 0 }, { opacity: 1 }], SLIDE); continue }
      const running = node.getAnimations()
      // A new edit during the slide continues from where the clip is drawn now.
      const rest = running.length ? new DOMMatrix(getComputedStyle(node).transform).m41 : 0
      running.forEach((a) => a.cancel())
      const lift = drop?.ids.has(clip.id) ? drop : { x: 0, y: 0 }
      const x = move.from * was.scale - wasLeft - (clip.startFrame * scale - left) + rest + lift.x
      const stretch = was.scale / scale
      if (Math.abs(x) < 0.5 && Math.abs(lift.y) < 0.5 && stretch === 1 && !move.newStart && !move.newEnd) continue
      node.animate([
        { transform: `translate(${x}px, ${lift.y}px) scaleX(${stretch})`, clipPath: `inset(0 ${move.newEnd * scale}px 0 ${move.newStart * scale}px)` },
        { transform: 'none', clipPath: 'inset(0 0 0 0)' },
      ], SLIDE)
    }
    setGhosts(removed.length ? { batch: Math.random(), scale: was.scale, offset: left - wasLeft, items: removed } : null)
  }, [sequence, scale])

  timelineView.slidePlayhead = (from) => requestAnimationFrame(() => {
    if (calm.matches) return
    const at = (frame: number) => ({ transform: `translateX(${frame * latest.current.scale}px)` })
    line.current?.animate([at(from), at(playhead.frame)], SLIDE)
  })

  /** Zooms around a point, the playhead by default. */
  const zoomBy = (factor: number, anchorX?: number) => {
    const el = scroll.current
    if (!el || drag.current) return
    const { scale, fitScale } = latest.current
    const next = Math.min(MAX_SCALE, Math.max(fitScale, scale * factor))
    const frame = anchorX === undefined ? playhead.frame : (anchorX + el.scrollLeft) / scale
    const offset = anchorX ?? Math.min(el.clientWidth, Math.max(0, frame * scale - el.scrollLeft))
    // The timeline must have its new width before it can scroll there.
    flushSync(() => setZoom(next <= fitScale ? null : next))
    el.scrollLeft = frame * next - offset
  }
  timelineView.zoom = zoomBy
  timelineView.fit = () => {
    fitted.current = { id: sequence?.id ?? '', frames: duration }
    setZoom(null)
    setView((v) => ({ ...v })) // Also when it was fitted already, but to a longer Short.
  }

  useEffect(() => {
    const el = scroll.current
    if (!el) return
    // Pinching a trackpad arrives as Ctrl+wheel without the key being down. That should still zoom.
    let ctrlDown = false
    let altUsed = false
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Control') ctrlDown = e.type === 'keydown'
      // On Windows, letting go of Alt would otherwise move the focus to the browser's menu.
      if (e.key === 'Alt' && e.type === 'keyup' && altUsed) { altUsed = false; e.preventDefault() }
    }
    const onBlur = () => { ctrlDown = altUsed = false }
    const onWheel = (e: WheelEvent) => {
      const pinch = e.ctrlKey && !ctrlDown
      if (!e.altKey && !e.ctrlKey && !e.metaKey) return
      e.preventDefault() // Needs a non-passive listener, or the whole page would zoom.
      const amount = (e.deltaY || e.deltaX) * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1)
      if (e.altKey || pinch) {
        altUsed = e.altKey
        zoomBy(Math.exp(-amount / 200), e.clientX - el.getBoundingClientRect().left)
      } else el.scrollLeft += amount
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    addEventListener('keydown', onKey)
    addEventListener('keyup', onKey)
    addEventListener('blur', onBlur)
    return () => {
      el.removeEventListener('wheel', onWheel)
      removeEventListener('keydown', onKey)
      removeEventListener('keyup', onKey)
      removeEventListener('blur', onBlur)
    }
  }, [!!sequence])

  const seekTo = (e: PointerEvent) => {
    const box = scroll.current!.getBoundingClientRect()
    program.player?.seek((e.clientX - box.left + scroll.current!.scrollLeft) / scale)
  }

  const startDrag = (e: PointerEvent, wanted: Drag['kind'], id: string) => {
    const kind = wanted !== 'move' ? wanted : e.altKey ? 'slip' : tool === 'slide' ? 'slide' : wanted
    if (e.button !== 0 || drag.current || !sequence || sequence.tracks.some((t) => t.locked && t.clips.some((c) => c.id === id))) return
    e.stopPropagation()
    focusMonitor('program')
    const linked = withLinked(sequence, [id])
    const isSelected = selection.includes(id)
    const together = withGrouped(sequence, [id])
    const next = e.shiftKey
      ? isSelected ? selection.filter((s) => !together.has(s)) : [...selection, ...together]
      : isSelected ? selection : [...together]
    // The clicked clip first: the inspector shows that one of a linked group.
    useStore.setState({ selection: next.includes(id) ? [id, ...next.filter((s) => s !== id)] : next })
    if (e.shiftKey) return
    const clip = allClips(sequence).find((c) => c.id === id)!
    const moving = kind === 'move' ? withGrouped(sequence, next) : linked
    drag.current = {
      kind, id, startX: e.clientX, startScroll: scroll.current!.scrollLeft, before: sequence, next: sequence, moved: false, ids: moving,
      pointer: { x: e.clientX, y: e.clientY }, request: 0, time: 0, nudge: 0, x: 0, y: 0,
      points: [0, playhead.frame, ...allClips(sequence).filter((c) => !moving.has(c.id)).flatMap((c) => [c.startFrame, clipEnd(c)])],
      edges: kind === 'slip' ? [] : kind === 'move' || kind === 'slide'
        ? allClips(sequence).filter((c) => moving.has(c.id)).flatMap((c) => [c.startFrame, clipEnd(c)])
        : [kind === 'start' ? clip.startFrame : clipEnd(clip)],
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onDrag = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    d.pointer = { x: e.clientX, y: e.clientY }
    d.request ||= requestAnimationFrame(followPointer)
  }

  const nodesOf = (ids: Set<string>) => [...scroll.current!.querySelectorAll<HTMLElement>('[data-clip]')].filter((n) => ids.has(n.dataset.clip!))

  const followPointer = (time: number) => {
    const d = drag.current
    if (!d) return
    d.request = 0
    const pixels = d.pointer.x - d.startX + scroll.current!.scrollLeft - d.startScroll
    if (!d.moved && Math.abs(pixels) < 3) return // A click, not a drag.
    if (!d.moved) for (const node of nodesOf(d.ids)) node.getAnimations().forEach((a) => a.cancel())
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
    setSnapped(snap)
    if (d.kind === 'slip') return previewEdit(d.next = slipClips(d.before, assets, [d.id], -delta))
    if (d.kind !== 'move') {
      const next = d.kind === 'slide' ? slideClips(d.before, assets, d.id, delta) : trimClip(d.before, assets, d.id, d.kind, delta, ripple)
      if (!sameClips(next, d.next)) setDraft({ before: d.before, next: d.next = next })
      return
    }

    // The clips themselves follow the pointer exactly; an outline shows where they will land.
    const lanes = [...scroll.current!.querySelectorAll<HTMLElement>('[data-track]')]
    const over = d.ids.size === 1 ? lanes.find((l) => { const box = l.getBoundingClientRect(); return d.pointer.y >= box.top && d.pointer.y < box.bottom })?.dataset.track : undefined
    const base = over && !d.before.tracks.find((t) => t.id === over)?.clips.some((c) => c.id === d.id) ? moveToTrack(d.before, d.id, over) : d.before
    d.next = moveClips(base, selection, delta)
    const places = d.next.tracks.flatMap((t) => t.clips.filter((c) => d.ids.has(c.id)).map((clip) => ({ trackId: t.id, clip })))
    const key = places.map((p) => `${p.trackId}:${p.clip.startFrame}`).join()
    setLifted((l) => (l?.key === key ? l : { ids: d.ids, key, places }))

    const target = snap === null ? 0 : delta * scale - pixels
    const elapsed = d.time ? Math.min(50, time - d.time) : 16
    d.nudge += (target - d.nudge) * (1 - Math.exp(-elapsed / 35))
    if (Math.abs(target - d.nudge) < 0.3) d.nudge = target
    else d.request = requestAnimationFrame(followPointer)
    d.time = d.request ? time : 0
    d.x = Math.max(-Math.min(...allClips(d.before).filter((c) => d.ids.has(c.id)).map((c) => c.startFrame)) * scale, pixels + d.nudge)
    const top = (trackId?: string) => lanes.find((l) => l.dataset.track === trackId)?.offsetTop ?? 0
    d.y = base === d.before ? 0 : top(over) - top(d.before.tracks.find((t) => t.clips.some((c) => c.id === d.id))?.id)
    for (const node of nodesOf(d.ids)) node.style.transform = `translate(${d.x}px, ${d.y}px)`
  }

  const endDrag = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    cancelAnimationFrame(d.request)
    if (e.type === 'pointerup') { d.pointer = { x: e.clientX, y: e.clientY }; followPointer(performance.now()) }
    cancelAnimationFrame(d.request)
    drag.current = null
    setSnapped(null)
    setDraft(null)
    setLifted(null)
    const lifted = nodesOf(d.ids)
    for (const node of lifted) node.style.transform = ''
    if (d.kind === 'slip') {
      if (e.type === 'pointercancel') previewEdit(d.before)
      else if (d.moved) commitEdit(d.before)
      return
    }
    // A shortcut may have changed the Short during the drag. That edit wins.
    if (e.type === 'pointerup' && d.moved && stored === d.before && !sameClips(d.next, d.before)) {
      dropped.current = d
      previewEdit(d.next)
      commitEdit(d.before)
    } else if (d.moved && !calm.matches) {
      for (const node of lifted) node.animate([{ transform: `translate(${d.x}px, ${d.y}px)` }, { transform: 'none' }], SLIDE)
    }
  }

  /** The frame under the pointer, or the playhead if that is very near. */
  const bladeFrame = (e: PointerEvent) => {
    const x = e.clientX - scroll.current!.getBoundingClientRect().left + scroll.current!.scrollLeft
    return Math.abs(x - playhead.frame * scale) < SNAP_PIXELS ? playhead.frame : Math.round(x / scale)
  }
  const showBlade = (e: PointerEvent) => {
    if (!blade.current) return
    blade.current.style.visibility = (e.target as HTMLElement).closest('.ruler') ? 'hidden' : 'visible'
    blade.current.style.transform = `translateX(${bladeFrame(e) * scale}px)`
  }
  const cutWithBlade = (e: PointerEvent) => {
    const target = e.target as HTMLElement
    if (tool !== 'blade' || e.button !== 0 || target.closest('.ruler')) return
    e.stopPropagation() // Neither select nor drag.
    focusMonitor('program')
    if (target.closest('.locked')) return
    const frame = bladeFrame(e)
    const id = target.closest<HTMLElement>('[data-clip]')?.dataset.clip
    // On a clip, cut it and what is linked to it. On an empty place, cut all the footage there.
    edit((q) => {
      const clip = allClips(q).find((c) => c.id === id)
      return clip && (frame <= clip.startFrame || frame >= clipEnd(clip)) ? q : splitClips(q, frame, id ? [id] : [])
    })
  }

  const resize = (e: PointerEvent) => {
    const start = { y: e.clientY, height }
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    target.onpointermove = (m) => setHeight(Math.min(innerHeight * 0.6, Math.max(120, start.height + start.y - m.clientY)))
    target.onpointerup = () => { target.onpointermove = null }
  }

  /** The frame under the pointer, or a cut, the playhead or an end of the Short if that is near. */
  const dropFrame = (e: DragEvent) => {
    if (!sequence || !scroll.current) return null
    const at = (e.clientX - scroll.current.getBoundingClientRect().left + scroll.current.scrollLeft) / scale
    const points = [0, playhead.frame, ...allClips(sequence).flatMap((c) => [c.startFrame, clipEnd(c)])]
    const near = points.reduce((best, p) => (Math.abs(p - at) < Math.abs(best - at) ? p : best))
    return Math.abs(near - at) < SNAP_PIXELS / scale ? near : Math.min(duration, Math.max(0, Math.round(at)))
  }
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(MEDIA_DRAG) ? !!sequence : !importing && e.dataTransfer.types.includes('Files')
  const dropTarget = {
    onDragOver: (e: DragEvent) => {
      if (!accepts(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      setDropAt(dropFrame(e) ?? 0)
    },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null) },
    onDrop: (e: DragEvent) => {
      setDropAt(null)
      if (!accepts(e)) return
      e.preventDefault()
      const item = e.dataTransfer.getData(MEDIA_DRAG)
      if (item) onDropItem(item, dropFrame(e) ?? 0)
      else onDropFiles(droppedFiles(e.dataTransfer), dropFrame(e))
    },
  }
  const dropping = dropAt === null ? '' : 'dropping'

  if (!sequence) {
    return <section className={`timeline ${dropping}`} style={{ height: 60 }} aria-label="Timeline" {...dropTarget}><div className="empty">Create a Short to edit it on the timeline.</div></section>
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

  /** Thumbnails or waveform of the part that is in view. `left` is where the clip is drawn. */
  const strip = (track: Track, clip: Clip, left: number, scale: number) => connected && assets[clip.assetId] && (
    <ClipStrip clip={clip} fps={sequence.fps} asset={assets[clip.assetId]!} audio={track.kind === 'audio'} scale={scale} height={laneHeight(track) - 6}
      from={Math.max(0, view.left - OVERSCAN - left)} to={Math.min(clip.durationFrames * scale, view.left + view.width + OVERSCAN - left)} />
  )

  return (
    <section className={`timeline ${tool} ${dropping}`} style={{ height }} aria-label="Timeline" {...dropTarget}>
      <div className="grip" onPointerDown={resize} />
      <div className="tools">
        <button className="icon" aria-pressed={tool === 'move'} title="Move tool: select, move and trim clips (A)" onClick={() => useStore.setState({ tool: 'move' })}><MousePointer2 size={14} /></button>
        <button className="icon" aria-pressed={tool === 'slide'} title="Slide tool: drag a clip between its neighbours, which get longer and shorter to make room (U)" onClick={() => useStore.setState({ tool: 'slide' })}><ArrowLeftRight size={14} /></button>
        <button className="icon" aria-pressed={tool === 'blade'} title="Blade tool: click a clip to cut it there (B)" onClick={() => useStore.setState({ tool: 'blade' })}><Slice size={14} /></button>
        <button title="Split at the playhead (X)" onClick={() => edit((q) => splitClips(q, playhead.frame, selection))}><Scissors size={14} /> Split</button>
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
        <button className="icon" title="Zoom out (− or Alt+scroll)" onClick={() => zoomBy(1 / 1.5)}><ZoomOut size={14} /></button>
        <input type="range" aria-label="Timeline zoom" min={0} max={1} step={0.01}
          value={Math.log(scale / fitScale) / Math.log(Math.max(1.01, MAX_SCALE / fitScale))}
          onChange={(e) => zoomBy((fitScale * (MAX_SCALE / fitScale) ** Number(e.target.value)) / scale)} />
        <button className="icon" title="Zoom in (+ or Alt+scroll)" onClick={() => zoomBy(1.5)}><ZoomIn size={14} /></button>
        <button className="icon" title="Fit the whole Short (F)" onClick={() => timelineView.fit()}><Maximize2 size={14} /></button>
      </div>
      <div className="body">
        <div className="heads" onWheel={(e) => { if (!e.ctrlKey && !e.altKey) scroll.current!.scrollTop += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 33 : 1) }}>
          <div className="corner" />
          <div className="rows" ref={heads}>{tracks.map((t) => <TrackHead key={t.id} track={t} />)}</div>
        </div>
        <div className="scroll" ref={scroll}>
          <div className="content" style={{ width: duration * scale + END_SPACE }}
            onPointerDownCapture={cutWithBlade} onPointerMove={showBlade} onPointerLeave={() => { if (blade.current) blade.current.style.visibility = 'hidden' }}
            onPointerDown={(e) => { if (e.button === 0 && !(e.target as HTMLElement).closest('.ruler')) useStore.setState({ selection: [] }) }}>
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
                {ghosts?.items.filter((g) => g.trackId === track.id).map(({ clip }) => {
                  const left = clip.startFrame * ghosts.scale + ghosts.offset
                  return (
                    <div key={`${ghosts.batch}${clip.id}${clip.startFrame}`} aria-hidden className={`clip ghost ${track.kind} ${clip.role} ${clip.content?.type ?? ''}`}
                      style={{ left, width: Math.max(2, clip.durationFrames * ghosts.scale) }} onAnimationEnd={() => setGhosts((g) => (g === ghosts ? null : g))}>
                      {strip(track, clip, left, ghosts.scale)}
                    </div>
                  )
                })}
                {lifted?.places.filter((p) => p.trackId === track.id).map(({ clip }) => (
                  <div key={`landing ${clip.id}`} aria-hidden className="landing" style={{ left: clip.startFrame * scale, width: Math.max(2, clip.durationFrames * scale) }} />
                ))}
                {track.clips.filter((c) => lifted?.ids.has(c.id) || (clipEnd(c) * scale >= view.left - OVERSCAN && c.startFrame * scale <= view.left + view.width + OVERSCAN)).map((clip) => (
                  <div key={clip.id} data-clip={clip.id} className={`clip ${track.kind} ${clip.role} ${clip.content?.type ?? ''} ${selection.includes(clip.id) ? 'selected' : ''} ${lifted?.ids.has(clip.id) ? 'lifted' : ''}`}
                    role="button" aria-label={`${track.name} clip at ${formatTime(framesToUs(clip.startFrame, sequence.fps))}`}
                    style={{ left: clip.startFrame * scale, width: Math.max(2, clip.durationFrames * scale) }}
                    onContextMenu={(e) => {
                      focusMonitor('program')
                      if (!selection.includes(clip.id)) useStore.setState({ selection: [clip.id, ...[...withGrouped(sequence, [clip.id])].filter((id) => id !== clip.id)] })
                      openMenu(e, clipMenu(clip.id))
                    }}
                    onPointerDown={(e) => startDrag(e, 'move', clip.id)} onPointerMove={onDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
                    {strip(track, clip, clip.startFrame * scale, scale)}
                    {track.kind === 'audio' && (
                      <VolumeLine clip={clip} sequence={stored!} locked={!!track.locked} scale={scale} height={laneHeight(track) - 7}
                        from={Math.max(0, view.left - OVERSCAN - clip.startFrame * scale)} to={Math.min(clip.durationFrames * scale, view.left + view.width + OVERSCAN - clip.startFrame * scale)}
                        onDraft={(next) => setDraft(next && { before: stored!, next })} />
                    )}
                    <span className="label">{clipLabel(clip, library) ?? `${(clip.durationFrames / fps).toFixed(1)} s${speedLabel(clip)}`}</span>
                    {Object.values(clip.keys ?? {}).flat().map((k, i) => k.frame >= 0 && k.frame < clip.durationFrames && <b key={i} className="keymark" style={{ left: k.frame * scale }} />)}
                    <i className="edge start" onPointerDown={(e) => startDrag(e, 'start', clip.id)} />
                    <i className="edge end" onPointerDown={(e) => startDrag(e, 'end', clip.id)} />
                  </div>
                ))}
              </div>
            ))}
            {dropAt !== null && <div className="dropline" style={{ left: dropAt * scale }}><span>Add here</span></div>}
            {snapped !== null && <div className="snapline" style={{ left: snapped * scale }} />}
            <div className="bladeline" ref={blade} />
            <div className="playhead" ref={line} />
          </div>
        </div>
      </div>
    </section>
  )
}

function speedLabel(clip: Clip): string {
  const speed = clipSpeed(clip)
  if (speed === 0) return ' · frozen'
  return `${clip.curve ? ' · speed curve' : Math.abs(speed) !== 1 ? ` · ${Math.abs(speed)}×` : ''}${speed < 0 ? ' · backwards' : ''}`
}

function clipLabel(clip: Clip, library: LibraryItem[]): string | null {
  const c = clip.content
  switch (c?.type) {
    case 'text': return c.text
    case 'image': return library.find((i) => i.id === c.itemId)?.name ?? 'Image'
    case 'sound': return getSound(c.soundId)?.name ?? library.find((i) => i.id === c.soundId)?.name ?? 'Sound'
    case 'effect': return getEffect(c.effect)?.name ?? 'Effect'
    case 'layout': return getLayout(c.layout).name
    case 'compound': return c.name
    default: return null
  }
}

function TrackHead({ track }: { track: Track }) {
  const { edit } = useStore.getState()
  /** Where the menu opens: upwards, because the timeline is near the bottom of the window. */
  const [open, setOpen] = useState<{ left: number; bottom: number } | null>(null)
  const show = (el: Element) => { const box = el.getBoundingClientRect(); setOpen({ left: box.left + 90, bottom: innerHeight - box.bottom }) }
  const sound = track.kind === 'audio'
  const Icon = sound ? (track.disabled ? VolumeX : Volume2) : track.disabled ? EyeOff : Eye
  const action = sound ? (track.disabled ? 'Unmute' : 'Mute') : track.disabled ? 'Show' : 'Hide'
  const run = (change: (q: Sequence) => Sequence) => { setOpen(null); edit(change) }
  return (
    <div className={`head ${track.disabled ? 'off' : ''}`} style={{ height: laneHeight(track) }} onContextMenu={(e) => { e.preventDefault(); show(e.currentTarget) }}>
      <span>{track.name}</span>
      {track.locked && <button className="icon" title={`Unlock ${track.name}`} onClick={() => edit((q) => updateTrack(q, track.id, { locked: false }))}><Lock size={12} /></button>}
      <button className="icon" title={`${action} ${track.name}`} onClick={() => edit((q) => toggleTrack(q, track.id))}><Icon size={14} /></button>
      <button className="icon menu" title={`More for ${track.name}`} onClick={(e) => (open ? setOpen(null) : show(e.currentTarget.closest('.head')!))}><MoreVertical size={12} /></button>
      {open && (
        <div className="popup" style={open} onPointerLeave={() => setOpen(null)}>
          <button onClick={() => { const name = prompt('Track name', track.name)?.trim(); if (name) run((q) => updateTrack(q, track.id, { name })); else setOpen(null) }}>Rename</button>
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

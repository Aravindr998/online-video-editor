import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import {
  clipPixels, gameplayAt, getFraming, MAX_ZOOM, panFraming, setFraming, zoomFraming,
  type Asset, type Clip, type Framing, type Sequence,
} from '@editor/core'
import useStore from '../store.ts'
import { playhead } from './transport.tsx'

const subscribe = (listener: () => void) => {
  playhead.listeners.add(listener)
  return () => { playhead.listeners.delete(listener) }
}

/** The gameplay clip under the playhead. Renders again only when that clip changes. */
export function useGameplayClip(sequence: Sequence | null) {
  return useSyncExternalStore(subscribe, () => (sequence ? gameplayAt(sequence, playhead.frame) : null))
}

interface Props { sequence: Sequence; asset: Asset; clip: Clip; onlyThis: boolean }

/** Lies over the gameplay in the program monitor: drag to move it, pinch or Ctrl/Cmd+scroll to zoom. */
export function FramingOverlay({ sequence, asset, clip, onlyThis }: Props) {
  const area = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number; before: Sequence; clip: Clip; moved: boolean } | null>(null)
  const [dragging, setDragging] = useState(false)
  const latest = useRef({ sequence, asset, clip, onlyThis })
  latest.current = { sequence, asset, clip, onlyThis }

  useEffect(() => {
    const el = area.current!
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault() // Needs a non-passive listener, or the whole page would zoom.
      if (drag.current) return
      const { asset, clip, onlyThis } = latest.current
      const box = el.getBoundingClientRect()
      const at = { x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height }
      useStore.getState().edit((q) => {
        const now = q.tracks.flatMap((t) => t.clips).find((c) => c.id === clip.id) ?? clip
        const zoom = getFraming(now, asset, q).zoom * Math.exp(-e.deltaY / 200)
        return setFraming(q, zoomFraming(now, asset, q, zoom, at), onlyThis ? clip.id : undefined)
      }, 'framing')
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, before: sequence, clip, moved: false }
  }
  const onMove = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 3) return // A click, not a drag.
    d.moved = true
    setDragging(true)
    const scale = clipPixels(d.clip, d.before).w / area.current!.getBoundingClientRect().width
    const framing = panFraming(d.clip, asset, d.before, dx * scale, dy * scale)
    useStore.getState().previewEdit(setFraming(d.before, framing, onlyThis ? d.clip.id : undefined))
  }
  const onEnd = (e: PointerEvent) => {
    const d = drag.current
    drag.current = null
    setDragging(false)
    if (!d?.moved) return
    if (e.type === 'pointercancel') useStore.getState().previewEdit(d.before)
    else useStore.getState().commitEdit(d.before)
  }

  const { x, y, w, h } = clip.region
  return (
    <div className="canvas-box" style={{ '--ratio': sequence.width / sequence.height } as React.CSSProperties}>
      <div ref={area} className={`framing-area ${dragging ? 'dragging' : ''}`} aria-label="Gameplay position"
        title="Drag to move the gameplay. Pinch or Ctrl/Cmd+scroll to zoom."
        style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onEnd} onPointerCancel={onEnd} />
    </div>
  )
}

export function FramingBar({ sequence, asset, clip, onlyThis, setOnlyThis }: Omit<Props, 'clip'> & { clip: Clip | null; setOnlyThis: (on: boolean) => void }) {
  const zoom = clip ? getFraming(clip, asset, sequence).zoom : 1
  const several = sequence.tracks.some((t) => t.clips.filter((c) => t.kind === 'video' && c.role !== 'facecam').length > 1)
  const apply = (framing: Framing | null, key?: string) =>
    useStore.getState().edit((q) => setFraming(q, framing, onlyThis ? clip!.id : undefined), key)
  return (
    <div className="framing-bar">
      <span className="dim">Gameplay zoom</span>
      <input type="range" aria-label="Gameplay zoom" min={1} max={MAX_ZOOM} step={0.01} value={zoom} disabled={!clip}
        onChange={(e) => apply(zoomFraming(clip!, asset, sequence, Number(e.target.value)), 'framing')} />
      <span className="clock">{Math.round(zoom * 100)}%</span>
      {several && (
        <button aria-pressed={onlyThis} title="When off, moving and zooming changes every gameplay clip in this Short"
          onClick={() => setOnlyThis(!onlyThis)}>This clip only</button>
      )}
      <button className="icon" title="Centre the gameplay" disabled={!clip?.framing} onClick={() => apply(null)}><RotateCcw size={14} /></button>
    </div>
  )
}

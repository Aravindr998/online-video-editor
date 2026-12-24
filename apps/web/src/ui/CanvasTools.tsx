import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { divider, setDivider, updateClips, type Clip, type Sequence } from '@editor/core'
import { measureText } from '@editor/renderer'
import { loadFonts } from '../engine/fonts.ts'
import { textsOf } from '../engine/visuals.ts'
import useStore, { useClip } from '../store.ts'
import { usePlayhead } from './controls.tsx'

const SNAP = 0.012

/** Things to drag on the picture: the line between layers, and the selected text, image or extra footage. */
export function CanvasTools({ sequence }: { sequence: Sequence }) {
  const box = useRef<HTMLDivElement>(null)
  const clip = useClip()
  const safe = useStore((s) => s.view.safeAreas)
  const line = divider(sequence)
  const showing = usePlayhead((f) => !!clip && clip.startFrame <= f && f < clip.startFrame + clip.durationFrames)
  const free = clip && showing && (clip.content?.type === 'text' || clip.content?.type === 'image' || clip.role === 'broll') ? clip : null
  const [guides, setGuides] = useState<{ x: boolean; y: boolean }>({ x: false, y: false })

  /** Follows a drag, in fractions of the canvas, and records it as one undo step. */
  const follow = (e: PointerEvent, change: (before: Sequence, dx: number, dy: number, size: DOMRect) => Sequence) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const target = e.currentTarget as HTMLElement
    const size = box.current!.getBoundingClientRect()
    const before = sequence
    target.setPointerCapture(e.pointerId)
    const move = (m: globalThis.PointerEvent) => useStore.getState().previewEdit(change(before, (m.clientX - e.clientX) / size.width, (m.clientY - e.clientY) / size.height, size))
    const end = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', end)
      target.removeEventListener('pointercancel', end)
      setGuides({ x: false, y: false })
      useStore.getState().commitEdit(before)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', end)
    target.addEventListener('pointercancel', end)
  }

  return (
    <div ref={box} className="canvas-box tools-box" style={{ '--ratio': sequence.width / sequence.height } as React.CSSProperties}>
      {line && <div className="divider" title="Drag to share the space between facecam and gameplay" style={{ top: `${line.y * 100}%` }} onPointerDown={(e) => follow(e, (q, _, dy) => setDivider(q, line.y + dy))} />}
      {free && <FreeBox clip={free} sequence={sequence} onMove={(e) => follow(e, (q, dx, dy) => {
        const r = free.region
        let x = r.x + dx
        let y = r.y + dy
        const [cx, cy] = [Math.abs(x + r.w / 2 - 0.5) < SNAP, Math.abs(y + r.h / 2 - 0.5) < SNAP]
        if (cx) x = 0.5 - r.w / 2
        if (cy) y = 0.5 - r.h / 2
        setGuides({ x: cx, y: cy })
        return updateClips(q, [free.id], (c) => ({ ...c, region: { ...r, x, y } }))
      })} onResize={(e) => follow(e, (q, dx) => {
        const factor = Math.max(0.1, 1 + (dx * 2) / Math.max(0.05, shownWidth(free, sequence)))
        return updateClips(q, [free.id], (c) => {
          if (c.content?.type === 'text' && free.content?.type === 'text') {
            const size = Math.round(Math.min(400, Math.max(16, free.content.style.size * factor)))
            return { ...c, content: { ...c.content, style: { ...c.content.style, size } } }
          }
          const r = free.region
          const [w, h] = [r.w * factor, r.h * factor]
          return { ...c, region: { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h } }
        })
      })} />}
      {guides.x && <i className="guide v" />}
      {guides.y && <i className="guide h" />}
      {safe && <div className="safe" title="YouTube Shorts, Reels and TikTok cover the shaded parts"><i className="top" /><i className="bottom" /><i className="right" /></div>}
    </div>
  )
}

const textSize = (clip: Clip, sequence: Sequence) => {
  const c = clip.content
  if (c?.type !== 'text') return null
  const { width, height } = measureText({
    style: c.style, mode: 'plain', maxWidth: clip.region.w * sequence.width,
    words: c.text.split(/(?<=\n)|[^\S\n]+/).filter(Boolean).map((text) => ({ text, state: 'normal' })),
  })
  return { w: width / sequence.width, h: height / sequence.height }
}
const shownWidth = (clip: Clip, sequence: Sequence) => textSize(clip, sequence)?.w ?? clip.region.w

function FreeBox({ clip, sequence, onMove, onResize }: { clip: Clip; sequence: Sequence; onMove: (e: PointerEvent) => void; onResize: (e: PointerEvent) => void }) {
  const [fonts, setFonts] = useState(0)
  useEffect(() => { void loadFonts(textsOf(sequence)).then((added) => { if (added) setFonts((n) => n + 1) }) }, [sequence])
  const size = useMemo(() => textSize(clip, sequence), [clip, sequence, fonts])
  const r = clip.region
  const [w, h] = [size?.w ?? r.w, size?.h ?? r.h]
  const scale = clip.look?.scale ?? 1
  return (
    <div className="free" title="Drag to move" onPointerDown={onMove}
      style={{ left: `${(r.x + r.w / 2 - w / 2) * 100}%`, top: `${(r.y + r.h / 2 - h / 2) * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`, transform: `rotate(${clip.look?.rotation ?? 0}deg) scale(${scale})` }}>
      <i title="Drag to resize" onPointerDown={onResize} />
    </div>
  )
}

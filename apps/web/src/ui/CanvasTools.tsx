import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { changeFacecam, divider, floatingFacecam, keyed, placeFacecam, resizeBox, setDivider, setKey, shownBox, updateClips, type Clip, type Sequence } from '@editor/core'
import { measureText } from '@editor/renderer'
import { loadFonts } from '../engine/fonts.ts'
import { textsOf } from '../engine/visuals.ts'
import useStore, { useClip } from '../store.ts'
import { usePlayhead } from './controls.tsx'
import { MaskTools } from './MaskTools.tsx'
import { playhead } from './transport.tsx'

const SNAP = 0.012

/** The box as it is drawn, following keyframes. */
const useShown = (clip: Clip, sequence: Sequence) => JSON.parse(usePlayhead((f) => JSON.stringify(shownBox(clip, sequence, f)))) as ReturnType<typeof shownBox>
/** Turns a clip, in a keyframe if its rotation has any. */
const turned = (clip: Clip, rotation: number): Clip => (clip.keys?.rotation?.length
  ? setKey(clip, 'rotation', Math.max(0, Math.min(clip.durationFrames - 1, playhead.frame - clip.startFrame)), rotation) : { ...clip, look: { ...clip.look, rotation } })

/** Things to drag on the picture: the line between layers, and the selected text, image or extra footage. */
export function CanvasTools({ sequence }: { sequence: Sequence }) {
  const box = useRef<HTMLDivElement>(null)
  const clip = useClip()
  const safe = useStore((s) => (s.view.safeAreas ? s.view.safe : null))
  const masking = useStore((s) => s.masking)
  const isShowing = usePlayhead((f) => !!clip && clip.startFrame <= f && f < clip.startFrame + clip.durationFrames)
  const masked = clip && isShowing && masking?.clipId === clip.id ? clip : null
  const line = divider(sequence)
  const free = clip && isShowing && !masked && (clip.content?.type === 'text' || clip.content?.type === 'image' || clip.role === 'broll') ? clip : null
  const cam = usePlayhead((f) => floatingFacecam(sequence, f))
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

  /** Turning follows the pointer around the middle of the box. It catches on straight angles, and with Shift on every 15°. */
  const turn = (e: PointerEvent, of: Clip, whole: boolean) => {
    const canvas = box.current!.getBoundingClientRect()
    const shown = shownBox(of, sequence, playhead.frame)
    const middle = { x: canvas.left + ((shown.box.x + shown.box.w / 2) / sequence.width) * canvas.width, y: canvas.top + ((shown.box.y + shown.box.h / 2) / sequence.height) * canvas.height }
    const angle = (x: number, y: number) => (Math.atan2(y - middle.y, x - middle.x) * 180) / Math.PI
    const start = angle(e.clientX, e.clientY)
    let shift = e.shiftKey
    const onKey = (k: globalThis.PointerEvent) => { shift = k.shiftKey }
    addEventListener('pointermove', onKey, true)
    addEventListener('pointerup', () => removeEventListener('pointermove', onKey, true), { once: true })
    follow(e, (q, dx, dy, size) => {
      let to = shown.rotation + angle(e.clientX + dx * size.width, e.clientY + dy * size.height) - start
      to = ((((to + 180) % 360) + 360) % 360) - 180
      const nearest = Math.round(to / 90) * 90
      to = shift ? Math.round(to / 15) * 15 : Math.abs(to - nearest) < 3 ? nearest : Math.round(to)
      return whole ? changeFacecam(q, of, (c) => turned(c, to)) : updateClips(q, [of.id], (c) => turned(c, to))
    })
  }

  return (
    <div ref={box} className="canvas-box tools-box" style={{ '--ratio': sequence.width / sequence.height } as React.CSSProperties}>
      {line && <div className="divider" title={line.floating ? 'Drag to move the edge of the gameplay' : 'Drag to share the space between facecam and gameplay'} style={{ top: `${line.y * 100}%` }} onPointerDown={(e) => follow(e, (q, _, dy) => setDivider(q, line.y + dy))} />}
      {cam && !masked && <CamBox clip={cam} sequence={sequence} onTurn={(e) => turn(e, cam, true)} onMove={(e) => follow(e, (q, dx, dy) => {
        const r = cam.region
        // Its middle stays on the canvas, so it can't get lost.
        let cx = Math.min(1, Math.max(0, r.x + r.w / 2 + dx))
        const cy = Math.min(1, Math.max(0, r.y + r.h / 2 + dy))
        const middle = Math.abs(cx - 0.5) < SNAP
        if (middle) cx = 0.5
        setGuides({ x: middle, y: false })
        return placeFacecam(q, cam, { ...r, x: cx - r.w / 2, y: cy - r.h / 2 })
      })} onResize={(e, side, scale, rotation) => follow(e, (q, dx, dy) =>
        placeFacecam(q, cam, resizeBox(cam.region, side, dx * q.width, dy * q.height, q, scale, rotation)))} />}
      {masked && <MaskTools clip={masked} sequence={sequence} drawing={masking!.drawing} />}
      {free && <FreeBox clip={free} sequence={sequence} onTurn={(e) => turn(e, free, false)} onMove={(e) => follow(e, (q, dx, dy) => {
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
      {safe && <div className="safe" title="YouTube Shorts, Reels and TikTok cover the shaded parts"><i className="top" style={{ height: `${safe.top * 100}%` }} /><i className="bottom" style={{ height: `${safe.bottom * 100}%` }} /><i className="right" style={{ width: `${safe.right * 100}%`, bottom: `${safe.bottom * 100}%` }} /></div>}
    </div>
  )
}

const SIDES: Record<string, [number, number]> = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] }

/** Around a floating facecam. No need to select it first. */
function CamBox({ clip, sequence, onMove, onResize, onTurn }: {
  clip: Clip; sequence: Sequence; onMove: (e: PointerEvent) => void; onResize: (e: PointerEvent, side: [number, number], scale: [number, number], rotation: number) => void
  onTurn: (e: PointerEvent) => void
}) {
  const { box, rotation } = useShown(clip, sequence)
  const r = clip.region
  const scale: [number, number] = [box.w / (r.w * sequence.width), box.h / (r.h * sequence.height)]
  // A circle only has corners to drag, so it stays round.
  const round = (clip.look?.radius ?? 0) >= 0.5 && Math.abs(r.w * sequence.width - r.h * sequence.height) < 2
  return (
    <div className="free cam-box" title="Drag to move the facecam. Drag a corner or side to resize it." aria-label="Facecam box" onPointerDown={onMove}
      style={{ ...percentBox(box, sequence), transform: `rotate(${rotation}deg)` }}>
      <b className="rotate" title="Drag to turn. Hold Shift for steps of 15°." onPointerDown={onTurn} />
      {Object.entries(SIDES).filter(([, s]) => !round || (s[0] && s[1])).map(([name, side]) => <i key={name} className={name} onPointerDown={(e) => onResize(e, side, scale, rotation)} />)}
    </div>
  )
}

const percentBox = (box: { x: number; y: number; w: number; h: number }, { width, height }: Sequence) =>
  ({ left: `${(box.x / width) * 100}%`, top: `${(box.y / height) * 100}%`, width: `${(box.w / width) * 100}%`, height: `${(box.h / height) * 100}%` })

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

function FreeBox({ clip, sequence, onMove, onResize, onTurn }: { clip: Clip; sequence: Sequence; onMove: (e: PointerEvent) => void; onResize: (e: PointerEvent) => void; onTurn: (e: PointerEvent) => void }) {
  const [fonts, setFonts] = useState(0)
  useEffect(() => { void loadFonts(textsOf(sequence)).then((added) => { if (added) setFonts((n) => n + 1) }) }, [sequence])
  const size = useMemo(() => textSize(clip, sequence), [clip, sequence, fonts])
  const { box: whole, rotation } = useShown(clip, sequence)
  // The box of text is only the width it may take. What is seen follows from its words.
  const [w, h] = size ? [(size.w / clip.region.w) * whole.w, (size.h / clip.region.h) * whole.h] : [whole.w, whole.h]
  return (
    <div className="free" title="Drag to move" onPointerDown={onMove}
      style={{ ...percentBox({ x: whole.x + (whole.w - w) / 2, y: whole.y + (whole.h - h) / 2, w, h }, sequence), transform: `rotate(${rotation}deg)` }}>
      <b className="rotate" title="Drag to turn. Hold Shift for steps of 15°." onPointerDown={onTurn} />
      <i title="Drag to resize" onPointerDown={onResize} />
    </div>
  )
}

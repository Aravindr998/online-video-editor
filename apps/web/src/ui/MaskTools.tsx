import { useRef, useState, type PointerEvent } from 'react'
import { drawnMask, maskOutline, shownBox, type Clip, type Mask, type Sequence } from '@editor/core'
import useStore from '../store.ts'
import { usePlayhead } from './controls.tsx'

type Point = { x: number; y: number }
const near = (a: Mask | undefined, b: Mask | undefined) => JSON.stringify(a) === JSON.stringify(b)

/** Gives a mask to a clip and to every other clip of its track that had the same one, so cuts stay alike. */
export const setMask = (sequence: Sequence, clip: Clip, mask: Mask | undefined, whole = true): Sequence => ({
  ...sequence,
  tracks: sequence.tracks.map((t) => (!t.clips.some((c) => c.id === clip.id) ? t : {
    ...t, clips: t.clips.map((c) => {
      if (c.id !== clip.id && !(whole && !c.content && !clip.content && near(c.mask, clip.mask))) return c
      const { mask: _, ...rest } = c
      return mask ? { ...rest, mask } : rest
    }),
  })),
})

/** The shape of a mask on the picture: drag its points, click a line to add one, or draw a new shape by hand. */
export function MaskTools({ clip, sequence, drawing }: { clip: Clip; sequence: Sequence; drawing: boolean }) {
  const area = useRef<HTMLDivElement>(null)
  const [stroke, setStroke] = useState<Point[] | null>(null)
  const { box, rotation } = JSON.parse(usePlayhead((f) => JSON.stringify(shownBox(clip, sequence, f)))) as ReturnType<typeof shownBox>
  const { edit, previewEdit, commitEdit } = useStore.getState()
  const mask = clip.mask

  /** A place on the screen as a share of the clip's box, which may be turned. */
  const place = (e: { clientX: number; clientY: number }): Point => {
    const canvas = area.current!.parentElement!.getBoundingClientRect()
    const scale = sequence.width / canvas.width
    const [dx, dy] = [(e.clientX - canvas.left) * scale - box.x - box.w / 2, (e.clientY - canvas.top) * scale - box.y - box.h / 2]
    const a = (-rotation * Math.PI) / 180
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    return { x: clamp((dx * Math.cos(a) - dy * Math.sin(a)) / box.w + 0.5), y: clamp((dx * Math.sin(a) + dy * Math.cos(a)) / box.h + 0.5) }
  }
  const follow = (e: PointerEvent, move: (p: Point) => void, end: () => void) => {
    e.preventDefault()
    e.stopPropagation()
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    const onMove = (m: globalThis.PointerEvent) => move(place(m))
    const onEnd = () => {
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', onEnd)
      target.removeEventListener('pointercancel', onEnd)
      end()
    }
    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', onEnd)
    target.addEventListener('pointercancel', onEnd)
  }
  const draw = (e: PointerEvent) => {
    if (e.button !== 0) return
    const line = [place(e)]
    follow(e, (p) => { line.push(p); setStroke([...line]) }, () => {
      setStroke(null)
      const points = drawnMask(line)
      const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)]
      if (points.length < 3 || Math.max(...xs) - Math.min(...xs) < 0.02 || Math.max(...ys) - Math.min(...ys) < 0.02) return // A stray click.
      edit((q) => setMask(q, clip, { feather: 0, ...mask, points, smooth: true }))
      useStore.setState({ masking: { clipId: clip.id, drawing: false } })
    })
  }
  const drag = (e: PointerEvent, change: (p: Point) => Point[]) => {
    if (e.button !== 0) return
    const before = sequence
    follow(e, (p) => previewEdit(setMask(before, clip, { ...mask!, points: change(p) })), () => commitEdit(before))
  }
  const outline = stroke ? stroke.flatMap((p) => [p.x, p.y]) : mask ? maskOutline(mask) : []
  const path = Array.from({ length: outline.length / 2 }, (_, i) => `${i ? 'L' : 'M'}${outline[i * 2]} ${outline[i * 2 + 1]}`).join('') + (stroke ? '' : 'Z')
  return (
    <div ref={area} className={`mask-area ${drawing ? 'drawing' : ''}`} aria-label="Mask" title={drawing ? 'Draw around what should stay' : undefined} onPointerDown={drawing ? draw : undefined}
      style={{ left: `${(box.x / sequence.width) * 100}%`, top: `${(box.y / sequence.height) * 100}%`, width: `${(box.w / sequence.width) * 100}%`, height: `${(box.h / sequence.height) * 100}%`, transform: `rotate(${rotation}deg)` }}>
      <svg viewBox="0 0 1 1" preserveAspectRatio="none">
        {!!outline.length && <path d={path} />}
        {!drawing && mask && <path className="grab" d={path} onPointerDown={(e) => {
          // Adds a point to the side that was clicked, and starts dragging it.
          const p = place(e)
          const { points } = mask
          const away = (i: number) => {
            const [a, b] = [points[i]!, points[(i + 1) % points.length]!]
            const [ex, ey] = [b.x - a.x, b.y - a.y]
            const t = Math.min(1, Math.max(0, ((p.x - a.x) * ex + (p.y - a.y) * ey) / Math.max(1e-9, ex * ex + ey * ey)))
            return Math.hypot(a.x + ex * t - p.x, a.y + ey * t - p.y)
          }
          const side = points.reduce((best, _, i) => (away(i) < away(best) ? i : best), 0)
          previewEdit(setMask(sequence, clip, { ...mask, points: points.toSpliced(side + 1, 0, p) }))
          drag(e, (to) => points.toSpliced(side + 1, 0, to))
        }} />}
      </svg>
      {!drawing && !stroke && mask?.points.map((p, i) => (
        <i key={i} style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }} title="Drag to move. Double-click to remove."
          onPointerDown={(e) => drag(e, (to) => mask.points.map((o, n) => (n === i ? to : o)))}
          onDoubleClick={() => mask.points.length > 3 && edit((q) => setMask(q, clip, { ...mask, points: mask.points.filter((_, n) => n !== i) }))} />
      ))}
    </div>
  )
}

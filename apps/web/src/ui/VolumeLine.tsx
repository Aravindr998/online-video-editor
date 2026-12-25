import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { allClips, changeVolume, heightToVolume, keyed, toDecibels, volumeToHeight, withLinked, type Clip, type Sequence } from '@editor/core'
import useStore from '../store.ts'
import { focusMonitor } from './transport.tsx'

/** Pixels the pointer must travel before a click becomes a drag. */
const THRESHOLD = 2
/** Pixels around 100% in which the line stays there. */
const SNAP = 1.5
/** Space above and below, so the line stays visible at both ends. */
const PAD = 2

interface Props {
  clip: Clip
  /** The Short as saved, without the change in progress. */
  sequence: Sequence
  locked: boolean; scale: number; height: number
  /** The part of the clip to draw, in pixels from its start. */
  from: number; to: number
  /** Shows a change in progress on the timeline, or null when it has ended. */
  onDraft(next: Sequence | null): void
}

const decibels = (volume: number) => {
  const db = toDecibels(volume)
  return `${db > 0.05 ? '+' : db < -0.05 ? '−' : ''}${db === -Infinity ? '∞' : Math.abs(db).toFixed(1)} dB`
}

/** The line across a sound clip that sets its volume: drag it up or down, or double-click for 100%. */
export function VolumeLine({ clip, sequence, locked, scale, height, from, to, onDraft }: Props) {
  const drag = useRef<{ before: Sequence; next: Sequence; ids: string[]; volume: number; height: number; y: number; moved: boolean } | null>(null)
  /** Volume under the pointer, and where to show it. */
  const [shown, setShown] = useState<{ x: number; volume: number } | null>(null)
  const draft = useRef(onDraft)
  draft.current = onDraft
  useEffect(() => () => { if (drag.current) draft.current(null) }, [])

  const room = height - 2 * PAD
  const yOf = (volume: number) => PAD + (1 - Math.min(1, volumeToHeight(volume))) * room
  const volumeAt = (x: number) => keyed(clip, 'volume', x / scale, clip.volume ?? 1)

  const start = (e: PointerEvent<SVGPathElement>) => {
    // Shift+click selects several clips and Alt+drag slips, here as anywhere on a clip.
    if (e.button !== 0 || e.shiftKey || e.altKey || locked) return
    e.stopPropagation()
    focusMonitor('program')
    const { selection } = useStore.getState()
    const chosen = selection.includes(clip.id) ? selection : [...withLinked(sequence, [clip.id])]
    useStore.setState({ selection: [clip.id, ...chosen.filter((id) => id !== clip.id)] })
    const x = from + e.clientX - e.currentTarget.ownerSVGElement!.getBoundingClientRect().left
    const volume = volumeAt(x)
    drag.current = { before: sequence, next: sequence, ids: chosen, volume, height: volumeToHeight(volume), y: e.clientY, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
    setShown({ x, volume })
  }

  const move = (e: PointerEvent) => {
    const d = drag.current
    if (!d || (!d.moved && Math.abs(e.clientY - d.y) < THRESHOLD)) return
    d.moved = true
    d.height += ((d.y - e.clientY) / room) * (e.shiftKey ? 0.2 : 1)
    d.y = e.clientY
    // Past either end the line waits for the pointer to come back, unless the clip started above the top.
    const at = Math.min(Math.max(1, volumeToHeight(d.volume)), Math.max(0, d.height))
    const volume = !e.shiftKey && Math.abs(at - volumeToHeight(1)) * room < SNAP ? 1 : heightToVolume(at)
    d.next = changeVolume(d.before, d.ids, d.volume, volume)
    setShown((s) => s && { ...s, volume })
    draft.current(d.next)
  }

  const end = (e: PointerEvent) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    setShown(null)
    draft.current(null)
    // A shortcut may have changed the Short during the drag. That edit wins.
    if (e.type === 'pointerup') useStore.getState().edit((q) => (q === d.before ? d.next : q))
  }

  const reset = () => {
    const { edit, selection } = useStore.getState()
    edit((q) => {
      const loud = allClips(q).filter((c) => selection.includes(c.id) && !c.keys?.volume && (c.volume ?? 1) !== 1)
      return loud.reduce((s, c) => changeVolume(s, [c.id], c.volume!, 1), q)
    })
  }

  if (to <= from) return null
  const point = (x: number) => `${(x - from).toFixed(1)},${yOf(volumeAt(x)).toFixed(1)}`
  const points = [point(from)]
  if (clip.keys?.volume) for (let x = from + 3; x < to; x += 3) points.push(point(x))
  points.push(point(to))
  const path = `M${points.join('L')}`

  return (
    <>
      <svg className={`volume ${shown ? 'dragging' : ''}`} style={{ left: from }} width={to - from} height={height}>
        <path d={path} />
        <path className="grab" d={path} onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onDoubleClick={reset}>
          <title>{`${clip.keys?.volume ? 'Volume' : `Volume ${decibels(clip.volume ?? 1)}`}. Drag up or down to change it, with Shift for small steps. Double-click for 100%.`}</title>
        </path>
      </svg>
      {shown && (
        <b className="volume-value" style={{
          left: Math.max(from, Math.min(shown.x + 10, to - 66)), ...(yOf(shown.volume) > height / 2 ? { top: 1 } : { bottom: 1 }),
        }}>{decibels(shown.volume)}</b>
      )}
    </>
  )
}

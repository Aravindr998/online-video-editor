import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  curveSpeed, EASE_CURVES, ease, framesToUs, MAX_CURVE_SPEED, MIN_CURVE_SPEED, setSpeedCurve, sourceRange, SPEED_CURVES, tidyCurve, updateClips,
  type Bezier, type Clip, type Keyframe, type KeyProp, type Sequence, type SpeedPoint,
} from '@editor/core'
import useStore from '../store.ts'
import { usePlayhead } from './controls.tsx'
import { program } from './ProgramMonitor.tsx'

const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))
/** Follows a drag inside a graph. Places are 0–1 from the left and from the bottom. */
function follow(e: PointerEvent, area: HTMLElement, move: (x: number, y: number) => void, end: (moved: boolean) => void) {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const target = e.currentTarget as HTMLElement
  const box = area.getBoundingClientRect()
  let moved = false
  target.setPointerCapture(e.pointerId)
  const onMove = (m: globalThis.PointerEvent) => {
    if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 3) return
    moved = true
    move((m.clientX - box.left) / box.width, 1 - (m.clientY - box.top) / box.height)
  }
  const onEnd = () => {
    target.removeEventListener('pointermove', onMove)
    target.removeEventListener('pointerup', onEnd)
    target.removeEventListener('pointercancel', onEnd)
    end(moved)
  }
  target.addEventListener('pointermove', onMove)
  target.addEventListener('pointerup', onEnd)
  target.addEventListener('pointercancel', onEnd)
}
const line = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${(x * 100).toFixed(2)} ${(100 - y * 100).toFixed(2)}`).join('')
const at = (x: number, y: number) => ({ left: `${x * 100}%`, bottom: `${y * 100}%` })

const LIMITS: Record<KeyProp, [number, number]> = {
  x: [-2, 2], y: [-2, 2], scale: [0.02, 6], scaleX: [0.02, 6], scaleY: [0.02, 6], rotation: [-1080, 1080], opacity: [0, 1],
  zoom: [1, 4], focusX: [0, 1], focusY: [0, 1], volume: [0, 4], intensity: [0, 2],
}
/** The least height a graph shows, so a tiny change doesn't look dramatic. */
const SPAN: Partial<Record<KeyProp, number>> = { rotation: 20 }

/**
 * The values of one property over a clip. Points move in time and value. Between two points of the kind "Custom curve"
 * there are two handles, which work like those in other editors.
 */
export function KeyGraph({ clip, sequence, prop, keys, name }: { clip: Clip; sequence: Sequence; prop: KeyProp; keys: Keyframe[]; name: string }) {
  const area = useRef<HTMLDivElement>(null)
  const [chosen, setChosen] = useState(0)
  const local = usePlayhead((f) => f - clip.startFrame)
  const values = keys.map((k) => k.value)
  const [least, most] = [Math.min(...values), Math.max(...values)]
  const room = Math.max((most - least) * 0.25, (SPAN[prop] ?? 0.2) / 2)
  // While dragging, the scale stays as it was, or the point would run away from the pointer.
  const held = useRef<[number, number] | null>(null)
  const [low, high] = held.current ?? [least - room, most + room]
  const length = Math.max(1, clip.durationFrames - 1)
  const toY = (v: number) => (v - low) / (high - low)
  const index = Math.min(chosen, keys.length - 1)
  const key = keys[index]!
  const next = keys[index + 1]

  const drag = (e: PointerEvent, change: (x: number, y: number) => Keyframe[]) => {
    const before = sequence
    const { previewEdit, commitEdit } = useStore.getState()
    held.current = [low, high]
    follow(e, area.current!, (x, y) => previewEdit(updateClips(before, [clip.id], (c) => ({ ...c, keys: { ...c.keys, [prop]: change(x, y) } }))), (moved) => {
      held.current = null
      if (moved) commitEdit(before)
    })
  }
  const movePoint = (e: PointerEvent, i: number) => {
    setChosen(i)
    drag(e, (x, y) => keys.map((k, n) => (n !== i ? k : {
      ...k, value: clamp(low + clamp(y, 0, 1) * (high - low), ...LIMITS[prop]),
      frame: clamp(Math.round(x * length), (keys[i - 1]?.frame ?? -1) + 1, (keys[i + 1]?.frame ?? length + 1) - 1),
    })))
  }
  const curve = next && key.ease === 'bezier' ? key.curve ?? EASE_CURVES.inOut! : null
  const segment = next ? { x: key.frame / length, w: (next.frame - key.frame) / length, y: toY(key.value), h: toY(next.value) - toY(key.value) } : null
  const moveHandle = (e: PointerEvent, second: boolean) => drag(e, (x, y) => keys.map((k) => {
    if (k !== key) return k
    const to = [clamp((x - segment!.x) / segment!.w, 0, 1), Math.abs(segment!.h) < 1e-6 ? (second ? 1 : 0) : clamp((y - segment!.y) / segment!.h, -1, 2)] as const
    return { ...k, curve: (second ? [curve![0], curve![1], ...to] : [...to, curve![2], curve![3]]) as Bezier }
  }))

  const path: [number, number][] = [[0, toY(keys[0]!.value)]]
  keys.forEach((a, i) => {
    const b = keys[i + 1]
    path.push([a.frame / length, toY(a.value)])
    if (!b) return
    for (let n = 1; n <= 24; n++) path.push([(a.frame + ((b.frame - a.frame) * n) / 24) / length, toY(n === 24 ? b.value : a.value + (b.value - a.value) * ease(a.ease, n / 24, a.curve))])
  })
  path.push([1, toY(keys.at(-1)!.value)])

  return (
    <div className="graph" ref={area} aria-label={`Graph of ${name.toLowerCase()}`} title="Drag points to change time and value">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d={line(path)} />
        {curve && segment && <path className="arms" d={line([[segment.x, segment.y], [segment.x + curve[0] * segment.w, segment.y + curve[1] * segment.h]])
          + line([[segment.x + segment.w, segment.y + segment.h], [segment.x + curve[2] * segment.w, segment.y + curve[3] * segment.h]])} />}
      </svg>
      {local >= 0 && local <= length && <u style={{ left: `${(local / length) * 100}%` }} />}
      {keys.map((k, i) => <i key={i} className={i === index ? 'chosen' : ''} style={at(k.frame / length, toY(k.value))}
        onPointerDown={(e) => movePoint(e, i)} onDoubleClick={() => program.player?.seek(clip.startFrame + k.frame)} />)}
      {curve && segment && [false, true].map((second) => <i key={String(second)} className="handle" title="Drag to shape the curve"
        style={at(segment.x + curve[second ? 2 : 0] * segment.w, segment.y + curve[second ? 3 : 1] * segment.h)} onPointerDown={(e) => moveHandle(e, second)} />)}
    </div>
  )
}

const speedY = (speed: number) => Math.log(speed / MIN_CURVE_SPEED) / Math.log(MAX_CURVE_SPEED / MIN_CURVE_SPEED)
const ySpeed = (y: number) => MIN_CURVE_SPEED * (MAX_CURVE_SPEED / MIN_CURVE_SPEED) ** clamp(y, 0, 1)

/** Speed over the part of the recording that a clip shows. The Short changes on release, as its length changes too. */
export function SpeedGraph({ clip, sequence }: { clip: Clip; sequence: Sequence }) {
  const area = useRef<HTMLDivElement>(null)
  const { edit } = useStore.getState()
  const [draft, setDraft] = useState<SpeedPoint[] | null>(null)
  useEffect(() => setDraft(null), [clip.curve])
  const [from, to] = sourceRange(clip, sequence.fps)
  const points = draft ?? clip.curve ?? []
  const x = (us: number) => (us - from) / (to - from)
  const apply = (next: SpeedPoint[] | null) => edit((q) => setSpeedCurve(q, [clip.id], next))
  const preset = (id: string) => apply(SPEED_CURVES.find((c) => c.id === id)!.points.map((p) => ({ us: from + p.at * (to - from), speed: p.speed })))
  const move = (e: PointerEvent, i: number) => {
    let next = points
    follow(e, area.current!, (px, py) => {
      const least = from + (to - from) / 200
      const us = clamp(from + px * (to - from), points[i - 1] ? points[i - 1]!.us + least - from : from, points[i + 1] ? points[i + 1]!.us - least + from : to)
      // Normal speed is easy to hit.
      const speed = Math.abs(speedY(1) - py) < 0.03 ? 1 : ySpeed(py)
      setDraft(next = points.map((p, n) => (n === i ? { us, speed } : p)))
    }, (moved) => { if (moved) apply(next) })
  }
  const path: [number, number][] = Array.from({ length: 101 }, (_, i) => [i / 100, speedY(clamp(points.length ? curveSpeed(points, from + (i / 100) * (to - from)) : 1, MIN_CURVE_SPEED, MAX_CURVE_SPEED))])
  // A clip is a whole number of frames, so a point at its end can lie just outside.
  const shown = points.map((p, i) => ({ p, i })).filter(({ p }) => p.us >= from - 150_000 && p.us <= to + 150_000)
  return (
    <>
      <div className="chips">
        <button aria-pressed={!clip.curve} onClick={() => apply(null)}>Even</button>
        {SPEED_CURVES.map((c) => <button key={c.id} onClick={() => preset(c.id)}>{c.name}</button>)}
      </div>
      {!!clip.curve && (
        <>
          <div className="graph" ref={area} aria-label="Speed graph" title="Drag points up for faster. Double-click to add or remove one."
            onDoubleClick={(e) => {
              const box = area.current!.getBoundingClientRect()
              const us = from + ((e.clientX - box.left) / box.width) * (to - from)
              apply(tidyCurve([...clip.curve!, { us, speed: ySpeed(1 - (e.clientY - box.top) / box.height) }]))
            }}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path className="arms" d={line([[0, speedY(1)], [1, speedY(1)]])} /><path d={line(path)} /></svg>
            <small style={{ bottom: `${speedY(1) * 100}%` }}>1×</small>
            {shown.map(({ p, i }) => <i key={i} title={`${p.speed.toFixed(2)}×`} style={at(clamp(x(p.us), 0, 1), speedY(p.speed))} onPointerDown={(e) => move(e, i)}
              onDoubleClick={(e) => { e.stopPropagation(); apply(points.length > 1 ? points.filter((_, n) => n !== i) : null) }} />)}
          </div>
          <p className="dim">{((framesToUs(clip.durationFrames, sequence.fps)) / 1e6).toFixed(2)} s for {((to - from) / 1e6).toFixed(2)} s of the recording. Double-click to add or remove a point.</p>
        </>
      )}
    </>
  )
}

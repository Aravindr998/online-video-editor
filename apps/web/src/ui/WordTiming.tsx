import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { retimeWord, type Cue, type Word } from '@editor/core'
import { getPeaks, onStrips } from '../engine/strips.ts'
import { PEAK_CHUNK, PEAKS_PER_SECOND } from '../engine/strips-format.ts'
import useStore from '../store.ts'

const ROOM_US = 400_000

/** The words of one caption over its sound. Drag a word, or one of its edges, to where it is really said. */
export function WordTiming({ cue }: { cue: Cue }) {
  const { assetId } = cue.words[0]!
  const saved = useStore((s) => s.transcripts[assetId])!
  const connected = useStore((s) => s.connected[assetId])
  const duration = useStore((s) => s.assets[assetId]?.durationUs ?? Infinity)
  const [draft, setDraft] = useState<Word[] | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [version, redraw] = useState(0)
  // The words were changed elsewhere, so what is drawn here must follow.
  useEffect(() => setDraft(null), [saved])
  useEffect(() => onStrips(() => redraw((n) => n + 1)), [])
  const words = draft ?? saved
  const indexes = cue.words.map((w) => w.index).filter((i) => saved[i])
  // Taken from the saved words, so the scale stays put during a drag.
  const from = Math.max(0, saved[indexes[0]!]!.startUs - ROOM_US)
  const to = Math.min(duration, saved[indexes.at(-1)!]!.endUs + ROOM_US)

  useEffect(() => {
    const el = canvas.current
    if (!el || !connected) return
    const width = el.width = el.clientWidth * devicePixelRatio
    const height = el.height = el.clientHeight * devicePixelRatio
    const context = el.getContext('2d')!
    context.fillStyle = '#37715f'
    const perPixel = ((to - from) / 1e6 / width) * PEAKS_PER_SECOND
    for (let x = 0; x < width; x++) {
      const bucket = Math.floor((from / 1e6) * PEAKS_PER_SECOND + x * perPixel)
      const chunk = Math.floor(bucket / (PEAK_CHUNK * PEAKS_PER_SECOND))
      const peak = getPeaks(assetId, chunk * PEAK_CHUNK)?.[bucket - chunk * PEAK_CHUNK * PEAKS_PER_SECOND] ?? 0
      context.fillRect(x, (height * (1 - Math.min(1, peak))) / 2, 1, Math.max(1, height * Math.min(1, peak)))
    }
  }, [assetId, connected, from, to, version])

  const drag = (e: PointerEvent, index: number, part: 'start' | 'end' | 'move') => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const target = e.currentTarget as HTMLElement
    const perPixel = (to - from) / area.current!.clientWidth
    const word = saved[index]!
    let next = saved
    target.setPointerCapture(e.pointerId)
    const move = (m: globalThis.PointerEvent) => setDraft(next = retimeWord(saved, index, part, (part === 'end' ? word.endUs : word.startUs) + (m.clientX - e.clientX) * perPixel))
    const end = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', end)
      target.removeEventListener('pointercancel', end)
      if (next !== saved) useStore.getState().setWords(assetId, next)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', end)
    target.addEventListener('pointercancel', end)
  }
  const x = (us: number) => `${((us - from) / (to - from)) * 100}%`
  return (
    <div className="word-timing" ref={area} aria-label="When each word is said">
      <canvas ref={canvas} />
      {indexes.map((i) => {
        const w = words[i]!
        return (
          <div key={i} className="word" title={`${w.text}: ${(w.startUs / 1e6).toFixed(2)}–${(w.endUs / 1e6).toFixed(2)} s in the recording`} style={{ left: x(w.startUs), width: `${((w.endUs - w.startUs) / (to - from)) * 100}%` }} onPointerDown={(e) => drag(e, i, 'move')}>
            <span>{w.text}</span><i className="start" onPointerDown={(e) => drag(e, i, 'start')} /><i className="end" onPointerDown={(e) => drag(e, i, 'end')} />
          </div>
        )
      })}
    </div>
  )
}

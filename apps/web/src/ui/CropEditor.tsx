import { Check } from 'lucide-react'
import { useEffect, useRef, type PointerEvent } from 'react'
import { clampRect, getFacecamCrop, type Asset, type Rect, type Sequence } from '@editor/core'
import useStore from '../store.ts'
import { program } from './ProgramMonitor.tsx'

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
type Drag = { mode: string; startX: number; startY: number; rect: Rect }

/** Shows the whole source frame. Drag on it to draw a crop, or adjust the existing one. */
export function CropEditor({ sequence, asset }: { sequence: Sequence; asset: Asset }) {
  const crop = getFacecamCrop(sequence)!
  const { setCrop } = useStore.getState()
  const canvas = useRef<HTMLCanvasElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)

  useEffect(() => {
    const player = program.player!
    const context = canvas.current!.getContext('2d')!
    player.watchSource((frame) => {
      context.drawImage(frame, 0, 0, asset.width, asset.height)
      frame.close()
    })
    return () => player.watchSource(null)
  }, [asset])

  const point = (e: PointerEvent) => {
    const box = frame.current!.getBoundingClientRect()
    const clamp = (n: number) => Math.min(1, Math.max(0, n))
    return { x: clamp((e.clientX - box.left) / box.width), y: clamp((e.clientY - box.top) / box.height) }
  }
  const onDown = (e: PointerEvent) => {
    const { x, y } = point(e)
    drag.current = { mode: (e.target as HTMLElement).dataset.mode ?? 'draw', startX: x, startY: y, rect: crop }
    frame.current!.setPointerCapture(e.pointerId)
  }
  const onMove = (e: PointerEvent) => {
    if (!drag.current) return
    const { mode, startX, startY, rect } = drag.current
    const { x, y } = point(e)
    if (mode === 'move') return setCrop(clampRect({ ...rect, x: rect.x + x - startX, y: rect.y + y - startY }))
    if (mode === 'draw') {
      if (Math.hypot(x - startX, y - startY) < 0.01) return // A stray click shouldn't destroy the crop.
      return setCrop(clampRect({ x: Math.min(x, startX), y: Math.min(y, startY), w: Math.abs(x - startX), h: Math.abs(y - startY) }))
    }
    let [left, top, right, bottom] = [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h]
    if (mode.includes('w')) left = Math.min(x, right - 0.01)
    if (mode.includes('e')) right = Math.max(x, left + 0.01)
    if (mode.includes('n')) top = Math.min(y, bottom - 0.01)
    if (mode.includes('s')) bottom = Math.max(y, top + 0.01)
    setCrop(clampRect({ x: left, y: top, w: right - left, h: bottom - top }))
  }
  const end = () => { drag.current = null }

  const fields = [['X', 'x', asset.width], ['Y', 'y', asset.height], ['Width', 'w', asset.width], ['Height', 'h', asset.height]] as const
  const style = { left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }
  return (
    <section className="monitor focused">
      <header>Facecam crop <span className="dim">Drag around the webcam</span></header>
      <div className="stage">
        <div className="cropper" ref={frame} style={{ aspectRatio: `${asset.width} / ${asset.height}` }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={end} onPointerCancel={end}>
          <canvas ref={canvas} width={asset.width} height={asset.height} />
          <div className="crop" data-mode="move" style={style}>
            {HANDLES.map((h) => <i key={h} data-mode={h} className={h} />)}
          </div>
        </div>
      </div>
      <footer>
        {fields.map(([label, key, size]) => (
          <label key={key}>{label}
            <input type="number" value={Math.round(crop[key] * size)} min={0} max={size}
              onChange={(e) => setCrop(clampRect({ ...crop, [key]: Number(e.target.value) / size }))} />
          </label>
        ))}
        <button className="primary" onClick={() => {
          setCrop(crop) // Remember it for later Shorts even if the starting crop was right.
          useStore.setState({ croppingSequenceId: null })
        }}><Check size={14} /> Done</button>
      </footer>
    </section>
  )
}

import { useState, type CSSProperties, type PointerEvent } from 'react'

const STORED = 'panel-widths'
const USUAL = { left: 270, right: 270 }
const [LEAST, MOST] = [220, 560]
type Side = keyof typeof USUAL

/** Widths of the side panels, the same in every project. */
export function usePanelWidths() {
  const [widths, setWidths] = useState<typeof USUAL>(() => { try { return { ...USUAL, ...JSON.parse(localStorage.getItem(STORED) ?? '{}') } } catch { return USUAL } })
  const set = (side: Side, width: number) => setWidths((w) => {
    const next = { ...w, [side]: Math.round(Math.max(LEAST, Math.min(MOST, innerWidth * 0.4, width))) }
    localStorage.setItem(STORED, JSON.stringify(next))
    return next
  })
  return { widths, set, style: { '--left': `${widths.left}px`, '--right': `${widths.right}px` } as CSSProperties }
}

/** The edge of a side panel. Drag it, use the arrow keys, or double-click for the usual width. */
export function Splitter({ side, width, onChange }: { side: Side; width: number; onChange: (side: Side, width: number) => void }) {
  const direction = side === 'left' ? 1 : -1
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.currentTarget
    const start = e.clientX
    target.setPointerCapture(e.pointerId)
    target.onpointermove = (m) => onChange(side, width + (m.clientX - start) * direction)
    target.onpointerup = target.onpointercancel = () => { target.onpointermove = null }
  }
  return (
    <div className={`splitter ${side}`} role="separator" aria-orientation="vertical" aria-label={side === 'left' ? 'Left panel edge' : 'Inspector edge'} aria-valuenow={width} tabIndex={0}
      title="Drag to resize. Double-click for the usual width." onPointerDown={onDown} onDoubleClick={() => onChange(side, USUAL[side])}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key]
        if (!step) return
        e.preventDefault()
        e.stopPropagation() // Otherwise the playhead moves too.
        e.nativeEvent.stopImmediatePropagation()
        onChange(side, width + step * direction)
      }} />
  )
}

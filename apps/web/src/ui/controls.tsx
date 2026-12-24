import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { playhead } from './transport.tsx'

const subscribe = (listener: () => void) => { playhead.listeners.add(listener); return () => { playhead.listeners.delete(listener) } }
/** Renders again only when the picked value changes, not on every frame. */
export const usePlayhead = <T,>(pick: (frame: number) => T): T => useSyncExternalStore(subscribe, () => pick(playhead.frame))

interface SliderProps {
  label: string; value: number; min: number; max: number; step?: number; show?: (value: number) => string; reset?: number
  onChange: (value: number) => void; children?: ReactNode; disabled?: boolean
}
/** Double-click the name to go back to the starting value. */
export function Slider({ label, value, min, max, step = 0.01, show = (v) => v.toFixed(2), reset, onChange, children, disabled }: SliderProps) {
  return (
    <div className="row slider">
      <span title={reset === undefined ? undefined : 'Double-click to reset'} onDoubleClick={() => reset !== undefined && onChange(reset)}>{label}</span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
      <output>{show(value)}</output>
      {children}
    </div>
  )
}
export const percent = (v: number) => `${Math.round(v * 100)}%`

export function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { id: T; name: string }[]; onChange: (value: T) => void }) {
  return (
    <label className="row"><span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>{options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
    </label>
  )
}
export function Check({ label, on, title, onChange }: { label: string; on: boolean; title?: string; onChange: (on: boolean) => void }) {
  return <label className="row check" title={title}><input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>
}
export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label className="row"><span>{label}</span><input type="color" value={value.slice(0, 7)} onChange={(e) => onChange(e.target.value)} /></label>
}
/** Applies when typing stops being half a number: on Enter or when leaving the field. */
export function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const apply = () => { const n = Number(text); if (text.trim() && Number.isFinite(n)) onChange(n); else setText(String(value)) }
  return (
    <label className="number"><span>{label}</span>
      <input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
    </label>
  )
}
export function Section({ title, open = true, children }: { title: string; open?: boolean; children: ReactNode }) {
  return <details open={open}><summary>{title}</summary>{children}</details>
}

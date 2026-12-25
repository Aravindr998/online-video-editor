import { Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { formatTime, type Asset } from '@editor/core'
import { COPY_HEIGHTS, copyTask, makeCopies, removeCopy, useCopies, useLightCopies, usedRanges } from '../engine/lightCopies.ts'
import useStore from '../store.ts'
import { useTask } from '../tasks.ts'
import { Check, Section, Select } from './controls.tsx'

const length = (us: number) => (us < 60e6 ? `${Math.round(us / 1e6)} s` : formatTime(us).slice(0, 8))

/** Small versions of a recording that make the preview smooth on slow computers. */
export function LightCopies({ asset, onError }: { asset: Asset; onError: (error: unknown) => void }) {
  const { list, on } = useCopies()
  const highlights = useStore((s) => s.highlights)
  const sequences = useStore((s) => s.sequences)
  const [height, setHeight] = useState(() => localStorage.getItem('light-copy-height') ?? '480')
  const task = useTask(copyTask(asset.id))
  const mine = list.filter((c) => c.assetId === asset.id)
  const used = usedRanges(asset, highlights, sequences)
  // Stays open after stopping, or after deleting the last copy.
  const open = useRef(false)
  open.current ||= mine.length > 0 || !!task
  const make = (ranges: [number, number][]) => { localStorage.setItem('light-copy-height', height); makeCopies(asset, Number(height), ranges).catch(onError) }
  return (
    <Section title="Light copies for a smooth preview" open={open.current}>
      <p className="dim">Small copies that only the preview uses. The finished file always comes from the original.</p>
      <Select label="Resolution" value={height} options={COPY_HEIGHTS.map((h) => ({ id: String(h), name: `${h}p` }))} onChange={setHeight} />
      {task
        ? <div className="task"><span>{task.name}…</span><progress value={task.done || undefined} /><button onClick={task.cancel}>Stop</button></div>
        : (
          <div className="chips">
            <button disabled={!used.length} title="Every part that a highlight or Short uses, with a little room around it" onClick={() => make(used)}>Copy used parts{used.length ? ` (${length(used.reduce((n, [a, b]) => n + b - a, 0))})` : ''}</button>
            <button title="Can take hours for a long livestream. The tab must stay open." onClick={() => {
              if (asset.durationUs < 600e6 || confirm(`Copy all ${length(asset.durationUs)} of this recording? This can take a long time, and the tab must stay open. Copying only the used parts is much quicker.`)) make([[0, asset.durationUs]])
            }}>Copy everything</button>
          </div>
        )}
      {!!mine.length && <Check label="Use light copies in the preview" on={on} onChange={useLightCopies} />}
      {mine.map((c) => (
        <div key={c.key} className="line">
          <span className="grow clock">{formatTime(c.fromUs).slice(0, 8)}–{formatTime(c.toUs).slice(0, 8)}</span>
          <span className="dim">{c.height}p · {Math.max(1, Math.round(c.file.size / 1e6))} MB</span>
          <button className="icon" title="Delete this light copy" onClick={() => removeCopy(c)}><Trash2 size={12} /></button>
        </div>
      ))}
    </Section>
  )
}

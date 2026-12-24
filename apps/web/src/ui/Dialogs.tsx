import { X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { type ExportSettings } from '@editor/core'
import { COMMANDS, keyName, keysOf, onShortcuts, resetShortcuts, setShortcut, shortcuts, showKey } from '../commands.ts'
import { canEncode, canHalve, estimateBytes, FORMATS, outputOf, settingsOf } from '../engine/support.ts'
import { useActiveSequence } from '../store.ts'
import useStore from '../store.ts'
import { Check, Select } from './controls.tsx'

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current!.showModal() }, [])
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose}>
      <header><b>{title}</b><div className="spacer" /><button className="icon" title="Close" onClick={() => ref.current!.close()}><X size={14} /></button></header>
      {children}
    </dialog>
  )
}

const CANVASES = [
  { id: '1080x1920', name: '9:16 (Shorts, Reels, TikTok)' }, { id: '1080x1350', name: '4:5' }, { id: '1080x1080', name: '1:1' }, { id: '1920x1080', name: '16:9' },
]

export function OutputDialog({ onClose }: { onClose: () => void }) {
  const sequence = useActiveSequence()
  const [works, setWorks] = useState<Partial<Record<ExportSettings['format'], boolean>>>({})
  useEffect(() => { for (const [id, f] of Object.entries(FORMATS)) void canEncode(f.video).then((ok) => setWorks((w) => ({ ...w, [id]: ok }))) }, [])
  if (!sequence) return null
  const s = settingsOf(sequence)
  const { edit } = useStore.getState()
  const set = (change: Partial<ExportSettings>) => edit((q) => ({ ...q, exportSettings: { ...settingsOf(q), ...change } }))
  const out = outputOf(sequence)
  return (
    <Dialog title="Output settings" onClose={onClose}>
      <Select label="Shape" value={`${sequence.width}x${sequence.height}`} options={CANVASES} onChange={(v) => { const [width, height] = v.split('x').map(Number) as [number, number]; edit((q) => ({ ...q, width, height })) }} />
      <Select label="Format" value={s.format} options={(Object.keys(FORMATS) as ExportSettings['format'][]).map((id) => ({ id, name: `${FORMATS[id].name}${works[id] === false ? ' (not on this computer)' : ''}` }))} onChange={(format) => set({ format })} />
      <Select label="Size" value={String(s.resolution)} options={[{ id: '720', name: '720p' }, { id: '1080', name: '1080p' }, { id: '1440', name: '1440p' }]} onChange={(v) => set({ resolution: Number(v) as ExportSettings['resolution'] })} />
      <Select label="Quality" value={s.quality} options={[{ id: 'small', name: 'Small file' }, { id: 'standard', name: 'Standard' }, { id: 'high', name: 'High' }]} onChange={(quality) => set({ quality })} />
      {canHalve(sequence.fps) && <Check label="Half the frame rate" on={s.halfRate} onChange={(halfRate) => set({ halfRate })} />}
      <p className="dim">{out.width}×{out.height}, {out.rate.toFixed(2)} fps, {(out.bitrate / 1e6).toFixed(1)} Mb/s, about {(estimateBytes(sequence) / 1e6).toFixed(0)} MB. Save a template to use these for new Shorts.</p>
    </Dialog>
  )
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  useSyncExternalStore(onShortcuts, shortcuts)
  const [waiting, setWaiting] = useState<string | null>(null)
  useEffect(() => {
    if (!waiting) return
    const onKey = (e: KeyboardEvent) => {
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key !== 'Escape') setShortcut(waiting, keyName(e))
      setWaiting(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [waiting])
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose}>
      <p className="dim">Click a key to change it. <button onClick={resetShortcuts}>Restore all</button></p>
      {[...new Set(COMMANDS.map((c) => c.group))].map((group) => (
        <div key={group}><h2>{group}</h2>
          {COMMANDS.filter((c) => c.group === group).map((c) => (
            <div key={c.id} className="line"><span className="grow">{c.name}</span>
              <button aria-label={`Key for ${c.name}`} onClick={() => setWaiting(c.id)}>{waiting === c.id ? 'Press a key…' : keysOf(c).map((k) => <kbd key={k}>{showKey(k)}</kbd>)}{!keysOf(c).length && waiting !== c.id && 'None'}</button>
              {shortcuts()[c.id] && <button className="icon" title="Restore the usual key" onClick={() => setShortcut(c.id, null)}><X size={12} /></button>}
            </div>
          ))}
        </div>
      ))}
    </Dialog>
  )
}

export function DiagnosticsDialog({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<[string, string][]>([])
  const check = async () => {
    const yes = (ok: boolean) => (ok ? 'Yes' : 'No')
    const gpu = document.createElement('canvas').getContext('webgl2')
    const info = gpu?.getExtension('WEBGL_debug_renderer_info')
    const { usage = 0, quota = 0 } = await navigator.storage.estimate()
    const adapter = await (navigator as any).gpu?.requestAdapter().catch(() => null)
    const encoders = await Promise.all(Object.values(FORMATS).map(async (f): Promise<[string, string]> => [`Can write ${f.name.split(' (')[0]}`, yes(await canEncode(f.video).catch(() => false))]))
    setRows([
      ['Browser', navigator.userAgent.match(/(Edg|Chrome|Firefox|Version)\/[\d.]+/)?.[0] ?? navigator.userAgent],
      ['Graphics', info ? String(gpu!.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'Unknown'],
      ['Graphics card used for captions', yes(!!adapter)], ...encoders,
      ['Remembers recordings between visits', yes('showOpenFilePicker' in window)],
      ['Space used by projects and models', `${(usage / 1e6).toFixed(0)} MB of ${(quota / 1e9).toFixed(0)} GB`],
      ['Protected from automatic clearing', yes(await navigator.storage.persisted())],
    ])
  }
  useEffect(() => { void check() }, [])
  return (
    <Dialog title="About this browser" onClose={onClose}>
      {rows.map(([name, value]) => <div key={name} className="line"><span className="grow dim">{name}</span><span className="value">{value}</span></div>)}
      <button className="wide" title="Captions already made are kept. The model is downloaded again the next time you make some." onClick={async () => {
        if (!confirm('Remove the downloaded speech models? They will be downloaded again when you next make captions.')) return
        await caches.delete('transformers-cache')
        await check()
      }}>Remove downloaded speech models</button>
    </Dialog>
  )
}

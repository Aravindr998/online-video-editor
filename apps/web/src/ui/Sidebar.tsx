import { Film, FolderOpen, Plus, Trash2, Unplug } from 'lucide-react'
import { formatTime, framesToUs } from '@editor/core'
import useStore from '../store.ts'

export function Sidebar({ importing, onImport, onReconnect }: { importing: boolean; onImport: () => void; onReconnect: (assetId: string) => void }) {
  const { assets, activeAssetId, highlights, sequences, activeSequenceId, connected, selectAsset, renameHighlight, removeHighlight, createShort } = useStore()
  return (
    <aside>
      <h2>Media</h2>
      <button className="wide" disabled={importing} onClick={onImport}><FolderOpen size={14} /> {importing ? 'Reading…' : 'Import recording'}</button>
      {Object.values(assets).map((a) => (
        <div key={a.id} className="media">
        <button className="item" aria-pressed={a.id === activeAssetId} onClick={() => selectAsset(a.id)}>
          <b>{a.name}</b>
          <small>{formatTime(a.durationUs).slice(0, 8)} · {a.width}×{a.height} · {(a.size / 1e9).toFixed(2)} GB</small>
        </button>
        {!connected[a.id] && <button className="wide" onClick={() => onReconnect(a.id)}><Unplug size={14} /> Reconnect</button>}
        </div>
      ))}
      <h2>Highlights</h2>
      {!highlights.length && <p className="dim">Mark in and out on the source, then add a highlight.</p>}
      {highlights.map((h) => (
        <div key={h.id} className="item highlight">
          <input aria-label="Highlight name" value={h.name} onChange={(e) => renameHighlight(h.id, e.target.value)} />
          <small>{formatTime(h.inUs)} · {((h.outUs - h.inUs) / 1e6).toFixed(1)} s</small>
          <button className="icon" title="Create Short from this highlight" onClick={() => createShort(h.id)}><Plus size={14} /></button>
          <button className="icon" title="Remove highlight" onClick={() => removeHighlight(h.id)}><Trash2 size={14} /></button>
        </div>
      ))}
      <h2>Shorts</h2>
      {!sequences.length && <p className="dim">Use + on a highlight to create one.</p>}
      {sequences.map((s) => (
        <button key={s.id} className="item" aria-pressed={s.id === activeSequenceId}
          onClick={() => useStore.setState({ activeSequenceId: s.id, focused: 'program', croppingSequenceId: null, selection: [] })}>
          <b><Film size={12} /> {s.name}</b>
          <small>{formatTime(framesToUs(s.durationFrames, s.fps))}</small>
        </button>
      ))}
    </aside>
  )
}

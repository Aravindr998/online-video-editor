import { AudioLines, CircleCheck, Copy, Film, Folder, FolderOpen, Images, LayoutPanelTop, Plus, Sparkles, Trash2, Type, Unplug } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { formatTime, framesToUs, type Highlight } from '@editor/core'
import { addToShort } from '../project.ts'
import useStore, { type SidebarTab } from '../store.ts'
import { AudioPanel } from './AudioPanel.tsx'
import { EffectsPanel } from './EffectsPanel.tsx'
import { openMenu } from './ContextMenu.tsx'
import { FindMoments } from './FindMoments.tsx'
import { LightCopies } from './LightCopies.tsx'
import { LayoutPanel } from './LayoutPanel.tsx'
import { fileType, MediaPanel } from './MediaPanel.tsx'
import { TextPanel } from './TextPanel.tsx'
import { playhead, transports } from './transport.tsx'

const TABS: { id: SidebarTab; name: string; icon: ReactNode }[] = [
  { id: 'project', name: 'Project', icon: <Folder size={15} /> }, { id: 'media', name: 'Media', icon: <Images size={15} /> }, { id: 'layout', name: 'Layout', icon: <LayoutPanelTop size={15} /> },
  { id: 'effects', name: 'Effects', icon: <Sparkles size={15} /> }, { id: 'text', name: 'Text', icon: <Type size={15} /> }, { id: 'audio', name: 'Audio', icon: <AudioLines size={15} /> },
]
const COLORS = ['#5b8def', '#e3a83b', '#d85a7f', '#4fb286', '#9b6cf0']

interface Props { importing: boolean; onImport: () => void; onReconnect: (assetId: string) => void; onError: (error: unknown) => void }

export function Sidebar(props: Props) {
  const tab = useStore((s) => s.tab)
  return (
    <div className="side">
      <div className="tabs" role="tablist">
        {TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => useStore.setState({ tab: t.id })}>{t.icon}{t.name}</button>)}
      </div>
      <aside>
        {tab === 'project' && <ProjectTab {...props} />}
        {tab === 'media' && <MediaPanel {...props} />}
        {tab === 'layout' && <LayoutPanel />}
        {tab === 'effects' && <EffectsPanel />}
        {tab === 'text' && <TextPanel onError={props.onError} />}
        {tab === 'audio' && <AudioPanel onError={props.onError} />}
      </aside>
    </div>
  )
}

function ProjectTab({ importing, onImport, onReconnect, onError }: Props) {
  const { assets, activeAssetId, highlights, sequences, activeSequenceId, connected, selectAsset, createShorts, duplicateShort, removeShort } = useStore()
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const shown = highlights.filter((h) => [h.name, h.notes, ...(h.tags ?? [])].join(' ').toLowerCase().includes(search.toLowerCase()))
  const used = new Set(sequences.map((s) => s.highlightId))
  const unused = shown.filter((h) => !used.has(h.id))
  return (
    <>
      <h2>Media</h2>
      <button className="wide" disabled={importing} onClick={onImport}><FolderOpen size={14} /> {importing ? 'Reading…' : 'Import recording'}</button>
      {Object.values(assets).map((a) => (
        <div key={a.id} className="media">
          <button className="item" aria-pressed={a.id === activeAssetId} onClick={() => selectAsset(a.id)}>
            <b>{a.name}</b>
            <small>{formatTime(a.durationUs).slice(0, 8)} · {a.width}×{a.height} · {(a.size / 1e9).toFixed(2)} GB · {fileType(a)}</small>
          </button>
          {activeSequenceId && connected[a.id] && (
            <button className="wide" title="Lays it over the open Short at the playhead: the part marked on the source, or the whole video"
              onClick={() => { try { addToShort(a.id, playhead.frame) } catch (error) { onError(error) } }}><Plus size={14} /> Add to Short</button>
          )}
          {!connected[a.id] && <button className="wide" onClick={() => onReconnect(a.id)}><Unplug size={14} /> Reconnect</button>}
        </div>
      ))}
      {activeAssetId && connected[activeAssetId] && (
        <>
          <FindMoments key={activeAssetId} asset={assets[activeAssetId]!} onError={onError} />
          <LightCopies key={`copies ${activeAssetId}`} asset={assets[activeAssetId]!} onError={onError} />
        </>
      )}
      <h2>Highlights</h2>
      {!highlights.length && <p className="dim">Mark in and out on the source, then add a highlight.</p>}
      {highlights.length > 4 && <input className="wide" type="search" aria-label="Search highlights" placeholder="Search names, notes and tags" value={search} onChange={(e) => setSearch(e.target.value)} />}
      {unused.length > 1 && <button className="wide" title="Uses your starred template" onClick={() => createShorts(unused.map((h) => h.id))}><Plus size={14} /> Make {unused.length} Shorts</button>}
      {shown.map((h) => <HighlightItem key={h.id} highlight={h} open={open === h.id} onToggle={() => setOpen(open === h.id ? null : h.id)} />)}
      <h2>Shorts</h2>
      {!sequences.length && <p className="dim">Use + on a highlight to create one.</p>}
      {sequences.map((s) => (
        <div key={s.id} className="line short" onContextMenu={(e) => openMenu(e, [
          { label: 'Open', run: () => useStore.setState({ activeSequenceId: s.id, focused: 'program', croppingSequenceId: null, selection: [] }) },
          { label: 'Duplicate', run: () => duplicateShort(s.id) }, null,
          { label: 'Remove…', run: () => { if (confirm(`Remove "${s.name}"? This can't be undone. Files you already saved are kept.`)) removeShort(s.id) } },
        ])}>
          <button className="item grow" aria-pressed={s.id === activeSequenceId}
            onClick={() => useStore.setState({ activeSequenceId: s.id, focused: 'program', croppingSequenceId: null, selection: [] })}>
            <b>{s.status === 'exported' ? <CircleCheck size={12} color="#4fb286" aria-label="Finished file saved" /> : <Film size={12} />} {s.name}</b>
            <small>{formatTime(framesToUs(s.durationFrames, s.fps))}</small>
          </button>
          {s.id === activeSequenceId && (
            <span className="stack">
              <button className="icon" title="Duplicate this Short" onClick={() => duplicateShort(s.id)}><Copy size={12} /></button>
              <button className="icon" title="Remove this Short" onClick={() => { if (confirm(`Remove "${s.name}"? This can't be undone. Files you already saved are kept.`)) removeShort(s.id) }}><Trash2 size={12} /></button>
            </span>
          )}
        </div>
      ))}
      {activeSequenceId && <input className="wide" aria-label="Short name" value={sequences.find((s) => s.id === activeSequenceId)?.name ?? ''}
        onChange={(e) => useStore.setState((s) => ({ sequences: s.sequences.map((q) => (q.id === activeSequenceId ? { ...q, name: e.target.value } : q)) }))} />}
    </>
  )
}

function HighlightItem({ highlight: h, open, onToggle }: { highlight: Highlight; open: boolean; onToggle: () => void }) {
  const { renameHighlight, removeHighlight, createShort, updateHighlight, selectAsset } = useStore.getState()
  const duration = useStore((s) => s.assets[h.assetId]?.durationUs ?? Infinity)
  const resize = (edge: 'inUs' | 'outUs', seconds: number) => {
    const next = Math.min(duration, Math.max(0, h[edge] + seconds * 1e6))
    if (edge === 'inUs' ? next < h.outUs - 2e5 : next > h.inUs + 2e5) updateHighlight(h.id, { [edge]: next })
  }
  return (
    <div className="item highlight" onContextMenu={(e) => openMenu(e, [
      { label: 'Create Short', run: () => createShort(h.id) }, { label: open ? 'Show less' : 'Color, notes and tags', run: onToggle }, null,
      { label: 'Remove', run: () => removeHighlight(h.id) },
    ])} style={{ borderLeftColor: h.color ?? COLORS[0], borderLeftWidth: 3 }}>
      <input aria-label="Highlight name" value={h.name} onChange={(e) => renameHighlight(h.id, e.target.value)} />
      <button className="link" title="Go there in the source, and show more" onClick={() => { selectAsset(h.assetId); setTimeout(() => transports.source?.goTo?.(h.inUs)); onToggle() }}>
        <small>{formatTime(h.inUs)} · {((h.outUs - h.inUs) / 1e6).toFixed(1)} s</small>
      </button>
      <button className="icon" title="Create Short from this highlight" onClick={() => createShort(h.id)}><Plus size={14} /></button>
      <button className="icon" title="Remove highlight" onClick={() => removeHighlight(h.id)}><Trash2 size={14} /></button>
      {open && (
        <div className="more">
          <div className="chips">
            <button onClick={() => resize('inUs', -2)}>Start −2 s</button><button onClick={() => resize('inUs', 1)}>Start +1 s</button>
            <button onClick={() => resize('outUs', -1)}>End −1 s</button><button onClick={() => resize('outUs', 2)}>End +2 s</button>
          </div>
          <div className="chips">{COLORS.map((c) => <button key={c} className="swatch" title="Color" aria-pressed={(h.color ?? COLORS[0]) === c} style={{ background: c }} onClick={() => updateHighlight(h.id, { color: c })} />)}</div>
          <input aria-label="Tags" placeholder="Tags, separated by commas" defaultValue={h.tags?.join(', ')} onBlur={(e) => updateHighlight(h.id, { tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) })} />
          <input aria-label="Notes" placeholder="Notes" value={h.notes ?? ''} onChange={(e) => updateHighlight(h.id, { notes: e.target.value })} />
        </div>
      )}
    </div>
  )
}

import { AudioLines, Film, FolderOpen, Play, Plus, Trash2, Unplug } from 'lucide-react'
import { useEffect, useState } from 'react'
import { formatTime, type Asset } from '@editor/core'
import { fileUrl } from '../engine/media.ts'
import { loadItem } from '../engine/storage.ts'
import { addFiles, dropItem, pickFiles, removeFromLibrary } from '../project.ts'
import useStore from '../store.ts'
import { listen } from './listen.ts'
import { openMenu } from './ContextMenu.tsx'
import { MEDIA_DRAG } from './Timeline.tsx'
import { playhead } from './transport.tsx'

type Kind = 'video' | 'sound' | 'image'
const KINDS: { id: Kind | 'all'; name: string }[] = [{ id: 'all', name: 'All' }, { id: 'video', name: 'Videos' }, { id: 'sound', name: 'Sounds' }, { id: 'image', name: 'Images' }]
const seconds = (us: number) => (us < 60e6 ? `${(us / 1e6).toFixed(1)} s` : formatTime(us).slice(0, 8))

/** What kind of file a recording is, such as "MP4, H264". */
export const fileType = (a: Asset) => [a.name.includes('.') && a.name.split('.').at(-1)!.toUpperCase(), a.videoCodec.toUpperCase().replace('AVC', 'H.264').replace('HEVC', 'H.265')].filter(Boolean).join(', ')

interface Props { importing: boolean; onImport: () => void; onReconnect: (assetId: string) => void; onError: (error: unknown) => void }

/** Everything this project can use: recordings, sounds and images. */
export function MediaPanel({ importing, onImport, onReconnect, onError }: Props) {
  const assets = useStore((s) => s.assets)
  const library = useStore((s) => s.library)
  const connected = useStore((s) => s.connected)
  const active = useStore((s) => s.activeAssetId)
  const open = useStore((s) => s.activeSequenceId !== null)
  const [kind, setKind] = useState<Kind | 'all'>('all')
  const [search, setSearch] = useState('')
  const items = [
    ...Object.values(assets).map((a) => ({ id: a.id, name: a.name, kind: 'video' as Kind, detail: `${seconds(a.durationUs)} · ${a.width}×${a.height}`, type: fileType(a) })),
    ...library.flatMap((i) => (i.kind === 'sound' || i.kind === 'image' ? [{ id: i.id, name: i.name, kind: i.kind as Kind, detail: i.kind === 'sound' ? `${i.collection ? `${i.collection} · ` : ''}${seconds(i.durationUs!)}` : `${i.width}×${i.height}`, type: i.format ?? '' }] : [])),
  ]
  const shown = items.filter((i) => (kind === 'all' || i.kind === kind) && i.name.toLowerCase().includes(search.toLowerCase()))
  const attempt = async (work: () => unknown) => { try { await work() } catch (error) { onError(error) } }

  return (
    <>
      <div className="chips">
        <button disabled={importing} title="A livestream or another video. It stays where it is on your computer." onClick={onImport}><FolderOpen size={14} /> {importing ? 'Reading…' : 'Add video'}</button>
        <button title="Copied into this browser, so they are always there" onClick={() => attempt(async () => { await addFiles((await pickFiles('audio/*,image/*', true)).map((file) => ({ file, handle: null })), null) })}><Plus size={14} /> Add sounds or images</button>
      </div>
      <input className="wide" type="search" aria-label="Search media" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="chips">{KINDS.map((k) => <button key={k.id} aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>{k.name}</button>)}</div>
      {!shown.length && <p className="dim">{items.length ? 'Nothing here matches.' : 'Your videos, sounds and images are kept here. Drag them onto the timeline.'}</p>}
      <div className="bin">
        {shown.map((i) => {
          const lost = i.kind === 'video' && !connected[i.id]
          return (
            <div key={i.id} className="card" draggable={open && !lost} aria-label={i.name} title={lost ? `${i.name} is not connected` : open ? `${i.name}: drag onto the timeline` : i.name}
              onContextMenu={(e) => openMenu(e, [
                ...(i.kind === 'video' ? [lost ? { label: 'Reconnect', run: () => onReconnect(i.id) } : { label: 'Show in the source monitor', run: () => useStore.getState().selectAsset(i.id) }] : []),
                { label: 'Put at the playhead', disabled: !open || lost, run: () => attempt(() => dropItem(i.id, playhead.frame)) },
                ...(i.kind !== 'video' ? [null, { label: 'Remove from this project', run: () => attempt(() => removeFromLibrary(i.id)) }] : []),
              ])}
              onDragStart={(e) => { e.dataTransfer.setData(MEDIA_DRAG, i.id); e.dataTransfer.effectAllowed = 'copy' }}>
              <div className="cover" data-active={i.id === active || undefined} onDoubleClick={() => i.kind === 'video' && useStore.getState().selectAsset(i.id)}>
                {i.kind === 'image' ? <Picture id={i.id} /> : i.kind === 'video' && !lost ? <video key={i.id} src={`${fileUrl(i.id)}#t=1`} preload="metadata" muted /> : i.kind === 'video' ? <Film size={20} /> : <AudioLines size={20} />}
                <span className="actions">
                  {i.kind === 'video' && !lost && <button className="icon" title={`Show ${i.name} in the source monitor`} onClick={() => useStore.getState().selectAsset(i.id)}><Play size={12} /></button>}
                  {i.kind === 'sound' && <button className="icon" title={`Listen to ${i.name}`} onClick={() => attempt(async () => { const file = await loadItem(i.id); if (!file) throw new Error('This sound is missing from this browser.'); await listen(file) })}><Play size={12} /></button>}
                  {lost && <button className="icon" title={`Reconnect ${i.name}`} onClick={() => onReconnect(i.id)}><Unplug size={12} /></button>}
                  {open && !lost && <button className="icon" title={`Put ${i.name} at the playhead`} onClick={() => attempt(() => dropItem(i.id, playhead.frame))}><Plus size={12} /></button>}
                  {i.kind !== 'video' && <button className="icon" title={`Remove ${i.name} from this project`} onClick={() => attempt(() => removeFromLibrary(i.id))}><Trash2 size={12} /></button>}
                </span>
              </div>
              <b>{i.name}</b><small>{i.detail}</small>{i.type && <small>{i.type}</small>}
            </div>
          )
        })}
      </div>
    </>
  )
}

function Picture({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let made: string | null = null
    let gone = false
    loadItem(id).then((blob) => { if (blob && !gone) setUrl(made = URL.createObjectURL(blob)) }).catch(() => {})
    return () => { gone = true; if (made) URL.revokeObjectURL(made) }
  }, [id])
  return url ? <img src={url} alt="" draggable={false} /> : null
}

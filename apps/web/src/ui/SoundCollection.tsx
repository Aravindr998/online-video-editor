import { FolderPlus, Play, Plus, Star, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { addSoundFolder, inFolder, removeCollection, useCollection, usesOf } from '../collection.ts'
import { loadItem } from '../engine/storage.ts'
import { addToLibrary, fitSound, pickFiles, pickFolder, saveNow } from '../project.ts'
import useStore from '../store.ts'
import { Section } from './controls.tsx'
import { listen } from './listen.ts'
import { MEDIA_DRAG } from './Timeline.tsx'
import { playhead } from './transport.tsx'

interface Row { id: string; name: string; group: string; us: number }
const STARS = 'sound-stars'
const length = (us: number) => (us < 60e6 ? `${(us / 1e6).toFixed(1)} s` : `${Math.floor(us / 60e6)}:${String(Math.floor((us / 1e6) % 60)).padStart(2, '0')}`)

/** The user's sounds: favourites, what this project has added, then one section per collection. */
export function SoundCollection({ onError }: { onError: (error: unknown) => void }) {
  const library = useStore((s) => s.library)
  const all = useCollection((s) => s.sounds)
  const [search, setSearch] = useState('')
  const [progress, setProgress] = useState<string | null>(null)
  const [stars, setStars] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(STARS) ?? '[]') } catch { return [] } })
  const star = (id: string) => { const next = stars.includes(id) ? stars.filter((s) => s !== id) : [...stars, id]; setStars(next); localStorage.setItem(STARS, JSON.stringify(next)) }
  const matches = (s: { name: string; group: string }) => `${s.name} ${s.group}`.toLowerCase().includes(search.trim().toLowerCase())

  const known = new Set(all.map((s) => s.id))
  const own: Row[] = library.filter((i) => i.kind === 'sound' && !known.has(i.id)).map((i) => ({ id: i.id, name: i.name, group: i.collection ?? 'Yours', us: i.durationUs! }))
  const rows: (Row & { collection: string })[] = all.map((s) => ({ id: s.id, name: s.name, group: s.group, us: s.durationUs, collection: s.collection }))
  const starred = [...own, ...rows].filter((s) => stars.includes(s.id) && matches(s))
  const collections = [...new Set(rows.map((s) => s.collection))].sort((a, b) => Number(b === 'My sounds') - Number(a === 'My sounds') || a.localeCompare(b))

  const addFolder = async () => {
    try {
      const files = await pickFolder()
      if (!files.length) return
      setProgress('Reading…')
      const { failed } = await addSoundFolder(inFolder(files), (done, total) => setProgress(`${done} of ${total}`))
      if (failed.length) throw new Error(`${failed.length === 1 ? 'One file' : `${failed.length} files`} could not be read: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}`)
    } catch (error) { onError(error) } finally { setProgress(null) }
  }
  const remove = async (collection: string) => {
    try {
      await saveNow()
      const uses = await usesOf(collection)
      const note = uses.length ? `\n\nThese Shorts use them and keep their copies: ${uses.slice(0, 8).join(', ')}${uses.length > 8 ? '…' : ''}` : '\n\nNo Short uses them.'
      if (confirm(`Remove all "${collection}" sounds from this browser? The files in your folder are not touched.${note}`)) await removeCollection(collection)
    } catch (error) { onError(error) }
  }
  const row = (s: Row) => (
    <div key={s.id} className="line" draggable title="Drag onto the timeline" onDragStart={(e) => { e.dataTransfer.setData(MEDIA_DRAG, s.id); e.dataTransfer.effectAllowed = 'copy' }}>
      <button className="icon" title={`Listen to ${s.name}`} onClick={async () => { try { const file = await loadItem(s.id); if (!file) throw new Error('This sound is missing from this browser.'); await listen(file) } catch (error) { onError(error) } }}><Play size={12} /></button>
      <span className="grow" title={s.name}>{s.name} <small>{length(s.us)}</small></span>
      <button className="icon" title={stars.includes(s.id) ? 'Remove from favourites' : 'Keep at the top'} aria-pressed={stars.includes(s.id)} onClick={() => star(s.id)}><Star size={12} fill={stars.includes(s.id) ? 'currentColor' : 'none'} /></button>
      <button className="icon" title={`Put ${s.name} at the playhead`} onClick={() => useStore.getState().edit((q) => fitSound(q, playhead.frame, s.id))}><Plus size={14} /></button>
    </div>
  )

  return (
    <>
      <Section title="Sounds and music">
        <input className="wide" type="search" aria-label="Search sounds" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="chips">
          <button title="Add sounds or music to this project" onClick={async () => { try { for (const f of await pickFiles('audio/*', true)) await addToLibrary(f) } catch (error) { onError(error) } }}><Plus size={14} /> Files</button>
          <button disabled={!!progress} title="Adds all sounds in a folder, for every project. They are copied into this browser and go nowhere else." onClick={addFolder}><FolderPlus size={14} /> {progress ?? 'Add a folder'}</button>
        </div>
        {!all.length && !own.length && <p className="dim">Add a folder of sounds to use them in every project. Its subfolders are kept apart.</p>}
        {starred.map(row)}
        {own.filter((s) => !stars.includes(s.id) && matches(s)).map(row)}
        {!!search.trim() && ![...own, ...rows].some(matches) && <p className="dim">Nothing here matches.</p>}
      </Section>
      {collections.map((c) => {
        const mine = rows.filter((s) => s.collection === c && matches(s))
        if (!mine.length) return null
        return (
          <Section key={c} title={`${c} (${mine.length})`}>
            {[...new Set(mine.map((s) => s.group))].sort().map((g) => {
              const inside = mine.filter((s) => s.group === g)
              // Searching opens every group that has a match.
              return <details key={`${g}${!!search.trim()}`} open={!!search.trim()}><summary>{g} ({inside.length})</summary>{inside.map(row)}</details>
            })}
            <button className="wide" title="For example when a subscription ends" onClick={() => remove(c)}><Trash2 size={12} /> Remove all {c === 'My sounds' ? 'of these' : c}</button>
          </Section>
        )
      })}
    </>
  )
}

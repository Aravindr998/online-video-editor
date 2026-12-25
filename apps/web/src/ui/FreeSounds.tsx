import { ExternalLink, Play, Plus, Search } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { downloadFreeSound, freesoundKey, searchFreeSounds, setFreesoundKey, type FreeSound } from '../engine/freeSounds.ts'
import { dropItem } from '../project.ts'
import { listen } from './listen.ts'
import { MEDIA_DRAG } from './Timeline.tsx'
import { playhead } from './transport.tsx'

/** Searches the internet for CC0 sounds. They join the library when they are added to a Short. */
export function FreeSounds({ onError }: { onError: (error: unknown) => void }) {
  const [words, setWords] = useState('')
  const [found, setFound] = useState<{ words: string; page: number; sounds: FreeSound[]; more: boolean } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [key, setKey] = useState(freesoundKey)
  const during = async (what: string, work: () => Promise<unknown>) => {
    setBusy(what)
    try { await work() } catch (error) { onError(error) } finally { setBusy(null) }
  }
  const search = (text: string, page: number) => during('search', async () => {
    const next = await searchFreeSounds(text, page)
    setFound((old) => ({ words: text, page, more: next.more, sounds: page > 1 ? [...old!.sounds, ...next.sounds.filter((s) => !old!.sounds.some((o) => o.url === s.url))] : next.sounds }))
  })
  const submit = (e: FormEvent) => { e.preventDefault(); if (words.trim() && !busy) void search(words.trim(), 1) }

  return (
    <>
      <form className="line" onSubmit={submit}>
        <input className="grow" type="search" aria-label="Search free sounds" placeholder="whoosh, lofi music…" value={words} onChange={(e) => setWords(e.target.value)} />
        <button disabled={!!busy || !words.trim()} title="Search the internet for free sounds"><Search size={14} /> {busy === 'search' ? 'Searching…' : 'Search'}</button>
      </form>
      <p className="dim">Free for any use, no credit needed (CC0). Your search words go to {key ? 'freesound.org' : 'openverse.org, which allows 10 searches a day'}.</p>
      {found && !found.sounds.length && <p className="dim">Nothing found for "{found.words}".</p>}
      {found?.sounds.map((s) => (
        <div key={s.url} className="line" draggable title="Drag onto the timeline" onDragStart={(e) => { e.dataTransfer.setData(MEDIA_DRAG, s.url); e.dataTransfer.effectAllowed = 'copy' }}>
          <button className="icon" title={`Listen to ${s.name}`} disabled={!!busy} onClick={() => during(s.url, async () => listen(await downloadFreeSound(s)))}><Play size={12} /></button>
          <span className="grow">{s.name} <small>{busy === s.url ? 'Loading…' : `${(s.us / 1e6).toFixed(1)} s · ${s.by}`}</small></span>
          <a className="icon" href={s.page} target="_blank" rel="noreferrer" draggable={false} title={`Open the page of ${s.name}`}><ExternalLink size={12} /></a>
          <button className="icon" title={`Put ${s.name} at the playhead`} disabled={!!busy} onClick={() => during(s.url, () => dropItem(s.url, playhead.frame))}><Plus size={14} /></button>
        </div>
      ))}
      {found?.more && <button className="wide" disabled={!!busy} onClick={() => search(found.words, found.page + 1)}>More</button>}
      <details className="plain">
        <summary>Freesound key</summary>
        <p className="dim">With your own free key you can search as much as you like. It stays in this browser. <a href="https://freesound.org/apiv2/apply" target="_blank" rel="noreferrer">Get a key</a></p>
        <input className="wide" type="password" autoComplete="off" aria-label="Freesound key" value={key} onChange={(e) => { setKey(e.target.value.trim()); setFreesoundKey(e.target.value) }} />
      </details>
    </>
  )
}

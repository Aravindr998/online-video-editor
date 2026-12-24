import { Headphones, Play, Plus, Star, Upload, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  addSound, cutSourceRanges, findSilence, SOUNDS, spokenRanges, toDecibels, updateTrack, type Ducking, type Processing, type Sequence, type Track,
} from '@editor/core'
import { loadSound } from '../engine/mix.ts'
import { stretchLevels } from '../engine/speech.ts'
import { addToLibrary, pickFiles } from '../project.ts'
import useStore, { useActiveSequence } from '../store.ts'
import { Check, percent, Section, Select, Slider } from './controls.tsx'
import { program } from './ProgramMonitor.tsx'
import { playhead } from './transport.tsx'

const DUCK: Ducking = { trigger: 'original', threshold: -30, amount: 14, attack: 80, hold: 250, release: 400 }
const VOICE: Processing = { highpass: true, denoise: 0.6, presence: 3, compressor: true }

let heard: { context: AudioContext; node: AudioBufferSourceNode } | null = null
async function listen(id: string) {
  heard?.node.stop()
  const context = heard?.context ?? new AudioContext()
  const node = new AudioBufferSourceNode(context, { buffer: await loadSound(id) })
  node.connect(context.destination)
  node.start()
  heard = { context, node }
}

/** Moves outside React: it changes on every screen refresh. */
function Meter({ trackId }: { trackId?: string }) {
  const bar = useRef<HTMLElement>(null)
  useEffect(() => {
    let handle = 0
    let shown = 0
    let clipped = 0
    const draw = () => {
      const level = program.player?.level(trackId) ?? 0
      shown = Math.max(level, shown * 0.9)
      if (level > 1) clipped = performance.now()
      if (bar.current) {
        bar.current.style.width = `${Math.max(0, Math.min(100, (toDecibels(shown) + 48) / 0.48))}%`
        bar.current.classList.toggle('clipping', performance.now() - clipped < 1500 && clipped > 0)
      }
      handle = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(handle)
  }, [trackId])
  return <span className="meter" title="Red means too loud: it will sound distorted"><i ref={bar} /></span>
}

export function AudioPanel({ onError }: { onError: (error: unknown) => void }) {
  const sequence = useActiveSequence()
  const library = useStore((s) => s.library)
  const connected = useStore((s) => s.connected)
  const { edit } = useStore.getState()
  const [search, setSearch] = useState('')
  const [stars, setStars] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('sound-stars') ?? '[]') } catch { return [] } })
  const [cutting, setCutting] = useState(false)
  if (!sequence) return <p className="dim">Open a Short to work on its sound.</p>
  const sounds = [
    ...library.filter((i) => i.kind === 'sound').map((i) => ({ id: i.id, name: i.name, group: 'Yours', us: i.durationUs! })),
    ...SOUNDS.map((s) => ({ id: `builtin:${s.id}`, name: s.name, group: s.group, us: Math.round(s.seconds * 1e6) })),
  ].filter((s) => `${s.name} ${s.group}`.toLowerCase().includes(search.toLowerCase())).sort((a, b) => Number(stars.includes(b.id)) - Number(stars.includes(a.id)))
  const star = (id: string) => { const next = stars.includes(id) ? stars.filter((s) => s !== id) : [...stars, id]; setStars(next); localStorage.setItem('sound-stars', JSON.stringify(next)) }

  const cutSilence = async () => {
    setCutting(true)
    try {
      const cuts: [string, [number, number][]][] = []
      for (const { assetId, fromUs, toUs } of spokenRanges(sequence)) cuts.push([assetId, findSilence(await stretchLevels(assetId, fromUs, toUs, 0.1), fromUs, toUs)])
      const next = (q: Sequence) => cuts.reduce((all, [id, ranges]) => cutSourceRanges(all, id, ranges), q)
      if (!cuts.some(([, r]) => r.length)) throw new Error('No silence longer than half a second was found.')
      edit((q) => (q.id === sequence.id ? next(q) : q))
    } catch (error) { onError(error) } finally { setCutting(false) }
  }

  return (
    <>
      <Section title="Mixer">
        {sequence.tracks.filter((t) => t.kind === 'audio').map((t) => <Strip key={t.id} track={t} original={t.clips.some((c) => c.assetId)} />)}
        <div className="strip">
          <b>Master</b><Meter />
          <Slider label="Master volume" value={sequence.master?.volume ?? 1} min={0} max={2} show={percent} reset={1} onChange={(volume) => edit((q) => ({ ...q, master: { ...q.master, volume } }), 'master')} />
          <Check label="Limiter (stops distortion)" on={!!sequence.master?.limiter} onChange={(limiter) => edit((q) => ({ ...q, master: { ...q.master, limiter } }))} />
        </div>
      </Section>
      <Section title="Tighten">
        <button className="wide" disabled={cutting || spokenRanges(sequence).some((r) => !connected[r.assetId])} title="Cuts pauses longer than half a second from every track. Undo brings them back." onClick={cutSilence}>{cutting ? 'Listening…' : 'Cut out silence'}</button>
      </Section>
      <Section title="Sounds and music">
        <div className="line">
          <input className="grow" type="search" aria-label="Search sounds" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
          <button title="Add sounds or music from this computer" onClick={async () => { try { for (const f of await pickFiles('audio/*', true)) await addToLibrary(f) } catch (error) { onError(error) } }}><Upload size={14} /> Add</button>
        </div>
        {sounds.map((s) => (
          <div key={s.id} className="line">
            <button className="icon" title={`Listen to ${s.name}`} onClick={() => listen(s.id).catch(onError)}><Play size={12} /></button>
            <span className="grow">{s.name} <small>{s.group} · {(s.us / 1e6).toFixed(1)} s</small></span>
            <button className="icon" title={stars.includes(s.id) ? 'Remove from favourites' : 'Keep at the top'} aria-pressed={stars.includes(s.id)} onClick={() => star(s.id)}><Star size={12} fill={stars.includes(s.id) ? 'currentColor' : 'none'} /></button>
            <button className="icon" title={`Put ${s.name} at the playhead`} onClick={() => edit((q) => addSound(q, playhead.frame, s.id, Math.min(s.us, ((q.durationFrames - playhead.frame) * q.fps.den * 1e6) / q.fps.num)))}><Plus size={14} /></button>
          </div>
        ))}
      </Section>
    </>
  )
}

function Strip({ track, original }: { track: Track; original: boolean }) {
  const { edit } = useStore.getState()
  const set = (change: Partial<Track>, key?: string) => edit((q) => updateTrack(q, track.id, change), key && `${key}${track.id}`)
  const p = track.processing ?? {}
  const process = (change: Partial<Processing>, key?: string) => set({ processing: { ...p, ...change } }, key)
  const duck = track.duck
  return (
    <div className="strip">
      <div className="line">
        <b className="grow">{track.name}</b>
        <button className="icon" aria-pressed={!!track.solo} title="Solo: hear only this" onClick={() => set({ solo: !track.solo })}><Headphones size={14} /></button>
        <button className="icon" aria-pressed={!!track.disabled} title={track.disabled ? 'Turn sound on' : 'Turn sound off'} onClick={() => set({ disabled: !track.disabled })}>{track.disabled ? <VolumeX size={14} /> : <Volume2 size={14} />}</button>
      </div>
      <Meter trackId={track.id} />
      <Slider label="Volume" value={track.volume ?? 1} min={0} max={3} show={percent} reset={1} onChange={(volume) => set({ volume }, 'volume')} />
      <Slider label="Pan" value={track.pan ?? 0} min={-1} max={1} show={(v) => (Math.abs(v) < 0.01 ? 'Centre' : `${v < 0 ? 'L' : 'R'} ${Math.round(Math.abs(v) * 100)}`)} reset={0} onChange={(pan) => set({ pan }, 'pan')} />
      <details>
        <summary>Clean up and shape</summary>
        <button className="wide" onClick={() => set({ processing: VOICE })}>Voice polish</button>
        <Slider label="Noise reduction" value={p.denoise ?? 0} min={0} max={1} show={percent} reset={0} onChange={(denoise) => process({ denoise }, 'denoise')} />
        <Check label="Remove rumble" on={!!p.highpass} onChange={(highpass) => process({ highpass })} />
        <Check label="Soften hiss" on={!!p.lowpass} onChange={(lowpass) => process({ lowpass })} />
        <Slider label="Bass" value={p.bass ?? 0} min={-12} max={12} step={1} show={(v) => `${v} dB`} reset={0} onChange={(bass) => process({ bass }, 'bass')} />
        <Slider label="Clarity" value={p.presence ?? 0} min={-12} max={12} step={1} show={(v) => `${v} dB`} reset={0} onChange={(presence) => process({ presence }, 'presence')} />
        <Check label="Even out loudness" on={!!p.compressor} onChange={(compressor) => process({ compressor })} />
      </details>
      {!original && (
        <details open={!!duck}>
          <summary>Lower under the original sound</summary>
          <Select label="Lower when" value={duck?.trigger ?? 'off'} onChange={(v) => set({ duck: v === 'off' ? undefined : { ...DUCK, ...duck, trigger: v } })}
            options={[{ id: 'off', name: 'Never' }, { id: 'original', name: 'The original is loud' }, { id: 'speech', name: 'Someone speaks (needs captions)' }]} />
          {duck && (
            <>
              <Slider label="Lower by" value={duck.amount} min={3} max={40} step={1} show={(v) => `${v} dB`} onChange={(amount) => set({ duck: { ...duck, amount } }, 'duck')} />
              {duck.trigger === 'original' && <Slider label="Louder than" value={duck.threshold} min={-60} max={-6} step={1} show={(v) => `${v} dB`} onChange={(threshold) => set({ duck: { ...duck, threshold } }, 'duck')} />}
              <Slider label="Attack" value={duck.attack} min={5} max={500} step={5} show={(v) => `${v} ms`} onChange={(attack) => set({ duck: { ...duck, attack } }, 'duck')} />
              <Slider label="Hold" value={duck.hold} min={0} max={1500} step={10} show={(v) => `${v} ms`} onChange={(hold) => set({ duck: { ...duck, hold } }, 'duck')} />
              <Slider label="Release" value={duck.release} min={20} max={2000} step={10} show={(v) => `${v} ms`} onChange={(release) => set({ duck: { ...duck, release } }, 'duck')} />
            </>
          )}
        </details>
      )}
    </div>
  )
}

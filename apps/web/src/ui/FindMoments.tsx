import { Captions, Search, Sparkles } from 'lucide-react'
import { useRef, useState } from 'react'
import { formatTime, mergeWords, parseChat, suggestHighlights, type Asset, type Reason, type Suggestion } from '@editor/core'
import { analyzeLevels, MODELS, transcribe } from '../engine/speech.ts'
import { pickFiles } from '../project.ts'
import useStore from '../store.ts'
import { Section, Select, Slider } from './controls.tsx'
import { transports } from './transport.tsx'

const REASONS: Record<Reason, string> = { loud: 'Loud', chat: 'Chat', keyword: 'Said' }

/** Looks through a whole recording for moments worth a Short. It only suggests. */
export function FindMoments({ asset, onError }: { asset: Asset; onError: (error: unknown) => void }) {
  const [count, setCount] = useState('10')
  const [before, setBefore] = useState(12)
  const [after, setAfter] = useState(8)
  const [chat, setChat] = useState<number[]>([])
  const [keywords, setKeywords] = useState('')
  const [busy, setBusy] = useState<{ text: string; done: number } | null>(null)
  const [found, setFound] = useState<Suggestion[] | null>(null)
  const [query, setQuery] = useState('')
  const stop = useRef<AbortController | null>(null)
  const words = useStore((s) => s.transcripts[asset.id])
  const { addHighlights, setWords } = useStore.getState()
  const goTo = (us: number) => { useStore.setState({ focused: 'source' }); transports.source?.goTo?.(us) }

  const work = async (text: string, run: (signal: AbortSignal) => Promise<void>) => {
    const control = stop.current = new AbortController()
    setBusy({ text, done: 0 })
    try { await run(control.signal) } catch (error) { if ((error as Error).name !== 'AbortError') onError(error) } finally { setBusy(null) }
  }
  const search = () => work('Listening to the recording', async (signal) => {
    const levels = asset.audioCodec
      ? await analyzeLevels(asset.id, asset.durationUs / 1e6, (done) => setBusy({ text: 'Listening to the recording', done }), signal) : new Float32Array()
    setFound(suggestHighlights({
      levels, chat, words, keywords: keywords.split(','), durationUs: asset.durationUs, count: Number(count), before, after,
    }))
  })
  const transcribeAll = () => work('Starting', (signal) =>
    transcribe(asset.id, 0, asset.durationUs, localStorage.getItem('speech-model') ?? MODELS[0]!.id, localStorage.getItem('speech-language') ?? 'ml',
      (text, done) => setBusy({ text, done }), (added, from, to) => setWords(asset.id, mergeWords(useStore.getState().transcripts[asset.id] ?? [], added, from, to)), signal))
  const keep = (list: Suggestion[]) => {
    addHighlights(list.map((s) => ({ assetId: asset.id, name: `${s.reasons.map((r) => REASONS[r]).join(' + ')} ${formatTime(s.peakUs).slice(0, 8)}`, inUs: s.inUs, outUs: s.outUs })))
    setFound((f) => f && f.filter((s) => !list.includes(s)))
  }
  const matches = query.trim().length > 1 && words ? words.filter((w) => w.text.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 50) : []

  return (
    <Section title="Find moments" open={false}>
      <Select label="How many" value={count} options={['5', '10', '20', '40'].map((id) => ({ id, name: id }))} onChange={setCount} />
      <Slider label="Before" value={before} min={2} max={60} step={1} show={(v) => `${v} s`} onChange={setBefore} />
      <Slider label="After" value={after} min={1} max={60} step={1} show={(v) => `${v} s`} onChange={setAfter} />
      <input className="wide" aria-label="Keywords" placeholder="Words to look for, if transcribed" value={keywords} onChange={(e) => setKeywords(e.target.value)} />
      <div className="chips">
        <button title="A live chat file saved with yt-dlp, or text with a time on each line" onClick={async () => {
          const [file] = await pickFiles('.json,.txt,.csv')
          if (!file) return
          const times = parseChat(await file.text())
          if (times.length) setChat(times)
          else onError(new Error(`"${file.name}" has no chat messages with times.`))
        }}>{chat.length ? `${chat.length} chat messages` : 'Use chat replay'}</button>
        <button disabled={!!busy || !asset.audioCodec} title="Makes the whole recording searchable. This can take a long time; you can stop and keep what is done." onClick={transcribeAll}><Captions size={14} /> Transcribe everything</button>
      </div>
      {busy
        ? <div className="task"><span>{busy.text}…</span><progress value={busy.done || undefined} /><button onClick={() => stop.current?.abort()}>Stop</button></div>
        : <button className="primary wide" onClick={search}><Sparkles size={14} /> Find moments</button>}
      {found && !found.length && <p className="dim">Nothing stood out.</p>}
      {!!found?.length && (
        <>
          <button className="wide" onClick={() => keep(found)}>Keep all {found.length}</button>
          {found.map((s) => (
            <div key={s.peakUs} className="line">
              <button className="clock" title="Watch from here" onClick={() => goTo(s.inUs)}>{formatTime(s.peakUs).slice(0, 8)}</button>
              <span className="grow dim">{s.reasons.map((r) => REASONS[r]).join(', ')}</span>
              <button onClick={() => keep([s])}>Keep</button>
            </div>
          ))}
        </>
      )}
      {!!words?.length && (
        <>
          <div className="line"><Search size={12} /><input className="grow" type="search" aria-label="Search what was said" placeholder="Search what was said" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
          {matches.map((w) => (
            <div key={w.startUs} className="line">
              <button className="clock" onClick={() => goTo(w.startUs)}>{formatTime(w.startUs).slice(0, 8)}</button><span className="grow">{w.text}</span>
              <button onClick={() => addHighlights([{ assetId: asset.id, name: w.text, inUs: Math.max(0, w.startUs - before * 1e6), outUs: Math.min(asset.durationUs, w.endUs + after * 1e6) }])}>Keep</button>
            </div>
          ))}
        </>
      )}
    </Section>
  )
}

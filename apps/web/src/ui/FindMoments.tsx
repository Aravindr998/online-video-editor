import { Captions, Search, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { create } from 'zustand'
import { formatTime, mergeWords, parseChat, suggestHighlights, type Asset, type Reason, type Suggestion } from '@editor/core'
import { analyzeChanges, analyzeLevels, findLaughter, MODELS, transcribe } from '../engine/speech.ts'
import { pickFiles } from '../project.ts'
import useStore from '../store.ts'
import { runTask, SPEECH_TASK, useTask } from '../tasks.ts'
import { Check, Section, Select, Slider } from './controls.tsx'
import { transports } from './transport.tsx'

const REASONS: Record<Reason, string> = { loud: 'Loud', chat: 'Chat', keyword: 'Said', laughter: 'Laughter', picture: 'New scene' }
/** Suggestions per recording, so they are still there after looking at another tab. */
const useFound = create<Record<string, Suggestion[] | undefined>>()(() => ({}))
const LOOK_FOR = 'look-for'

/** Looks through a whole recording for moments worth a Short. It only suggests. */
export function FindMoments({ asset, onError }: { asset: Asset; onError: (error: unknown) => void }) {
  const [count, setCount] = useState('10')
  const [before, setBefore] = useState(12)
  const [after, setAfter] = useState(8)
  const [chat, setChat] = useState<number[]>([])
  const [keywords, setKeywords] = useState('')
  const [look, setLook] = useState<{ laughter?: boolean; picture?: boolean }>(() => { try { return JSON.parse(localStorage.getItem(LOOK_FOR) ?? '{}') } catch { return {} } })
  const searching = useTask(`find-${asset.id}`)
  const speech = useTask(SPEECH_TASK)
  const busy = searching ?? speech
  const found = useFound((s) => s[asset.id])
  const setFound = (list: Suggestion[]) => useFound.setState({ [asset.id]: list })
  const [query, setQuery] = useState('')
  const words = useStore((s) => s.transcripts[asset.id])
  const { addHighlights, setWords } = useStore.getState()
  const goTo = (us: number) => { useStore.setState({ focused: 'source' }); transports.source?.goTo?.(us) }

  const lookFor = (change: typeof look) => { const next = { ...look, ...change }; setLook(next); localStorage.setItem(LOOK_FOR, JSON.stringify(next)) }
  const search = () => runTask(`find-${asset.id}`, 'Listening to the recording', async (signal, progress) => {
    const seconds = asset.durationUs / 1e6
    const levels = asset.audioCodec ? await analyzeLevels(asset.id, seconds, progress, signal) : new Float32Array()
    const laughter = look.laughter && asset.audioCodec ? await findLaughter(asset.id, levels, progress, signal) : undefined
    if (look.picture) progress(0, 'Looking through the picture')
    const changes = look.picture ? await analyzeChanges(asset.id, seconds, progress, signal) : undefined
    setFound(suggestHighlights({
      levels, laughter, changes, chat, words, keywords: keywords.split(','), durationUs: asset.durationUs, count: Number(count), before, after,
    }))
  }).catch(onError)
  const transcribeAll = () => runTask(SPEECH_TASK, 'Transcribing', (signal, progress) =>
    transcribe(asset.id, 0, asset.durationUs, localStorage.getItem('speech-model') ?? MODELS[0]!.id, localStorage.getItem('speech-language') ?? 'ml',
      (text, done) => progress(done, text), (added, from, to) => setWords(asset.id, mergeWords(useStore.getState().transcripts[asset.id] ?? [], added, from, to)), signal)).catch(onError)
  const keep = (list: Suggestion[]) => {
    addHighlights(list.map((s) => ({ assetId: asset.id, name: `${s.reasons.map((r) => REASONS[r]).join(' + ')} ${formatTime(s.peakUs).slice(0, 8)}`, inUs: s.inUs, outUs: s.outUs })))
    setFound((found ?? []).filter((s) => !list.includes(s)))
  }
  const matches = query.trim().length > 1 && words ? words.filter((w) => w.text.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 50) : []

  return (
    <Section title="Find moments" open={false}>
      <Select label="How many" value={count} options={['5', '10', '20', '40'].map((id) => ({ id, name: id }))} onChange={setCount} />
      <Slider label="Before" value={before} min={2} max={60} step={1} show={(v) => `${v} s`} onChange={setBefore} />
      <Slider label="After" value={after} min={1} max={60} step={1} show={(v) => `${v} s`} onChange={setAfter} />
      <Check label="Laughter" on={!!look.laughter} title="Listens to the loudest parts. Runs on this computer; a sound model of about 60 MB is downloaded once from huggingface.co." onChange={(laughter) => lookFor({ laughter })} />
      <Check label="Big changes in the picture" on={!!look.picture} title="New scenes, deaths, menus. Reads through the recording once, which takes a while for a long one." onChange={(picture) => lookFor({ picture })} />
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
        ? <div className="task"><span>{busy.name}…</span><progress value={busy.done || undefined} /><button onClick={busy.cancel}>Stop</button></div>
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

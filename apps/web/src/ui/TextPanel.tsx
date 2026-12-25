import { Captions, Clock, Download, ImagePlus, Trash2, Type, Upload } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  addImage, addText, CAPTION_PRESETS, formatSubtitles, framesToUs, linesToWords, mergeWords, parseSubtitles, spokenRanges, wordsToSource,
  type CaptionMode, type CaptionSettings, type Cue, type TextAnimation, type TextStyle,
} from '@editor/core'
import { FONT_NAMES } from '../engine/fonts.ts'
import { LANGUAGES, MODELS, transcribe } from '../engine/speech.ts'
import { addToLibrary, pickFiles, saveAs } from '../project.ts'
import useStore, { captionsOf, editAndSelect, useActiveSequence } from '../store.ts'
import { runTask, SPEECH_TASK, useTask } from '../tasks.ts'
import { Check, ColorField, percent, Section, Select, Slider } from './controls.tsx'
import { program } from './ProgramMonitor.tsx'
import { playhead } from './transport.tsx'
import { WordTiming } from './WordTiming.tsx'

const MODES: { id: CaptionMode; name: string }[] = [
  { id: 'highlight', name: 'Light up the word' }, { id: 'karaoke', name: 'Karaoke' }, { id: 'box', name: 'Box behind the word' }, { id: 'words', name: 'Word by word' }, { id: 'plain', name: 'Plain' },
]
export const ANIMATIONS: { id: TextAnimation; name: string }[] = [
  { id: 'none', name: 'None' }, { id: 'pop', name: 'Pop in' }, { id: 'bounce', name: 'Bounce in' }, { id: 'fade', name: 'Fade' }, { id: 'slide', name: 'Slide up' }, { id: 'typewriter', name: 'Typewriter' },
]

export function StyleFields({ style, onChange }: { style: TextStyle; onChange: (style: TextStyle) => void }) {
  const library = useStore((s) => s.library)
  const set = (change: Partial<TextStyle>) => onChange({ ...style, ...change })
  const fonts = [...FONT_NAMES.map((id) => ({ id, name: id })), ...library.filter((i) => i.kind === 'font').map(({ id, name }) => ({ id, name }))]
  return (
    <>
      <Select label="Font" value={style.font} options={fonts} onChange={(font) => set({ font })} />
      <button className="wide" onClick={async () => { const [file] = await pickFiles('.ttf,.otf,.woff,.woff2'); if (file) set({ font: (await addToLibrary(file)).id }) }}>Add your own font</button>
      <Slider label="Size" value={style.size} min={24} max={240} step={1} show={String} onChange={(size) => set({ size })} />
      <ColorField label="Color" value={style.color} onChange={(color) => set({ color })} />
      <ColorField label="Spoken word" value={style.highlight} onChange={(highlight) => set({ highlight })} />
      <Slider label="Outline" value={style.outline} min={0} max={40} step={1} show={String} onChange={(outline) => set({ outline })} />
      <ColorField label="Outline color" value={style.outlineColor} onChange={(outlineColor) => set({ outlineColor })} />
      <Slider label="Shadow" value={style.shadow} min={0} max={1} show={percent} onChange={(shadow) => set({ shadow })} />
      <Check label="Background box" on={!!style.background} onChange={(on) => set({ background: on ? '#000000b0' : null })} />
      {style.background && <ColorField label="Box color" value={style.background} onChange={(c) => set({ background: `${c}d0` })} />}
      <Check label="ALL CAPS" on={style.uppercase} onChange={(uppercase) => set({ uppercase })} />
    </>
  )
}

export function TextPanel({ onError }: { onError: (error: unknown) => void }) {
  const sequence = useActiveSequence()
  const transcripts = useStore((s) => s.transcripts)
  const connected = useStore((s) => s.connected)
  const { edit, setWords } = useStore.getState()
  const [language, setLanguage] = useState(() => localStorage.getItem('speech-language') ?? 'ml')
  const [model, setModel] = useState(() => localStorage.getItem('speech-model') ?? MODELS[0]!.id)
  const busy = useTask(SPEECH_TASK)
  const plan = useMemo(() => sequence && captionsOf(sequence.captions ? sequence : { ...sequence, captions: CAPTION_PRESETS[0]!.settings }, transcripts), [sequence, transcripts])
  if (!sequence) return <p className="dim">Open a Short to add text.</p>

  const captions = sequence.captions
  const setCaptions = (change: Partial<CaptionSettings>, key = 'captions') => edit((q) => ({ ...q, captions: { ...(q.captions ?? CAPTION_PRESETS[0]!.settings), ...change } }), key)
  const ranges = spokenRanges(sequence)
  const chosenModel = MODELS.find((m) => m.id === model) ?? MODELS[0]!

  const listen = () => {
    localStorage.setItem('speech-language', language)
    localStorage.setItem('speech-model', chosenModel.id)
    runTask(SPEECH_TASK, 'Transcribing', async (signal, progress) => {
      let found = 0
      for (const { assetId, fromUs, toUs } of ranges) {
        await transcribe(assetId, fromUs, toUs, chosenModel.id, language, (text, done) => progress(done, text), (words, from, to) => {
          found += words.length
          setWords(assetId, mergeWords(useStore.getState().transcripts[assetId] ?? [], words, from, to))
        }, signal)
      }
      if (!found) throw new Error('No speech was found in this Short.')
      if (!useStore.getState().sequences.find((q) => q.id === sequence.id)?.captions) {
        useStore.setState((s) => ({ sequences: s.sequences.map((q) => (q.id === sequence.id ? { ...q, captions: CAPTION_PRESETS[0]!.settings } : q)) }))
      }
    }).catch(onError)
  }
  const importFile = async () => {
    const [file] = await pickFiles('.srt,.vtt')
    if (!file) return
    const lines = parseSubtitles(await file.text())
    if (!lines.length) return onError(new Error(`"${file.name}" has no subtitles that can be read.`))
    const added = wordsToSource(sequence, linesToWords(lines))
    if (!Object.keys(added).length) return onError(new Error('None of the subtitles fall inside this Short.'))
    for (const { assetId, fromUs, toUs } of ranges) setWords(assetId, mergeWords(useStore.getState().transcripts[assetId] ?? [], added[assetId] ?? [], fromUs, toUs))
    if (!captions) setCaptions({})
  }
  const save = (format: 'srt' | 'vtt') => saveAs(new Blob([formatSubtitles(plan!.cues, sequence, format)], { type: 'text/plain' }), `${sequence.name}.${format}`)

  return (
    <>
      <Section title="Add">
        <div className="chips">
          <button onClick={() => editAndSelect((q) => addText(q, playhead.frame, 'Your text', CAPTION_PRESETS[0]!.settings.style, 'pop'))}><Type size={14} /> Text</button>
          <button onClick={async () => {
            try {
              for (const file of await pickFiles('image/*', true)) {
                const item = await addToLibrary(file)
                editAndSelect((q) => addImage(q, playhead.frame, item.id, item.width!, item.height!))
              }
            } catch (error) { onError(error) }
          }}><ImagePlus size={14} /> Image or GIF</button>
          {['😂', '💀', '🔥', '😱', '❤️', '👀'].map((e) => <button key={e} onClick={() => editAndSelect((q) => addText(q, playhead.frame, e, { ...CAPTION_PRESETS[1]!.settings.style, size: 200, outline: 0 }, 'pop'))}>{e}</button>)}
        </div>
      </Section>
      <Section title="Captions">
        <Select label="Language" value={language} options={LANGUAGES} onChange={setLanguage} />
        <Select label="Quality" value={chosenModel.id} options={MODELS} onChange={setModel} />
        {busy
          ? <div className="task"><span>{busy.name}…</span><progress value={busy.done || undefined} /><button onClick={busy.cancel}>Stop</button></div>
          : <button className="primary wide" disabled={ranges.some((r) => !connected[r.assetId])} title={`Runs on this computer. The model (about ${chosenModel.megabytes} MB) is downloaded once from huggingface.co.`} onClick={listen}>
              <Captions size={14} /> Make captions</button>}
        <div className="chips">
          <button onClick={importFile}><Upload size={14} /> Open SRT</button>
          {!!plan?.cues.length && <><button onClick={() => save('srt')}><Download size={14} /> SRT</button><button onClick={() => save('vtt')}><Download size={14} /> VTT</button></>}
        </div>
      </Section>
      {!!plan?.cues.length && (
        <>
          <Section title="Style">
            <Check label="Show captions" on={!!captions && !captions.hidden} onChange={(on) => setCaptions({ hidden: !on })} />
            <div className="chips">{CAPTION_PRESETS.map((p) => <button key={p.id} onClick={() => setCaptions({ ...p.settings, y: captions?.y ?? p.settings.y })}>{p.name}</button>)}</div>
            {captions && (
              <>
                <Select label="Words" value={captions.mode} options={MODES} onChange={(mode) => setCaptions({ mode })} />
                <Select label="Appear" value={captions.animation} options={ANIMATIONS.filter((a) => a.id !== 'typewriter')} onChange={(animation) => setCaptions({ animation })} />
                <Slider label="Words at once" value={captions.maxWords} min={1} max={10} step={1} show={String} onChange={(maxWords) => setCaptions({ maxWords })} />
                <Slider label="Height" value={captions.y} min={0.05} max={0.95} show={percent} onChange={(y) => setCaptions({ y })} />
                <StyleFields style={captions.style} onChange={(style) => setCaptions({ style })} />
              </>
            )}
          </Section>
          <Section title="Words">
            <p className="dim">Click a time to go there. Corrections apply to every Short from this recording.</p>
            {plan.cues.map((cue) => <CueRow key={`${cue.words[0]!.assetId}${cue.words[0]!.index}`} cue={cue} seconds={framesToUs(cue.startFrame, sequence.fps) / 1e6} />)}
          </Section>
        </>
      )}
    </>
  )
}

/** One caption. Editing keeps the timing of the words that were there. */
function CueRow({ cue, seconds }: { cue: Cue; seconds: number }) {
  const original = cue.words.map((w) => w.text).join(' ')
  const [text, setText] = useState(original)
  const [timing, setTiming] = useState(false)
  useEffect(() => setText(original), [original])
  const write = (next: string) => {
    if (next.trim() === original) return
    const { transcripts, setWords } = useStore.getState()
    const { assetId } = cue.words[0]!
    const words = transcripts[assetId]!
    const old = cue.words.map((w) => words[w.index]!)
    const typed = next.split(/\s+/).filter(Boolean)
    const replacement = typed.length === old.length
      ? old.map((w, i) => ({ ...w, text: typed[i]! }))
      : linesToWords(typed.length ? [{ startUs: old[0]!.startUs, endUs: old.at(-1)!.endUs, text: typed.join(' ') }] : [])
    const gone = new Set(old)
    setWords(assetId, [...words.filter((w) => !gone.has(w)), ...replacement].sort((a, b) => a.startUs - b.startUs))
  }
  return (
    <>
    <div className="line cue">
      <button className="clock" title="Go to this caption" onClick={() => program.player?.seek(cue.startFrame)}>{seconds.toFixed(1)}</button>
      <input className="grow" aria-label={`Caption at ${seconds.toFixed(1)} seconds`} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => write(text)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      <button className="icon" aria-pressed={timing} title="Change when each word is said" onClick={() => setTiming(!timing)}><Clock size={12} /></button>
      <button className="icon" title="Remove this caption" onClick={() => write('')}><Trash2 size={12} /></button>
    </div>
    {timing && <WordTiming cue={cue} />}
    </>
  )
}

import { Crop, Expand, Frame, LayoutPanelTop, Maximize, Repeat, RotateCcw, SquareSplitHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { formatTime, framesToUs, hasShortsLayout, sequenceAssetId, sequenceAssetIds, type Sequence } from '@editor/core'
import { ProgramPlayer } from '../engine/ProgramPlayer.ts'
import { copiesFor, useCopies, useLightCopies } from '../engine/lightCopies.ts'
import { getFile } from '../engine/media.ts'
import useStore, { captionsOf, setSafeAreas, USUAL_SAFE, useActiveSequence } from '../store.ts'
import { CanvasTools } from './CanvasTools.tsx'
import { openMenu } from './ContextMenu.tsx'
import { FramingBar, FramingOverlay, useGameplayClip } from './FramingControls.tsx'
import { focusMonitor, playhead, TransportButtons, transports } from './transport.tsx'

/** Shared with the crop editor, which shows the same decoded frame uncropped. */
export const program: { player: ProgramPlayer | null } = { player: null }

/** Fills the whole screen with the program monitor, or goes back. */
export const toggleFullscreen = () => {
  if (document.fullscreenElement) void document.exitFullscreen()
  else document.querySelector('.program')?.requestFullscreen().catch(() => {})
}

export function ProgramMonitor({ onReconnect }: { onReconnect: (assetId: string) => void }) {
  const sequence = useActiveSequence()
  const assetId = sequence && sequenceAssetId(sequence)
  const connected = useStore((s) => !!sequence && !!assetId && sequenceAssetIds(sequence).every((id) => s.connected[id]))
  const missing = useStore((s) => sequence && sequenceAssetIds(sequence).find((id) => !s.connected[id]))
  const transcripts = useStore((s) => s.transcripts)
  const copies = useCopies()
  const view = useStore((s) => s.view)
  const setView = (change: Partial<typeof view>) => useStore.setState((s) => ({ view: { ...s.view, ...change } }))
  const focused = useStore((s) => s.focused === 'program')
  const cropping = useStore((s) => s.croppingSequenceId !== null && s.croppingSequenceId === s.activeSequenceId)
  const stage = useRef<HTMLDivElement>(null)
  const slider = useRef<HTMLInputElement>(null)
  const clock = useRef<HTMLSpanElement>(null)
  const current = useRef<Sequence | null>(null)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const asset = useStore((s) => (assetId ? s.assets[assetId] : undefined))
  const gameplay = useGameplayClip(sequence)
  const [onlyThis, setOnlyThis] = useState(false)
  current.current = sequence

  useEffect(() => {
    // Created here, not in JSX: a canvas can hand control to a worker only once.
    const canvas = document.createElement('canvas')
    stage.current!.prepend(canvas)
    const player = program.player = new ProgramPlayer(canvas)
    player.onPlaying = (on) => { playhead.playing = on; setPlaying(on) }
    player.onError = setFailed
    player.onSettled = (settled) => { canvas.dataset.settled = String(settled) }
    player.onFrame = (frame) => {
      playhead.set(frame)
      if (slider.current) slider.current.value = String(frame)
      if (clock.current && current.current) clock.current.textContent = formatTime(framesToUs(frame, current.current.fps))
    }
    transports.program = {
      toggle: () => { transports.source?.pause(); player.toggle() },
      pause: () => player.pause(),
      step: (frames) => { player.pause(); player.seek(player.frame + frames) },
      skip: (direction) => {
        const second = current.current ? current.current.fps.num / current.current.fps.den : 60
        if (direction > 0 && !player.playing) { transports.source?.pause(); player.toggle() } else player.seek(player.frame + direction * second)
      },
    }
    return () => {
      player.dispose()
      canvas.remove()
      program.player = null
      delete transports.program
    }
  }, [])

  useEffect(() => {
    setFailed(null)
    if (!sequence || !assetId || !connected) return program.player!.clear()
    const ids = sequenceAssetIds(sequence)
    const { assets } = useStore.getState()
    program.player!.setSequence(sequence, Object.fromEntries(ids.map((id) => [id, assets[id]!])), Object.fromEntries(ids.map((id) => [id, getFile(id)])), captionsOf(sequence, transcripts), copiesFor(ids, copies))
  }, [sequence, assetId, connected, transcripts, copies])
  useEffect(() => program.player!.setView(view.scale, view.plain), [view.scale, view.plain])

  useEffect(() => setOnlyThis(false), [sequence?.id])
  const hasCopies = !!sequence && Object.keys(copiesFor(sequenceAssetIds(sequence), { ...copies, on: true })).length > 0

  return (
    <section className={`monitor program ${focused ? 'focused' : ''}`} onPointerDown={() => focusMonitor('program')}>
      <header>
        Program <span className="dim">{sequence?.name}</span>
        {sequence && (hasShortsLayout(sequence)
          ? <button aria-pressed={cropping} disabled={!connected} onClick={() => useStore.setState({ croppingSequenceId: cropping ? null : sequence.id })}><Crop size={14} /> Facecam crop</button>
          : <button className="primary" title="Facecam on top, gameplay below" disabled={!connected} onClick={useStore.getState().applyLayout}><LayoutPanelTop size={14} /> Create Shorts Layout</button>)}
        {sequence && (
          <>
            <select aria-label="Preview quality" title="Preview quality. The finished file always has full quality." value={view.scale} onChange={(e) => setView({ scale: Number(e.target.value) })}>
              <option value={1}>Full</option><option value={0.5}>Half</option><option value={0.25}>Quarter</option>
            </select>
            <button className="icon" aria-pressed={view.plain} title="Compare without effects, text and color" onClick={() => setView({ plain: !view.plain })}><SquareSplitHorizontal size={14} /></button>
            <button className="icon" aria-pressed={view.safeAreas} title="Show where apps put their buttons (G)" onClick={() => setView({ safeAreas: !view.safeAreas })}><Frame size={14} /></button>
          </>
        )}
        <button className="icon" disabled={!sequence} title="Full screen (Shift+F)" onClick={toggleFullscreen}><Expand size={14} /></button>
        <button className="icon" aria-pressed={view.single} title="Show only this monitor" onClick={() => setView({ single: !view.single })}><Maximize size={14} /></button>
      </header>
      <div className="stage" ref={stage} onContextMenu={(e) => sequence && openMenu(e, [
        { label: document.fullscreenElement ? 'Leave full screen' : 'Full screen', keys: 'Shift+F', run: toggleFullscreen },
        { label: view.single ? 'Show both monitors' : 'Show only this monitor', run: () => setView({ single: !view.single }) }, null,
        { label: view.safeAreas ? 'Hide safe areas' : 'Show safe areas', keys: 'G', run: () => setView({ safeAreas: !view.safeAreas }) },
        { label: view.plain ? 'Show effects, text and color' : 'Compare without effects', run: () => setView({ plain: !view.plain }) },
        { label: copies.on ? 'Preview from the original recording' : 'Preview from light copies', disabled: !hasCopies, run: () => useLightCopies(!copies.on) },
      ])}>
        {!sequence && <p className="notice">Create a Short from a highlight to see it here.</p>}
        {sequence && assetId && !connected && (
          <div className="notice"><button onClick={() => onReconnect(missing ?? assetId)}>Reconnect the recording</button></div>
        )}
        {sequence && asset && connected && gameplay && !failed && <FramingOverlay {...{ sequence, asset, onlyThis }} clip={gameplay} />}
        {sequence && connected && !failed && <CanvasTools sequence={sequence} />}
        {failed && <p className="notice">Playback failed: {failed}</p>}
      </div>
      {sequence && asset && connected && <FramingBar {...{ sequence, asset, onlyThis, setOnlyThis }} clip={gameplay} />}
      {sequence && view.safeAreas && (
        <div className="framing-bar safe-bar">
          <span className="dim">Covered</span>
          {(['top', 'bottom', 'right'] as const).map((side) => (
            <label key={side} title={`How much apps cover at the ${side}`}><span className="dim">{side[0]!.toUpperCase() + side.slice(1)}</span>
              <input type="range" aria-label={`Covered at the ${side}`} min={0} max={0.4} step={0.01} value={view.safe[side]} onChange={(e) => setSafeAreas({ [side]: Number(e.target.value) })} />
              <span className="clock">{Math.round(view.safe[side] * 100)}%</span></label>
          ))}
          <button className="icon" title="Usual safe areas" onClick={() => setSafeAreas(USUAL_SAFE)}><RotateCcw size={14} /></button>
        </div>
      )}
      <div className="scrub">
        <input ref={slider} type="range" aria-label="Short position" min={0} max={sequence ? sequence.durationFrames - 1 : 1} defaultValue={0}
          disabled={!sequence || !connected} onChange={(e) => program.player!.seek(Number(e.target.value))} />
      </div>
      <footer>
        <span className="clock" ref={clock}>{formatTime(0)}</span>
        <TransportButtons name="program" playing={playing} disabled={!sequence || !connected || !!failed} />
        {sequence && (
          <button className="icon" aria-pressed={!!sequence.loop} title={sequence.loop ? 'Stop repeating' : 'Repeat 3 seconds from here'} onClick={() => useStore.getState().edit((q) => {
            const { loop, ...rest } = q
            const from = Math.min(playhead.frame, q.durationFrames - 2)
            return loop ? rest : { ...rest, loop: { from, to: Math.min(q.durationFrames, from + Math.round((3 * q.fps.num) / q.fps.den)) } }
          })}><Repeat size={14} /></button>
        )}
        <span className="clock dim">{sequence && formatTime(framesToUs(sequence.durationFrames, sequence.fps))}</span>
      </footer>
    </section>
  )
}

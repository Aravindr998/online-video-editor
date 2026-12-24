import { Crop, LayoutPanelTop } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { formatTime, framesToUs, hasShortsLayout, sequenceAssetId, type Sequence } from '@editor/core'
import { ProgramPlayer } from '../engine/ProgramPlayer.ts'
import { getFile } from '../engine/media.ts'
import useStore, { useActiveSequence } from '../store.ts'
import { FramingBar, FramingOverlay, useGameplayClip } from './FramingControls.tsx'
import { focusMonitor, playhead, TransportButtons, transports } from './transport.tsx'

/** Shared with the crop editor, which shows the same decoded frame uncropped. */
export const program: { player: ProgramPlayer | null } = { player: null }

export function ProgramMonitor({ onReconnect }: { onReconnect: (assetId: string) => void }) {
  const sequence = useActiveSequence()
  const assetId = sequence && sequenceAssetId(sequence)
  const connected = useStore((s) => !!assetId && !!s.connected[assetId])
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
    program.player!.setSequence(sequence, useStore.getState().assets[assetId]!, getFile(assetId))
  }, [sequence, assetId, connected])

  useEffect(() => setOnlyThis(false), [sequence?.id])

  return (
    <section className={`monitor ${focused ? 'focused' : ''}`} onPointerDown={() => focusMonitor('program')}>
      <header>
        Program <span className="dim">{sequence?.name}</span>
        {sequence && (hasShortsLayout(sequence)
          ? <button aria-pressed={cropping} disabled={!connected} onClick={() => useStore.setState({ croppingSequenceId: cropping ? null : sequence.id })}><Crop size={14} /> Facecam crop</button>
          : <button className="primary" title="Facecam on top, gameplay below" disabled={!connected} onClick={useStore.getState().applyLayout}><LayoutPanelTop size={14} /> Create Shorts Layout</button>)}
      </header>
      <div className="stage" ref={stage}>
        {!sequence && <p className="notice">Create a Short from a highlight to see it here.</p>}
        {sequence && assetId && !connected && (
          <div className="notice"><button onClick={() => onReconnect(assetId)}>Reconnect the recording</button></div>
        )}
        {sequence && asset && connected && gameplay && !failed && <FramingOverlay {...{ sequence, asset, onlyThis }} clip={gameplay} />}
        {failed && <p className="notice">Playback failed: {failed}</p>}
      </div>
      {sequence && asset && connected && <FramingBar {...{ sequence, asset, onlyThis, setOnlyThis }} clip={gameplay} />}
      <div className="scrub">
        <input ref={slider} type="range" aria-label="Short position" min={0} max={sequence ? sequence.durationFrames - 1 : 1} defaultValue={0}
          disabled={!sequence || !connected} onChange={(e) => program.player!.seek(Number(e.target.value))} />
      </div>
      <footer>
        <span className="clock" ref={clock}>{formatTime(0)}</span>
        <TransportButtons name="program" playing={playing} disabled={!sequence || !connected || !!failed} />
        <span className="clock dim">{sequence && formatTime(framesToUs(sequence.durationFrames, sequence.fps))}</span>
      </footer>
    </section>
  )
}

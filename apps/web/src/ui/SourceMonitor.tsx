import { Flag, Layers2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { addFootage, formatTime, framesToUs, parseTime, usToFrames } from '@editor/core'
import { fileUrl } from '../engine/media.ts'
import useStore from '../store.ts'
import { focusMonitor, playhead, TransportButtons, transports } from './transport.tsx'

export function SourceMonitor({ onReconnect }: { onReconnect: (assetId: string) => void }) {
  const asset = useStore((s) => (s.activeAssetId ? s.assets[s.activeAssetId]! : null))
  const connected = useStore((s) => !!asset && !!s.connected[asset.id])
  const markInUs = useStore((s) => s.markInUs)
  const markOutUs = useStore((s) => s.markOutUs)
  const focused = useStore((s) => s.focused === 'source')
  const hasShort = useStore((s) => !!s.activeSequenceId)
  const [rate, setRate] = useState(1)
  const allHighlights = useStore((s) => s.highlights)
  const { setMark, addHighlight } = useStore.getState()
  const video = useRef<HTMLVideoElement>(null)
  const slider = useRef<HTMLInputElement>(null)
  const clock = useRef<HTMLInputElement>(null)
  /** Timestamp of the frame on screen. Marks use this, so they land exactly on source frames. */
  const shownUs = useRef(0)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)

  const show = (us: number) => {
    shownUs.current = us
    if (slider.current) slider.current.value = String(us)
    if (clock.current && clock.current !== document.activeElement) clock.current.value = formatTime(us)
  }
  /** Shows the target frame's time at once, so a mark or step right after a seek never uses the old position. */
  const seek = (us: number) => {
    if (!asset) return
    const target = Math.max(0, Math.min(asset.durationUs, us))
    video.current!.currentTime = target / 1e6
    show(framesToUs(Math.floor((target * asset.fps.num) / (asset.fps.den * 1e6) + 0.001), asset.fps))
  }

  useEffect(() => {
    const el = video.current
    if (!el || !asset) return
    setFailed(false)
    let handle = 0
    const onFrame = (_: number, meta: VideoFrameCallbackMetadata) => {
      show(Math.round(meta.mediaTime * 1e6))
      handle = el.requestVideoFrameCallback(onFrame)
    }
    handle = el.requestVideoFrameCallback(onFrame)
    transports.source = {
      toggle: () => {
        if (!el.paused) return el.pause()
        transports.program?.pause()
        el.play().catch(() => {})
      },
      pause: () => el.pause(),
      goTo: seek,
      skip: (direction) => {
        if (direction < 0) return seek(shownUs.current - 5e6)
        if (el.paused) { el.playbackRate = 1; transports.program?.pause(); el.play().catch(() => {}) }
        else el.playbackRate = el.playbackRate >= 8 ? 1 : el.playbackRate * 2
      },
      step: (frames) => {
        el.pause()
        seek(framesToUs(usToFrames(shownUs.current, asset.fps) + frames + 0.5, asset.fps))
      },
    }
    show(0)
    return () => {
      el.cancelVideoFrameCallback(handle)
      delete transports.source
    }
  }, [asset, connected])

  if (!asset) return <section className="monitor"><header>Source</header><div className="empty">Import a recording to begin. It stays on this device.</div></section>
  if (!connected) {
    return (
      <section className="monitor">
        <header>Source <span className="dim">{asset.name}</span></header>
        <div className="empty">
          <p>Your work is saved. Reconnect the recording to keep editing.</p>
          <button className="primary" onClick={() => onReconnect(asset.id)}>Reconnect {asset.name}</button>
        </div>
      </section>
    )
  }

  const percent = (us: number) => `${(us / asset.durationUs) * 100}%`
  const range = (inUs: number, outUs: number) => ({ left: percent(inUs), width: percent(outUs - inUs) })
  const highlights = allHighlights.filter((h) => h.assetId === asset.id)

  return (
    <section className={`monitor ${focused ? 'focused' : ''}`} onPointerDown={() => focusMonitor('source')}>
      <header>Source <span className="dim">{asset.name}</span></header>
      <div className="stage">
        <video ref={video} src={fileUrl(asset.id)} preload="auto" playsInline
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={() => setFailed(true)}
          onRateChange={(e) => setRate(e.currentTarget.playbackRate)} />
        {rate !== 1 && playing && <span className="badge">{rate}×</span>}
        {failed && <p className="notice">This browser can't play this recording. Try an MP4 with H.264, VP9 or AV1 video.</p>}
      </div>
      <div className="scrub">
        <input ref={slider} type="range" aria-label="Source position" min={0} max={asset.durationUs} step={1} defaultValue={0}
          onChange={(e) => seek(Number(e.target.value))} />
        <div className="ranges">
          {highlights.map((h) => <i key={h.id} className="saved" style={{ ...range(h.inUs, h.outUs), background: h.color }} />)}
          {markInUs !== null && <i className="mark" style={range(markInUs, markOutUs ?? markInUs)} />}
          {markInUs === null && markOutUs !== null && <i className="mark" style={range(markOutUs, markOutUs)} />}
        </div>
      </div>
      <footer>
        <input ref={clock} className="clock" aria-label="Go to time" title="Type a time and press Enter" defaultValue={formatTime(0)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            const us = parseTime(e.currentTarget.value)
            e.currentTarget.blur()
            if (us !== null) seek(us)
          }} />
        <TransportButtons name="source" playing={playing} disabled={failed} />
        <div className="marks">
          <button title="Mark in (I)" onClick={() => setMark('in', shownUs.current)}>In {markInUs !== null && formatTime(markInUs)}</button>
          <button title="Mark out (O)" onClick={() => markOut(shownUs.current)}>Out {markOutUs !== null && formatTime(markOutUs)}</button>
          <button className="primary" title="Save the marked range" disabled={markInUs === null || markOutUs === null} onClick={addHighlight}>
            <Flag size={14} /> Add highlight
          </button>
          {hasShort && (
            <button className="icon" title="Lay the marked range over the open Short, at its playhead" disabled={markInUs === null || markOutUs === null}
              onClick={() => useStore.getState().edit((q) => addFootage(q, playhead.frame, asset, markInUs!, markOutUs!))}><Layers2 size={14} /></button>
          )}
        </div>
      </footer>
    </section>
  )

  function markOut(us: number) {
    // The frame on screen is included, so the range ends where that frame ends.
    setMark('out', Math.min(asset!.durationUs, us + framesToUs(1, asset!.fps)))
  }
}

export function markFromKeyboard(edge: 'in' | 'out') {
  document.querySelector<HTMLButtonElement>(`.marks button[title^="Mark ${edge}"]`)?.click()
}

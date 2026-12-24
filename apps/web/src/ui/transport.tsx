import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'
import useStore, { type MonitorName } from '../store.ts'

/** What each monitor lets buttons and the keyboard do. Lives outside React: it changes nothing on screen. */
export interface Transport { toggle(): void; pause(): void; step(frames: number): void; /** J and L: -1 goes back a little, 1 plays or goes faster. */ skip(direction: number): void; goTo?(us: number): void }
export const transports: Partial<Record<MonitorName, Transport>> = {}

/** Playhead of the open Short. Outside React, because it changes on every frame. */
export const playhead = {
  frame: 0,
  playing: false,
  listeners: new Set<(frame: number) => void>(),
  set(frame: number) {
    this.frame = frame
    this.listeners.forEach((listener) => listener(frame))
  },
}

export function focusMonitor(name: MonitorName) {
  useStore.setState({ focused: name })
}

export function TransportButtons({ name, playing, disabled }: { name: MonitorName; playing: boolean; disabled: boolean }) {
  return (
    <div className="transport">
      <button className="icon" title="Previous frame (←)" disabled={disabled} onClick={() => transports[name]?.step(-1)}><ChevronLeft size={16} /></button>
      <button className="icon" title={playing ? 'Pause (Space)' : 'Play (Space)'} disabled={disabled} onClick={() => transports[name]?.toggle()}>
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
      <button className="icon" title="Next frame (→)" disabled={disabled} onClick={() => transports[name]?.step(1)}><ChevronRight size={16} /></button>
    </div>
  )
}

import { allClips, formatTime, framesToUs, sequenceAssetId } from '@editor/core'
import { estimateBytes, outputOf } from '../engine/support.ts'
import { X } from 'lucide-react'
import useStore, { useActiveSequence } from '../store.ts'
import { useTasks } from '../tasks.ts'

const SAVE = { idle: '', saving: 'Saving…', saved: 'Saved', error: 'Unsaved changes' }
const rate = (fps: { num: number; den: number }) => `${Number((fps.num / fps.den).toFixed(2))} fps`
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`)

/** Facts about the open Short, what is selected, and the recording it comes from. */
export function StatusBar() {
  const sequence = useActiveSequence()
  const asset = useStore((s) => s.assets[(sequence && sequenceAssetId(sequence)) ?? s.activeAssetId ?? ''])
  const selection = useStore((s) => s.selection)
  const shorts = useStore((s) => s.sequences.length)
  const saveState = useStore((s) => s.saveState)
  const tasks = useTasks((s) => s.tasks)
  const output = sequence && outputOf(sequence)
  const clips = sequence ? allClips(sequence) : []
  const chosen = clips.filter((c) => selection.includes(c.id))
  const from = Math.min(...chosen.map((c) => c.startFrame))
  const to = Math.max(...chosen.map((c) => c.startFrame + c.durationFrames))
  return (
    <footer className="statusbar" aria-label="Status bar">
      {sequence && output && (
        <>
          <span title="Length of this Short"><b>{formatTime(framesToUs(sequence.durationFrames, sequence.fps))}</b></span>
          <span title="Size and frame rate of the exported file">{output.width}×{output.height} · {rate({ num: output.rate, den: 1 })}</span>
          <span title="Estimated size of the exported file">≈ {size(estimateBytes(sequence))}</span>
          <span>{clips.length} {clips.length === 1 ? 'clip' : 'clips'} · {sequence.tracks.length} tracks</span>
          {chosen.length > 0 && <span title="Selected clips and the time they cover"><b>{chosen.length} selected</b> · {formatTime(framesToUs(to - from, sequence.fps))}</span>}
        </>
      )}
      <div className="spacer" />
      {tasks.map((t) => (
        <span key={t.key} className="job" role="status" title={`${t.name}. Keep this tab open.`}>
          <span>{t.name}</span><progress value={t.done || undefined} />{t.done > 0 && <span>{Math.floor(t.done * 100)}%</span>}
          <button className="icon tiny" title={`Stop: ${t.name}`} onClick={t.cancel}><X size={11} /></button>
        </span>
      ))}
      {asset && (
        <span className="file" title={`Recording: ${asset.name}`}>
          {asset.name} · {asset.width}×{asset.height} · {rate(asset.fps)} · {asset.videoCodec}{asset.audioCodec ? `/${asset.audioCodec}` : ', no sound'} · {formatTime(asset.durationUs)} · {size(asset.size)}
        </span>
      )}
      {shorts > 0 && <span>{shorts} {shorts === 1 ? 'Short' : 'Shorts'}</span>}
      {saveState !== 'idle' && <span>{SAVE[saveState]}</span>}
    </footer>
  )
}

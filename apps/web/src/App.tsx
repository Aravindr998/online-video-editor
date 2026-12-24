import { Download, Redo2, Undo2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { audioClips, sequenceAssetId, splitClips, deleteClips } from '@editor/core'
import { chooseDestination, clearOldExports, startExport } from './engine/exportShort.ts'
import { pickVideo } from './engine/media.ts'
import { exportProblem } from './engine/support.ts'
import { importRecording, reconnect, saveNow } from './project.ts'
import useStore, { useActiveSequence } from './store.ts'
import { CropEditor } from './ui/CropEditor.tsx'
import { ProgramMonitor } from './ui/ProgramMonitor.tsx'
import { ProjectBar } from './ui/ProjectBar.tsx'
import { Sidebar } from './ui/Sidebar.tsx'
import { markFromKeyboard, SourceMonitor } from './ui/SourceMonitor.tsx'
import { Timeline, timelineView } from './ui/Timeline.tsx'
import { playhead, transports } from './ui/transport.tsx'

type Status = { kind: 'error' | 'info'; text: string } | null

export function App({ notice }: { notice: string | null }) {
  const sequence = useActiveSequence()
  const cropping = useStore((s) => s.croppingSequenceId !== null && s.croppingSequenceId === s.activeSequenceId)
  const asset = useStore((s) => { const id = sequence && sequenceAssetId(sequence); return id ? s.assets[id]! : null })
  const [status, setStatus] = useState<Status>(notice ? { kind: 'error', text: notice } : null)
  const [importing, setImporting] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const cancel = useRef<(() => void) | null>(null)
  const exporting = progress !== null
  const canUndo = useStore((s) => !!s.activeSequenceId && !!s.history[s.activeSequenceId]?.past.length)
  const canRedo = useStore((s) => !!s.activeSequenceId && !!s.history[s.activeSequenceId]?.future.length)
  const { undo, redo } = useStore.getState()
  const connected = useStore((s) => !!asset && !!s.connected[asset.id])
  const fail = (error: unknown) => setStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) })

  useEffect(() => { clearOldExports().catch(() => {}) }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        return void saveNow()
      }
      const target = e.target as HTMLElement
      if (document.querySelector('dialog[open]')) return
      if (target.matches('input:not([type=range]), textarea')) return
      const store = useStore.getState()
      const command = e.metaKey || e.ctrlKey
      if (command && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault()
        return e.shiftKey || e.key.toLowerCase() === 'y' ? store.redo() : store.undo()
      }
      if (command || e.altKey) return
      const monitor = transports[useStore.getState().focused]
      const actions: Record<string, () => void> = {
        ' ': () => monitor?.toggle(),
        ArrowLeft: () => monitor?.step(e.shiftKey ? -10 : -1),
        ArrowRight: () => monitor?.step(e.shiftKey ? 10 : 1),
        i: () => markFromKeyboard('in'),
        o: () => markFromKeyboard('out'),
        s: () => store.edit((q) => splitClips(q, playhead.frame, store.selection)),
        Delete: () => store.selection.length && store.edit((q) => deleteClips(q, store.selection, store.ripple || e.shiftKey)),
        Backspace: () => actions.Delete!(),
        '+': () => timelineView.zoom(1.5),
        '=': () => timelineView.zoom(1.5),
        '-': () => timelineView.zoom(1 / 1.5),
        f: () => timelineView.fit(),
        Escape: () => useStore.setState({ selection: [] }),
      }
      const action = actions[e.key.length === 1 ? e.key.toLowerCase() : e.key]
      if (!action) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Closing the tab usually hides it first, which is the last reliable moment to save.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') void saveNow() }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [])

  const unsaved = useStore((s) => s.saveState === 'saving' || s.saveState === 'error')
  useEffect(() => {
    if (!unsaved && !exporting) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved, exporting])

  const onImport = async () => {
    try {
      const picked = await pickVideo()
      if (!picked) return
      setImporting(true)
      setStatus(null)
      await importRecording(picked)
    } catch (error) { fail(error) } finally { setImporting(false) }
  }

  const onReconnect = async (assetId: string) => {
    try {
      setStatus(null)
      await reconnect(assetId)
    } catch (error) { fail(error) }
  }

  const onExport = async () => {
    if (!sequence || !asset) return
    try {
      const destination = await chooseDestination(sequence.name)
      if (!destination) return
      setStatus(null)
      setProgress(0)
      const problem = await exportProblem(sequence.width, sequence.height, sequence.fps, audioClips(sequence).length > 0)
      if (problem) throw new Error(problem)
      transports.source?.pause()
      transports.program?.pause()
      cancel.current = startExport(sequence, asset, destination, (event) => {
        if (event.type === 'progress') return setProgress(event.frame / event.total)
        setProgress(null)
        cancel.current = null
        if (event.type === 'done') setStatus({ kind: 'info', text: `Exported ${destination.name}` })
        if (event.type === 'canceled') setStatus({ kind: 'info', text: 'Export canceled' })
        if (event.type === 'error') fail(`Export failed: ${event.message}`)
      })
    } catch (error) { setProgress(null); fail(error) }
  }

  return (
    <div className="app">
      <nav>
        <b>Shorts Editor</b>
        <ProjectBar disabled={exporting || importing} onError={fail} />
        {status && (
          <span role={status.kind === 'error' ? 'alert' : 'status'} className={`status ${status.kind}`}>
            {status.text}<button className="icon" title="Dismiss" onClick={() => setStatus(null)}><X size={12} /></button>
          </span>
        )}
        <div className="spacer" />
        <button className="icon" title="Undo (Ctrl/Cmd+Z)" disabled={!canUndo} onClick={undo}><Undo2 size={15} /></button>
        <button className="icon" title="Redo (Ctrl/Cmd+Shift+Z)" disabled={!canRedo} onClick={redo}><Redo2 size={15} /></button>
        {exporting
          ? <>
              <span className="dim">Keep this tab open</span>
              <progress value={progress} aria-label="Export progress" /><span className="clock">{Math.floor(progress * 100)}%</span>
              <button onClick={() => cancel.current?.()}>Cancel</button>
            </>
          : <button className="primary" title="1080×1920 H.264 MP4" disabled={!sequence || !connected} onClick={onExport}><Download size={14} /> Export</button>}
      </nav>
      <Sidebar importing={importing} onImport={onImport} onReconnect={onReconnect} />
      <main>
        <div className={cropping && connected ? 'hidden' : 'slot'}><SourceMonitor onReconnect={onReconnect} /></div>
        {cropping && sequence && asset && connected && <div className="slot"><CropEditor sequence={sequence} asset={asset} /></div>}
        <div className="slot"><ProgramMonitor onReconnect={onReconnect} /></div>
      </main>
      <Timeline connected={connected} />
    </div>
  )
}

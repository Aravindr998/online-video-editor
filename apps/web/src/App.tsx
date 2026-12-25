import { Download, Files, Info, Keyboard, Redo2, Settings2, Undo2, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { sequenceAssetId, sequenceAssetIds } from '@editor/core'
import { onKeyDown } from './commands.ts'
import { chooseDestination, chooseFolder, clearOldExports } from './engine/exportShort.ts'
import { loadCopies } from './engine/lightCopies.ts'
import { pickVideo, type Picked } from './engine/media.ts'
import { enqueue, isBusy, useQueue } from './exportQueue.ts'
import { addFiles, dropItem, importRecording, reconnect, saveNow } from './project.ts'
import useStore, { useActiveSequence } from './store.ts'
import { useTasks } from './tasks.ts'
import { applyUpdate, hasUpdate, onUpdate } from './updates.ts'
import { ContextMenu } from './ui/ContextMenu.tsx'
import { CropEditor } from './ui/CropEditor.tsx'
import { DiagnosticsDialog, OutputDialog, ShortcutsDialog } from './ui/Dialogs.tsx'
import { Inspector } from './ui/Inspector.tsx'
import { ProgramMonitor } from './ui/ProgramMonitor.tsx'
import { ProjectBar } from './ui/ProjectBar.tsx'
import { QueueStatus } from './ui/QueuePanel.tsx'
import { Sidebar } from './ui/Sidebar.tsx'
import { SourceMonitor } from './ui/SourceMonitor.tsx'
import { Splitter, usePanelWidths } from './ui/Splitter.tsx'
import { StatusBar } from './ui/StatusBar.tsx'
import { Timeline } from './ui/Timeline.tsx'

type Status = { kind: 'error' | 'info'; text: string } | null

export function App({ notice }: { notice: string | null }) {
  const sequence = useActiveSequence()
  const cropping = useStore((s) => s.croppingSequenceId !== null && s.croppingSequenceId === s.activeSequenceId)
  const asset = useStore((s) => { const id = sequence && sequenceAssetId(sequence); return id ? s.assets[id]! : null })
  const [status, setStatus] = useState<Status>(notice ? { kind: 'error', text: notice } : null)
  const [importing, setImporting] = useState(false)
  const [dialog, setDialog] = useState<'output' | 'shortcuts' | 'about' | null>(null)
  const [inspecting, setInspecting] = useState(true)
  const jobs = useQueue((s) => s.jobs)
  const exporting = useQueue(isBusy)
  const update = useSyncExternalStore(onUpdate, hasUpdate)
  const single = useStore((s) => s.view.single)
  const selected = useStore((s) => s.selection.length > 0)
  const sequences = useStore((s) => s.sequences)
  const allConnected = useStore((s) => s.connected)
  const isReady = (q: typeof sequences[number]) => { const ids = sequenceAssetIds(q); return ids.length > 0 && ids.every((id) => allConnected[id]) }
  const canUndo = useStore((s) => !!s.activeSequenceId && !!s.history[s.activeSequenceId]?.past.length)
  const canRedo = useStore((s) => !!s.activeSequenceId && !!s.history[s.activeSequenceId]?.future.length)
  const { undo, redo } = useStore.getState()
  const connected = !!sequence && isReady(sequence)
  const fail = (error: unknown) => setStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) })

  const panels = usePanelWidths()
  useEffect(() => {
    clearOldExports().catch(() => {})
    loadCopies(Object.keys(useStore.getState().assets)).catch(() => {})
  }, [])

  useEffect(() => {
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // One file reports in the top bar. Several have their own list.
  const only = jobs.length === 1 ? jobs[0]! : null
  const reported = useRef('')
  useEffect(() => {
    if (!only || reported.current === only.id || only.state === 'running' || only.state === 'waiting') return
    reported.current = only.id
    if (only.state === 'done') setStatus({ kind: 'info', text: `Exported ${only.name}` })
    if (only.state === 'canceled') setStatus({ kind: 'info', text: 'Export canceled' })
    if (only.state === 'failed') setStatus({ kind: 'error', text: `Export failed: ${only.message}` })
  }, [only])

  // Closing the tab usually hides it first, which is the last reliable moment to save.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') void saveNow() }
    document.addEventListener('visibilitychange', onHide)
    return () => document.removeEventListener('visibilitychange', onHide)
  }, [])

  const unsaved = useStore((s) => s.saveState === 'saving' || s.saveState === 'error')
  const working = useTasks((s) => s.tasks.length > 0)
  useEffect(() => {
    if (!unsaved && !exporting && !working) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved, exporting, working])

  const onImport = async () => {
    try {
      const picked = await pickVideo()
      if (!picked) return
      setImporting(true)
      setStatus(null)
      await importRecording(picked)
    } catch (error) { fail(error) } finally { setImporting(false) }
  }

  const onDropFiles = async (files: Promise<Picked>[], frame: number | null) => {
    try {
      setImporting(true)
      setStatus(null)
      const text = await addFiles(await Promise.all(files), frame)
      if (text) setStatus({ kind: 'info', text })
    } catch (error) { fail(error) } finally { setImporting(false) }
  }

  const onReconnect = async (assetId: string) => {
    try {
      setStatus(null)
      await reconnect(assetId)
    } catch (error) { fail(error) }
  }

  const onExport = async () => {
    if (!sequence) return
    try {
      const destination = await chooseDestination(sequence)
      if (!destination) return
      setStatus(null)
      enqueue([{ sequence, destination: async () => destination }])
    } catch (error) { fail(error) }
  }
  const waiting = sequences.filter((q) => q.status !== 'exported' && isReady(q))
  const onExportAll = async () => {
    try {
      const place = await chooseFolder()
      if (!place) return
      setStatus(null)
      enqueue(waiting.map((q) => ({ sequence: q, destination: () => place(q) })))
    } catch (error) { fail(error) }
  }

  return (
    <div className={`app ${selected && inspecting ? 'inspecting' : ''}`} style={panels.style}>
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
        <button className="icon" title="Keyboard shortcuts" onClick={() => setDialog('shortcuts')}><Keyboard size={15} /></button>
        <button className="icon" title="About this browser" onClick={() => setDialog('about')}><Info size={15} /></button>
        <button className="icon" title="Output settings" disabled={!sequence} onClick={() => setDialog('output')}><Settings2 size={15} /></button>
        {update && !exporting && <button title="Saves your project and reloads the page" onClick={applyUpdate}>Update ready</button>}
        <QueueStatus />
        {!exporting && waiting.length > 1 && <button title="Every Short that has no finished file yet, one after another" onClick={onExportAll}><Files size={14} /> Save all {waiting.length}</button>}
        {!exporting && <button className="primary" title="Write the finished video file" disabled={!sequence || !connected} onClick={onExport}><Download size={14} /> Export</button>}
      </nav>
      <Sidebar importing={importing} onImport={onImport} onReconnect={onReconnect} onError={fail} />
      <main>
        <div className={(cropping && connected) || (single && sequence) ? 'hidden' : 'slot'}><SourceMonitor onReconnect={onReconnect} /></div>
        {cropping && sequence && asset && connected && <div className="slot"><CropEditor sequence={sequence} asset={asset} /></div>}
        <div className="slot"><ProgramMonitor onReconnect={onReconnect} /></div>
      </main>
      {selected && inspecting && <Inspector onClose={() => setInspecting(false)} onError={fail} />}
      <Timeline connected={connected} importing={importing} onDropFiles={onDropFiles} onDropItem={(id, frame) => { setStatus(null); dropItem(id, frame).catch(fail) }} />
      <StatusBar />
      <Splitter side="left" width={panels.widths.left} onChange={panels.set} />
      {selected && inspecting && <Splitter side="right" width={panels.widths.right} onChange={panels.set} />}
      <ContextMenu />
      {selected && !inspecting && <button className="reopen" onClick={() => setInspecting(true)}>Inspector</button>}
      {dialog === 'output' && <OutputDialog onClose={() => setDialog(null)} />}
      {dialog === 'shortcuts' && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === 'about' && <DiagnosticsDialog onClose={() => setDialog(null)} />}
    </div>
  )
}

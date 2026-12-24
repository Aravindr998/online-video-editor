import { FolderInput, FolderKanban, Plus, Save, Trash2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Project } from '@editor/core'
import { listProjects } from '../engine/storage.ts'
import { deleteProject, newProject, openProject, openProjectFile, pickFiles, projectFile, saveAs, saveNow } from '../project.ts'
import useStore from '../store.ts'

const SAVE_LABEL = { idle: '', saving: 'Saving…', saved: 'Saved on this device', error: '' }

/** Project name, save status and the list of saved projects. */
export function ProjectBar({ disabled, onError }: { disabled: boolean; onError: (error: unknown) => void }) {
  const projectId = useStore((s) => s.projectId)
  const name = useStore((s) => s.projectName)
  const saveState = useStore((s) => s.saveState)
  const dialog = useRef<HTMLDialogElement>(null)
  const [projects, setProjects] = useState<Project[]>([])

  const show = async () => {
    try {
      await saveNow()
      setProjects(await listProjects())
      dialog.current!.showModal()
    } catch (error) { onError(error) }
  }
  const run = async (action: () => Promise<void>, close = true) => {
    try {
      await action()
      if (close) dialog.current!.close()
      else setProjects(await listProjects())
    } catch (error) {
      dialog.current!.close()
      onError(error)
    }
  }
  const remove = (p: Project) => {
    if (!confirm(`Delete "${p.name}" with its highlights and Shorts? This can't be undone. Your recordings and exported videos are kept.`)) return
    void run(() => deleteProject(p.id), false)
  }

  return (
    <>
      <button title={disabled ? 'Wait for the export to finish' : 'New, open or delete projects'} disabled={disabled} onClick={show}><FolderKanban size={14} /> Projects</button>
      <input className="project-name" aria-label="Project name" value={name} onChange={(e) => useStore.setState({ projectName: e.target.value })} />
      <span className="dim" aria-live="polite">{SAVE_LABEL[saveState]}</span>
      {saveState === 'error' && <span className="status error" role="alert">Not saved <button onClick={() => void saveNow()}>Try again</button></span>}
      <dialog ref={dialog} aria-label="Projects">
        <header>
          <b>Projects</b><div className="spacer" />
          <button title="Save this project as one file, to keep or move to another computer. Recordings are not included." onClick={() => run(async () => saveAs(await projectFile(), `${name || 'Project'}.shortsproject`), false)}><Save size={14} /> Backup</button>
          <button title="Open a project file" onClick={() => run(async () => { const [file] = await pickFiles('.shortsproject'); if (file) await openProjectFile(file) })}><FolderInput size={14} /> Open file</button>
          <button className="primary" onClick={() => run(newProject)}><Plus size={14} /> New project</button>
          <button className="icon" title="Close" onClick={() => dialog.current!.close()}><X size={14} /></button>
        </header>
        {!projects.length && <p className="dim">Projects save automatically once you import a recording.</p>}
        {projects.map((p) => (
          <div key={p.id} className="project">
            <button className="item" aria-pressed={p.id === projectId} onClick={() => run(() => openProject(p.id))}>
              <b>{p.name}</b>
              <small>{p.sequences?.length === 1 ? '1 Short' : `${p.sequences?.length ?? 0} Shorts`} · {new Date(p.updatedAt).toLocaleString()}</small>
            </button>
            <button className="icon" title={`Delete ${p.name}`} onClick={() => remove(p)}><Trash2 size={14} /></button>
          </div>
        ))}
      </dialog>
    </>
  )
}

import type { Project } from '@editor/core'

/** Projects are small JSON-like records. Handles only remember where a recording is, not its contents. */
let opening: Promise<IDBDatabase> | undefined

function open() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('shorts-editor', 2)
    request.onupgradeneeded = () => {
      const have = request.result.objectStoreNames
      if (!have.contains('projects')) request.result.createObjectStore('projects', { keyPath: 'id' })
      if (!have.contains('handles')) request.result.createObjectStore('handles')
      // Added images, sounds, fonts and colour tables. Small files, unlike recordings.
      if (!have.contains('files')) request.result.createObjectStore('files')
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
  return opening
}

async function transact<T>(mode: IDBTransactionMode, run: (projects: IDBObjectStore, handles: IDBObjectStore, files: IDBObjectStore) => IDBRequest<T> | void) {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(['projects', 'handles', 'files'], mode)
    const request = run(transaction.objectStore('projects'), transaction.objectStore('handles'), transaction.objectStore('files'))
    transaction.oncomplete = () => resolve(request?.result as T)
    transaction.onabort = () => reject(transaction.error ?? new Error('Saving was interrupted'))
  })
}

export const loadProject = (id: string) => transact<unknown>('readonly', (projects) => projects.get(id))
export const saveProject = (project: Project) => transact<unknown>('readwrite', (projects) => { projects.put(project) })
export const loadHandle = (assetId: string) => transact<FileSystemFileHandle | undefined>('readonly', (_, handles) => handles.get(assetId))
export const saveHandle = (assetId: string, handle: FileSystemFileHandle) =>
  transact<unknown>('readwrite', (_, handles) => { handles.put(handle, assetId) })
export const removeHandle = (assetId: string) => transact<unknown>('readwrite', (_, handles) => { handles.delete(assetId) })

/** Readable from workers too, which load images and fonts themselves. */
export const loadItem = (id: string) => transact<Blob | undefined>('readonly', (_, __, files) => files.get(id))
export const saveItem = (id: string, file: Blob) => transact<unknown>('readwrite', (_, __, files) => { files.put(file, id) })

export const removeItems = (ids: string[]) => transact<unknown>('readwrite', (_, __, files) => { for (const id of ids) files.delete(id) })

export async function listProjects(): Promise<Project[]> {
  const projects = await transact<Project[]>('readonly', (store) => store.getAll())
  return projects.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Also forgets recordings no other project uses. The recordings themselves are never touched. */
export async function removeProject(id: string, keep: string[] = []) {
  const others = (await listProjects()).filter((p) => p.id !== id)
  const kept = new Set([...keep, ...others.flatMap((p) => [...Object.keys(p.assets ?? {}), ...(p.library ?? []).map((i) => i.id)])])
  await transact<unknown>('readwrite', (projects, handles, files) => {
    projects.delete(id)
    for (const store of [handles, files]) {
      const keys = store.getAllKeys()
      keys.onsuccess = () => { for (const key of keys.result) if (!kept.has(String(key))) store.delete(key) }
    }
  })
}

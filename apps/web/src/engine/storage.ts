import type { Project } from '@editor/core'

/** Projects are small JSON-like records. Handles only remember where a recording is, not its contents. */
let opening: Promise<IDBDatabase> | undefined

function open() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('shorts-editor', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('projects', { keyPath: 'id' })
      request.result.createObjectStore('handles')
    }
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
  return opening
}

async function transact<T>(mode: IDBTransactionMode, run: (projects: IDBObjectStore, handles: IDBObjectStore) => IDBRequest<T> | void) {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(['projects', 'handles'], mode)
    const request = run(transaction.objectStore('projects'), transaction.objectStore('handles'))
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

export async function listProjects(): Promise<Project[]> {
  const projects = await transact<Project[]>('readonly', (store) => store.getAll())
  return projects.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Also forgets recordings no other project uses. The recordings themselves are never touched. */
export async function removeProject(id: string) {
  const kept = new Set((await listProjects()).filter((p) => p.id !== id).flatMap((p) => Object.keys(p.assets ?? {})))
  await transact<unknown>('readwrite', (projects, handles) => {
    projects.delete(id)
    const keys = handles.getAllKeys()
    keys.onsuccess = () => { for (const key of keys.result) if (!kept.has(String(key))) handles.delete(key) }
  })
}

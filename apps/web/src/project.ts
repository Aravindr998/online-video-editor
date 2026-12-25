import { addFootage, addImage, addSound, getSound, parseCube, parseProject, SCHEMA_VERSION, type LibraryItem, type Project, type Sequence } from '@editor/core'
import { findInCollection, useCollection } from './collection.ts'
import { downloadFreeSound, findFreeSound } from './engine/freeSounds.ts'
import { loadCopies } from './engine/lightCopies.ts'
import { connectFile, fingerprint, importVideo, pickVideo, type Picked } from './engine/media.ts'
import { loadSound } from './engine/mix.ts'
import { loadHandle, loadItem, loadProject, removeHandle, removeProject, saveHandle, saveItem, saveProject } from './engine/storage.ts'
import useStore, { DEFAULT_PROJECT_NAME, editAndSelect } from './store.ts'

const LAST_OPENED = 'last-project'
const SAVE_DELAY = 300
const SAVED_FIELDS = [
  'projectId', 'projectName', 'assets', 'highlights', 'sequences', 'facecamCrops',
  'transcripts', 'library', 'activeAssetId', 'activeSequenceId', 'markInUs', 'markOutUs',
] as const

let timer: ReturnType<typeof setTimeout> | undefined
let switching = false
let releaseLock = () => {}

function snapshot(): Project {
  const s = useStore.getState()
  return {
    schemaVersion: SCHEMA_VERSION, id: s.projectId, name: s.projectName.trim() || DEFAULT_PROJECT_NAME, updatedAt: Date.now(),
    assets: s.assets, highlights: s.highlights, sequences: s.sequences, facecamCrops: s.facecamCrops,
    transcripts: s.transcripts, library: s.library,
    activeAssetId: s.activeAssetId, activeSequenceId: s.activeSequenceId, markInUs: s.markInUs, markOutUs: s.markOutUs,
  }
}

useStore.subscribe((state, previous) => {
  if (switching || SAVED_FIELDS.every((key) => state[key] === previous[key])) return
  clearTimeout(timer)
  timer = setTimeout(() => void saveNow(), SAVE_DELAY)
  if (state.saveState !== 'saving') useStore.setState({ saveState: 'saving' })
})

/** Writes pending changes now. Resolves false if they could not be saved. */
export async function saveNow(): Promise<boolean> {
  if (timer === undefined && useStore.getState().saveState !== 'error') return true
  clearTimeout(timer)
  timer = undefined
  const project = snapshot()
  try {
    await saveProject(project)
    if (useStore.getState().projectId !== project.id) return true
    localStorage.setItem(LAST_OPENED, project.id)
    if (timer === undefined) useStore.setState({ saveState: 'saved' })
    return true
  } catch (error) {
    console.error(error)
    useStore.setState({ saveState: 'error' })
    return false
  }
}

/** One tab per project, so two tabs can't overwrite each other. Waits briefly, as a reloading page still holds its lock. */
async function lock(id: string): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    navigator.locks.request(`project:${id}`, { signal: AbortSignal.timeout(1000) }, () =>
      new Promise<void>((release) => resolve(release))).catch(() => resolve(null))
  })
}

async function show(state: Partial<ReturnType<typeof useStore.getState>>, release: () => void) {
  switching = true
  useStore.setState({ croppingSequenceId: null, focused: 'source', history: {}, selection: [], ...state })
  switching = false
  releaseLock()
  releaseLock = release
}

export async function newProject() {
  if (!(await saveNow())) throw new Error('The current project could not be saved, so it is still open.')
  const projectId = crypto.randomUUID()
  await show({
    projectId, projectName: DEFAULT_PROJECT_NAME, saveState: 'idle', assets: {}, highlights: [], sequences: [], facecamCrops: {}, transcripts: {}, library: [],
    activeAssetId: null, activeSequenceId: null, markInUs: null, markOutUs: null,
  }, (await lock(projectId)) ?? (() => {}))
}

export async function openProject(id: string) {
  if (id === useStore.getState().projectId) return
  if (!(await saveNow())) throw new Error('The current project could not be saved, so it is still open.')
  const release = await lock(id)
  if (!release) throw new Error('That project is open in another tab.')
  try {
    const { id: projectId, name: projectName, schemaVersion: _, updatedAt: __, ...rest } = parseProject(await loadProject(id))
    await show({ projectId, projectName, saveState: 'saved', ...rest }, release)
    localStorage.setItem(LAST_OPENED, id)
  } catch (error) {
    release()
    throw error
  }
  await reconnectSilently()
}

/** Reopens the last project. Returns a message if that wasn't possible. */
export async function restoreLastProject(): Promise<string | null> {
  const id = localStorage.getItem(LAST_OPENED)
  try {
    if (id && (await loadProject(id))) {
      await openProject(id)
      return null
    }
    await newProject()
    return null
  } catch (error) {
    await newProject().catch(() => {})
    return error instanceof Error ? error.message : String(error)
  }
}

export async function deleteProject(id: string) {
  if (id === useStore.getState().projectId) await newProject()
  const release = await lock(id)
  if (!release) throw new Error('That project is open in another tab.')
  try { await removeProject(id, useCollection.getState().sounds.map((s) => s.id)) } finally { release() }
  await loadCopies(Object.keys(useStore.getState().assets)).catch(() => {}) // Deletes those that nothing uses any more.
}

export async function importRecording(picked: Picked, show = true) {
  const asset = await importVideo(picked.file)
  await remember(asset.id, picked.handle)
  useStore.getState().addAsset(asset, show)
  // Ask the browser not to clear projects when disk space runs low. Chrome decides without a prompt.
  navigator.storage.persist().catch(() => {})
  return asset
}

/** Longer videos are livestreams: adding all of one to a Short is never what was meant. */
const MAX_WHOLE_US = 10 * 60e6

/** Lays a video over the open Short: the part marked in the source monitor, or all of it. Returns the frame where it ends. */
export function addToShort(assetId: string, frame: number, useMarks = true): number {
  const s = useStore.getState()
  const asset = s.assets[assetId]!
  const marked = useMarks && s.activeAssetId === assetId && s.markInUs !== null && s.markOutUs !== null
  if (!marked && asset.durationUs > MAX_WHOLE_US) {
    s.selectAsset(assetId)
    throw new Error(`"${asset.name}" is too long to add whole. Mark in and out on the source, then click Add to Short.`)
  }
  const [from, to] = marked ? [s.markInUs!, s.markOutUs!] : [0, asset.durationUs]
  editAndSelect((q) => addFootage(q, frame, asset, from, to))
  useStore.setState({ focused: 'program' })
  const after = useStore.getState()
  const added = after.sequences.find((q) => q.id === after.activeSequenceId)!.tracks.flatMap((t) => t.clips).find((c) => after.selection.includes(c.id))
  return added ? added.startFrame + added.durationFrames : frame
}

/** Puts a sound into a Short, cut off where the Short ends. */
export function fitSound(q: Sequence, frame: number, soundId: string): Sequence {
  const builtin = getSound(soundId)
  let item = useStore.getState().library.find((i) => i.id === soundId)
  const found = item ? undefined : findInCollection(soundId)
  if (found) {
    // From now on the project has it too, so it survives in backups and when the collection is removed.
    const { id, name, kind, durationUs, collection } = found
    item = { id, name, kind, durationUs, collection }
    useStore.setState((s) => ({ library: [...s.library, item!] }))
  }
  const us = builtin ? Math.round(builtin.seconds * 1e6) : item?.durationUs
  if (!us || !q.durationFrames) return q
  const start = Math.min(frame, q.durationFrames - 1)
  return addSound(q, start, soundId, Math.min(us, ((q.durationFrames - start) * q.fps.den * 1e6) / q.fps.num))
}

/** Puts something from the side panel into the open Short: a recording, an image, a sound, or a free sound by its address. */
export async function dropItem(id: string, frame: number) {
  const { assets, connected, library, activeSequenceId } = useStore.getState()
  const online = findFreeSound(id)
  if (online) {
    const item = await addToLibrary(await downloadFreeSound(online))
    // Downloading takes a moment. If another Short was opened meanwhile, the sound only joins the library.
    if (useStore.getState().activeSequenceId === activeSequenceId) await dropItem(item.id, frame)
    return
  }
  if (assets[id]) {
    if (!connected[id]) throw new Error(`Reconnect "${assets[id].name}" first.`)
    addToShort(id, frame)
    return
  }
  const image = library.find((i) => i.id === id && i.kind === 'image')
  editAndSelect((q) => image ? addImage(q, Math.min(frame, Math.max(0, q.durationFrames - 1)), id, image.width!, image.height!) : fitSound(q, frame, id))
  useStore.setState({ focused: 'program' })
}

/** Something a Short uses, or would use again after undo, stays. */
export function removeFromLibrary(id: string) {
  const { library, sequences, history } = useStore.getState()
  if (JSON.stringify([sequences, history]).includes(id)) throw new Error(`"${library.find((i) => i.id === id)?.name}" is used in a Short, or was a moment ago.`)
  useStore.setState({ library: library.filter((i) => i.id !== id) })
}

/**
 * Adds dropped files to the open Short: videos one after another, sounds and images where they were dropped.
 * The good ones are added even if another fails. Returns a message if there is something to explain.
 */
export async function addFiles(dropped: Picked[], frame: number | null): Promise<string | null> {
  const target = useStore.getState().activeSequenceId
  const start = frame
  let notice: string | null = null
  let failure: unknown
  for (const picked of dropped) {
    try {
      if (isLibraryFile(picked.file)) {
        const item = await addToLibrary(picked.file)
        if (start !== null && target && useStore.getState().activeSequenceId === target && (item.kind === 'sound' || item.kind === 'image')) await dropItem(item.id, start)
        else notice = `"${item.name}" was added to this project's media.`
        continue
      }
      const asset = await importRecording(picked, frame === null)
      // Reading can take a moment. If another Short was opened meanwhile, the video is only imported.
      if (frame !== null && target && useStore.getState().activeSequenceId === target) frame = addToShort(asset.id, frame, false)
    } catch (error) { failure ??= error }
  }
  if (failure) throw failure
  return notice
}

/** Being unable to remember the location only means picking the file again next time. */
const remember = async (assetId: string, handle: FileSystemFileHandle | null) => {
  if (handle) await saveHandle(assetId, handle).catch(() => {})
}

function connect(assetId: string, file: File) {
  connectFile(assetId, file)
  useStore.setState((s) => ({ connected: { ...s.connected, [assetId]: true } }))
}

/** Reconnects recordings the browser still lets us read without asking. */
async function reconnectSilently() {
  const { assets, connected } = useStore.getState()
  await Promise.all(Object.keys(assets).filter((id) => !connected[id]).map(async (id) => {
    try {
      const handle = await loadHandle(id) as any
      if ((await handle?.queryPermission({ mode: 'read' })) !== 'granted') return
      const file: File = await handle.getFile()
      if ((await fingerprint(file)) === id) connect(id, file)
    } catch { /* The reconnect button handles it. */ }
  }))
}

/** Must run straight from a click: the browser may ask for permission or show a file dialog. */
export async function reconnect(assetId: string) {
  const handle = await loadHandle(assetId).catch(() => undefined) as any
  if (handle) {
    if ((await handle.requestPermission({ mode: 'read' })) !== 'granted') {
      throw new Error('The browser needs your permission to read the recording.')
    }
    const file: File | null = await handle.getFile().catch(() => null)
    if (file && (await fingerprint(file)) === assetId) return connect(assetId, file)
    // Forget the old location, so the next click asks where the file is now.
    await removeHandle(assetId)
    throw new Error('The recording was moved, renamed or changed. Click Reconnect again to find it.')
  }
  const picked = await pickVideo()
  if (!picked) return
  if ((await fingerprint(picked.file)) !== assetId) {
    throw new Error(`"${picked.file.name}" is a different recording. Choose "${useStore.getState().assets[assetId]?.name}".`)
  }
  await remember(assetId, picked.handle)
  connect(assetId, picked.file)
}

const KINDS: [LibraryItem['kind'], RegExp][] = [
  ['image', /\.(png|jpe?g|webp|gif|avif)$/i], ['sound', /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i], ['font', /\.(ttf|otf|woff2?)$/i], ['lut', /\.cube$/i],
]
const MAX_ITEM_BYTES = 200e6
const isLibraryFile = (file: File) => KINDS.some(([, pattern]) => pattern.test(file.name))

/** Copies a small file into browser storage, so projects can use it without asking for it again. */
export async function addToLibrary(file: File): Promise<LibraryItem> {
  const kind = KINDS.find(([, pattern]) => pattern.test(file.name))?.[0]
  if (!kind) throw new Error(`"${file.name}" is not an image, sound, font or .cube file.`)
  if (file.size > MAX_ITEM_BYTES) throw new Error(`"${file.name}" is too large to add. Import long videos as recordings.`)
  const id = `${kind}-${await fingerprint(file)}`
  const known = useStore.getState().library.find((i) => i.id === id)
  if (known) return known
  const item: LibraryItem = { id, name: file.name.replace(/\.[^.]+$/, ''), kind, format: file.name.split('.').at(-1)!.toUpperCase() }
  if (kind === 'lut') parseCube(await file.text())
  if (kind === 'image') {
    const image = await createImageBitmap(file).catch(() => { throw new Error(`"${file.name}" can't be read as an image.`) })
    Object.assign(item, { width: image.width, height: image.height })
    image.close()
  }
  if (kind === 'font') await new FontFace('check', await file.arrayBuffer()).load().catch(() => { throw new Error(`"${file.name}" can't be read as a font.`) })
  await saveItem(id, file)
  if (kind === 'sound') item.durationUs = Math.round((await loadSound(id).catch(() => { throw new Error(`"${file.name}" can't be read as a sound.`) })).duration * 1e6)
  useStore.setState((s) => ({ library: [...s.library, item] }))
  return item
}

const FILE_TYPE = 'shorts-editor-project'
const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result as string)
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})
function fromBase64(url: string): Blob {
  const [head, body] = url.split(',') as [string, string]
  return new Blob([Uint8Array.from(atob(body), (c) => c.charCodeAt(0))], { type: head.slice(5, head.indexOf(';')) })
}

/** The whole project in one file, without the recordings: they are found again by their contents. */
export async function projectFile(): Promise<Blob> {
  const project = snapshot()
  const files: Record<string, string> = {}
  for (const { id } of project.library) {
    const blob = await loadItem(id)
    if (blob) files[id] = await toBase64(blob)
  }
  return new Blob([JSON.stringify({ type: FILE_TYPE, project, files })], { type: 'application/json' })
}

export async function openProjectFile(file: File) {
  let data: { type?: string; project?: unknown; files?: Record<string, string> }
  try { data = JSON.parse(await file.text()) } catch { data = {} }
  if (data.type !== FILE_TYPE) throw new Error(`"${file.name}" is not a project saved by this editor.`)
  // A new ID, so opening a backup never replaces the project it was made from.
  const project = { ...parseProject(data.project), id: crypto.randomUUID(), updatedAt: Date.now() }
  const wanted = new Set(project.library.map((i) => i.id))
  for (const [id, url] of Object.entries(data.files ?? {})) if (wanted.has(id) && !(await loadItem(id))) await saveItem(id, fromBase64(url))
  await saveProject(project)
  await openProject(project.id)
}

export function saveAs(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

/** Asks for a folder, and gives every file in it and below it. */
export const pickFolder = () => new Promise<File[]>((resolve) => {
  const input = document.createElement('input')
  input.type = 'file'
  input.webkitdirectory = true
  input.onchange = () => resolve([...(input.files ?? [])])
  input.oncancel = () => resolve([])
  input.click()
})

/** Asks for files with the ordinary file dialog. */
export const pickFiles = (accept: string, multiple = false) => new Promise<File[]>((resolve) => {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = accept
  input.multiple = multiple
  input.onchange = () => resolve([...(input.files ?? [])])
  input.oncancel = () => resolve([])
  input.click()
})

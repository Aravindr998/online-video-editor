import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { syncLocalSounds } from './collection.ts'
import { missingFeatures } from './engine/support.ts'
import { restoreLastProject } from './project.ts'
import { startUpdates } from './updates.ts'
import './styles.css'

// Every drag here uses pointer events, except media dragged from the side panel. If anything is selected, the browser would start its own drag-and-drop
// instead and cancel ours. Dragging text inside a text field still works.
addEventListener('dragstart', (e) => {
  if (!(e.target instanceof Element && e.target.closest('input, textarea, [draggable=true]'))) e.preventDefault()
})

// A file dropped anywhere but the timeline would replace the editor with that file.
for (const type of ['dragover', 'drop'] as const) {
  addEventListener(type, (e) => {
    if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'none'
  })
}

const missing = missingFeatures()
// Restore before the first render, so nothing can be edited and then replaced.
const notice = missing.length ? null : await restoreLastProject()
createRoot(document.getElementById('root')!).render(
  missing.length
    ? <div className="unsupported">
        <h1>This browser can't run the editor</h1>
        <p>It is missing: {missing.join(', ')}. Use a current version of Chrome or Edge on a computer.</p>
      </div>
    : <App notice={notice} />,
)
void startUpdates()
if (import.meta.env.DEV && !missing.length) syncLocalSounds().catch(console.warn)

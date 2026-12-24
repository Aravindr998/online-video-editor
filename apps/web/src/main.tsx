import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { missingFeatures } from './engine/support.ts'
import { restoreLastProject } from './project.ts'
import { startUpdates } from './updates.ts'
import './styles.css'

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

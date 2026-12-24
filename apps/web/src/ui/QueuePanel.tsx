import { useEffect, useState } from 'react'
import { cancelAll, isBusy, useQueue, type Job } from '../exportQueue.ts'

const LABEL: Record<Job['state'], string> = { waiting: 'Waiting', running: 'Working', done: 'Saved', failed: 'Failed', canceled: 'Stopped' }

function left(job: Job) {
  if (job.state !== 'running' || job.frame < 30) return ''
  const seconds = ((performance.now() - job.startedAt) / job.frame) * (job.sequence.durationFrames - job.frame) / 1000
  return seconds > 90 ? `${Math.round(seconds / 60)} min left` : `${Math.ceil(seconds)} s left`
}

/** Progress in the top bar, with the whole list when several files are being written. */
export function QueueStatus() {
  const jobs = useQueue((s) => s.jobs)
  const busy = useQueue(isBusy)
  const [open, setOpen] = useState(false)
  useEffect(() => { if (jobs.length > 1 && busy) setOpen(true) }, [jobs.length > 1 && busy])
  if (!jobs.length || (!busy && jobs.length === 1)) return null
  const total = jobs.reduce((n, j) => n + j.sequence.durationFrames, 0)
  const done = jobs.reduce((n, j) => n + (j.state === 'waiting' ? 0 : j.state === 'running' ? j.frame : j.sequence.durationFrames), 0) / total
  const running = jobs.find((j) => j.state === 'running')
  return (
    <>
      {busy && (
        <>
          <span className="dim">Keep this tab open</span>
          <progress value={done} aria-label="Export progress" /><span className="clock">{Math.floor(done * 100)}%</span>
          <span className="dim clock">{running && left(running)}</span>
        </>
      )}
      {jobs.length > 1 && <button onClick={() => setOpen(!open)}>{jobs.filter((j) => j.state === 'done').length} of {jobs.length} saved</button>}
      {busy && <button onClick={cancelAll}>Cancel</button>}
      {open && jobs.length > 1 && (
        <div className="queue">
          {jobs.map((j) => (
            <div key={j.id} className="line"><span className="grow">{j.name}</span>
              {j.state === 'running' ? <progress value={j.frame / j.sequence.durationFrames} /> : <span className={j.state === 'failed' ? 'status error' : 'dim'} title={j.message}>{LABEL[j.state]}{j.bytes ? `, ${(j.bytes / 1e6).toFixed(0)} MB` : ''}</span>}
            </div>
          ))}
          <button className="wide" onClick={() => setOpen(false)}>Hide</button>
        </div>
      )}
    </>
  )
}

import { create } from 'zustand'
import { sequenceAssetIds, type Sequence } from '@editor/core'
import { startExport, type Destination } from './engine/exportShort.ts'
import useStore, { captionsOf } from './store.ts'
import { transports } from './ui/transport.tsx'

export interface Job {
  id: string
  /** The Short as it was when it was queued, so editing can go on. */
  sequence: Sequence
  state: 'waiting' | 'running' | 'done' | 'failed' | 'canceled'
  frame: number
  startedAt: number
  bytes?: number
  message?: string
  destination: () => Promise<Destination>
  name: string
}
interface Queue { jobs: Job[]; cancel: (() => void) | null }

export const useQueue = create<Queue>()(() => ({ jobs: [], cancel: null }))
const change = (id: string, next: Partial<Job>) => useQueue.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...next } : j)) }))
export const isBusy = (s: Queue) => s.jobs.some((j) => j.state === 'waiting' || j.state === 'running')

export function enqueue(items: { sequence: Sequence; destination: () => Promise<Destination> }[]) {
  useQueue.setState((s) => ({
    jobs: [
      ...(isBusy(s) ? s.jobs : []),
      ...items.map(({ sequence, destination }): Job => ({ id: crypto.randomUUID(), sequence, destination, state: 'waiting', frame: 0, startedAt: 0, name: sequence.name })),
    ],
  }))
  void next()
}

/** One at a time: two would share the same encoder and finish no sooner. */
async function next() {
  const { jobs } = useQueue.getState()
  if (jobs.some((j) => j.state === 'running')) return
  const job = jobs.find((j) => j.state === 'waiting')
  if (!job) return useQueue.setState({ cancel: null })
  change(job.id, { state: 'running', startedAt: performance.now() })
  try {
    transports.source?.pause()
    transports.program?.pause()
    const { assets, transcripts } = useStore.getState()
    const destination = await job.destination()
    change(job.id, { name: destination.name })
    const cancel = startExport(job.sequence, Object.fromEntries(sequenceAssetIds(job.sequence).map((id) => [id, assets[id]!])),
      captionsOf(job.sequence, transcripts), destination, (event) => {
        if (event.type === 'progress') return change(job.id, { frame: event.frame })
        if (event.type === 'needAudio') return
        change(job.id, event.type === 'done' ? { state: 'done', bytes: event.bytes, frame: job.sequence.durationFrames }
          : event.type === 'canceled' ? { state: 'canceled' } : { state: 'failed', message: event.message })
        if (event.type === 'done') {
          useStore.setState((s) => ({ sequences: s.sequences.map((q) => (q.id === job.sequence.id ? { ...q, status: 'exported' } : q)) }))
        }
        void next()
      })
    useQueue.setState({ cancel })
  } catch (error) {
    change(job.id, { state: 'failed', message: error instanceof Error ? error.message : String(error) })
    void next()
  }
}

export function cancelAll() {
  useQueue.setState((s) => ({ jobs: s.jobs.map((j) => (j.state === 'waiting' ? { ...j, state: 'canceled' } : j)) }))
  useQueue.getState().cancel?.()
}

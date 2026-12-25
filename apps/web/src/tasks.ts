import { create } from 'zustand'

/** Long work that goes on while editing. Exports have their own queue. */
export interface Task { key: string; name: string; /** 0–1, or 0 while it can't be told. */ done: number; cancel(): void }

export const useTasks = create<{ tasks: Task[] }>()(() => ({ tasks: [] }))
/** There is one speech model, so making captions and transcribing a whole recording can't run together. */
export const SPEECH_TASK = 'speech'
export const useTask = (key: string) => useTasks((s) => s.tasks.find((t) => t.key === key))

/**
 * Runs something long, with its progress in the status bar. Resolves false if it was stopped.
 * The key names the kind of work, so a panel can find its task again after it was closed.
 */
export async function runTask(key: string, name: string, run: (signal: AbortSignal, progress: (done: number, name?: string) => void) => Promise<void>): Promise<boolean> {
  if (useTasks.getState().tasks.some((t) => t.key === key)) return false
  const control = new AbortController()
  const change = (next: Partial<Task>) => useTasks.setState((s) => ({ tasks: s.tasks.map((t) => (t.key === key ? { ...t, ...next } : t)) }))
  useTasks.setState((s) => ({ tasks: [...s.tasks, { key, name, done: 0, cancel: () => control.abort() }] }))
  try {
    await run(control.signal, (done, text) => change({ done, ...(text && { name: text }) }))
    return true
  } catch (error) {
    if ((error as Error).name === 'AbortError') return false
    throw error
  } finally { useTasks.setState((s) => ({ tasks: s.tasks.filter((t) => t.key !== key) })) }
}

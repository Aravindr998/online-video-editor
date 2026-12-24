import { saveNow } from './project.ts'

let waiting: ServiceWorker | null = null
const listeners = new Set<() => void>()
export const onUpdate = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const hasUpdate = () => !!waiting

export async function startUpdates() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const registration = await navigator.serviceWorker.register('/sw.js').catch(() => null)
  if (!registration) return
  const check = () => {
    if (!registration.waiting || !navigator.serviceWorker.controller) return
    waiting = registration.waiting
    listeners.forEach((l) => l())
  }
  check()
  registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', check))
}

export async function applyUpdate() {
  await saveNow()
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
  waiting?.postMessage('update')
}

import { useEffect, useLayoutEffect, useRef } from 'react'
import { create } from 'zustand'

export type MenuItem = { label: string; run: () => void; keys?: string | undefined; disabled?: boolean } | null
/** Null draws a line between groups. */
const useMenu = create<{ at: { x: number; y: number } | null; items: MenuItem[] }>()(() => ({ at: null, items: [] }))
const close = () => useMenu.setState({ at: null })

/** Opens a menu at the pointer. The browser's own menu stays on text fields, where people paste. */
export function openMenu(e: React.MouseEvent, items: MenuItem[]) {
  if ((e.target as HTMLElement).closest('input:not([type=range]), textarea')) return
  e.preventDefault()
  e.stopPropagation()
  useMenu.setState({ at: { x: e.clientX, y: e.clientY }, items })
}

export function ContextMenu() {
  const { at, items } = useMenu()
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!at || !el) return
    el.style.left = `${Math.max(4, Math.min(at.x, innerWidth - el.offsetWidth - 4))}px`
    el.style.top = `${Math.max(4, Math.min(at.y, innerHeight - el.offsetHeight - 4))}px`
    const before = document.activeElement as HTMLElement | null
    el.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    return () => before?.focus?.()
  }, [at])
  useEffect(() => {
    if (!at) return
    const onDown = (e: Event) => { if (!box.current?.contains(e.target as Node)) close() }
    const onKey = (e: KeyboardEvent) => {
      // While a menu is open, no shortcut may reach the timeline behind it.
      e.stopPropagation()
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); return close() }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const all = [...box.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')]
      all.at((all.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)) % all.length)?.focus()
    }
    addEventListener('pointerdown', onDown, true)
    addEventListener('keydown', onKey, true)
    addEventListener('blur', close)
    addEventListener('wheel', onDown, true)
    return () => {
      removeEventListener('pointerdown', onDown, true)
      removeEventListener('keydown', onKey, true)
      removeEventListener('blur', close)
      removeEventListener('wheel', onDown, true)
    }
  }, [at])
  if (!at) return null
  return (
    <div ref={box} className="popup context" role="menu" onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) => (item
        ? <button key={i} role="menuitem" disabled={item.disabled} onClick={() => { close(); item.run() }}><span>{item.label}</span>{item.keys && <kbd>{item.keys}</kbd>}</button>
        : <hr key={i} />))}
    </div>
  )
}

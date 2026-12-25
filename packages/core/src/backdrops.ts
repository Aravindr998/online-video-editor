import type { Background, Sequence } from './model.ts'

export type AnimatedBackground = Extract<Background, { type: 'animated' }>

/** Moving backgrounds. The renderer draws each one by its place in this list, so only add at the end. */
export const BACKDROPS: { id: string; name: string; colors: [string, string] }[] = [
  { id: 'liquid', name: 'Liquid', colors: ['#5b21d6', '#ff3d9a'] },
  { id: 'aurora', name: 'Aurora', colors: ['#12e2a3', '#6a4dff'] },
  { id: 'bokeh', name: 'Floating lights', colors: ['#2f6bff', '#ff5ad1'] },
  { id: 'stars', name: 'Star flight', colors: ['#7fb4ff', '#b06bff'] },
  { id: 'rays', name: 'Rays', colors: ['#7a1fff', '#ff7a2f'] },
  { id: 'grid', name: 'Neon grid', colors: ['#ff2fb3', '#25d5ff'] },
]

export function backdrop(style: string): AnimatedBackground {
  const found = BACKDROPS.find((b) => b.id === style) ?? BACKDROPS[0]!
  return { type: 'animated', style: found.id, colors: [...found.colors], speed: 1 }
}

/** What the renderer needs to draw a moving background at one moment. */
export interface BackdropFrame { style: number; colors: [string, string]; seconds: number }

export const backdropFrame = (background: AnimatedBackground, frame: number, fps: Sequence['fps']): BackdropFrame => ({
  style: Math.max(0, BACKDROPS.findIndex((b) => b.id === background.style)),
  colors: background.colors,
  seconds: ((frame * fps.den) / fps.num) * background.speed,
})

import type { Mask } from './model.ts'

/** The most corners the renderer takes. */
export const MAX_OUTLINE = 128
type Point = { x: number; y: number }

/** The mask as a closed shape of straight lines: x and y in turn, 0–1 of the clip's box. Empty if there is no area. */
export function maskOutline({ points, smooth }: Mask): number[] {
  const n = points.length
  if (n < 3) return []
  const steps = smooth ? Math.max(1, Math.min(12, Math.floor(MAX_OUTLINE / n))) : 1
  const result: number[] = []
  for (let i = 0; i < n && result.length < MAX_OUTLINE * 2; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n]!, points[i]!, points[(i + 1) % n]!, points[(i + 2) % n]!]
    for (let s = 0; s < steps; s++) {
      const t = s / steps
      // A curve through every point (Catmull-Rom), so the shape goes exactly where it was clicked.
      const along = (k: 'x' | 'y') => b[k] + 0.5 * t * (c[k] - a[k] + t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) + d[k] - a[k])))
      result.push(along('x'), along('y'))
    }
  }
  return result
}

/** Fewer points for a shape drawn by hand, none further than `tolerance` from the original line. */
export function simplify(points: Point[], tolerance: number): Point[] {
  if (points.length < 3) return points
  const [a, b] = [points[0]!, points.at(-1)!]
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  let [far, at] = [0, 0]
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!
    const away = length < 1e-9 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / length
    if (away > far) { far = away; at = i }
  }
  if (far <= tolerance) return [a, b]
  return [...simplify(points.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(points.slice(at), tolerance)]
}

/** A drawn line as mask points: as few as describe it well, and never too many. */
export function drawnMask(points: Point[]): Point[] {
  for (let tolerance = 0.004; ; tolerance *= 1.5) {
    const result = simplify(points, tolerance)
    // The line ends where it began, so its last point adds nothing.
    if (result.length <= 21) return result.length > 3 ? result.slice(0, -1) : result
  }
}

export const MASK_SHAPES: { id: string; name: string; mask: Mask }[] = [
  { id: 'box', name: 'Box', mask: { points: [{ x: 0.15, y: 0.15 }, { x: 0.85, y: 0.15 }, { x: 0.85, y: 0.85 }, { x: 0.15, y: 0.85 }], smooth: false, feather: 0 } },
  { id: 'oval', name: 'Oval', mask: { points: Array.from({ length: 8 }, (_, i) => ({ x: 0.5 + 0.4 * Math.cos((i * Math.PI) / 4), y: 0.5 + 0.4 * Math.sin((i * Math.PI) / 4) })), smooth: true, feather: 0 } },
  { id: 'diamond', name: 'Diamond', mask: { points: [{ x: 0.5, y: 0.05 }, { x: 0.95, y: 0.5 }, { x: 0.5, y: 0.95 }, { x: 0.05, y: 0.5 }], smooth: false, feather: 0 } },
]

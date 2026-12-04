import type { ImageClipDataRange } from '@/types/slides'

const clampPercent = (value: number): number => Math.min(100, Math.max(0, value))

const toFiniteNumber = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) ? value : null
)

/**
 * Normalize an image clip range into canonical `[[sx, sy], [ex, ey]]` percentages (0..100).
 *
 * Accepts:
 * - Canonical 2-tuple `[[sx, sy], [ex, ey]]`
 * - Object-shaped insets `{ top?, left?, right?, bottom? }` (percentages from each edge)
 * - Anything null, undefined, or malformed -> `[[0, 0], [100, 100]]`
 */
export function normalizeImageClipRange(range: unknown): ImageClipDataRange {
  if (Array.isArray(range) && range.length >= 2) {
    const start = range[0]
    const end = range[1]
    if (Array.isArray(start) && Array.isArray(end) && start.length >= 2 && end.length >= 2) {
      const sx = toFiniteNumber(start[0])
      const sy = toFiniteNumber(start[1])
      const ex = toFiniteNumber(end[0])
      const ey = toFiniteNumber(end[1])
      if (sx !== null && sy !== null && ex !== null && ey !== null) {
        const csx = clampPercent(sx)
        const csy = clampPercent(sy)
        const cex = clampPercent(ex)
        const cey = clampPercent(ey)
        if (cex > csx && cey > csy) {
          return [[csx, csy], [cex, cey]]
        }
      }
    }
    return [[0, 0], [100, 100]]
  }

  if (range && typeof range === 'object') {
    const obj = range as Record<string, unknown>
    const hasInsetKey = 'top' in obj || 'left' in obj || 'right' in obj || 'bottom' in obj
    if (hasInsetKey) {
      const top = obj.top === undefined ? 0 : toFiniteNumber(obj.top)
      const left = obj.left === undefined ? 0 : toFiniteNumber(obj.left)
      const right = obj.right === undefined ? 0 : toFiniteNumber(obj.right)
      const bottom = obj.bottom === undefined ? 0 : toFiniteNumber(obj.bottom)
      if (top !== null && left !== null && right !== null && bottom !== null) {
        const sx = clampPercent(left)
        const sy = clampPercent(top)
        const ex = clampPercent(100 - right)
        const ey = clampPercent(100 - bottom)
        if (ex > sx && ey > sy) {
          return [[sx, sy], [ex, ey]]
        }
      }
    }
  }

  return [[0, 0], [100, 100]]
}

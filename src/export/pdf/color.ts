import tinycolor from 'tinycolor2'

export interface RgbaColor {
  /** 0..1 */
  r: number
  /** 0..1 */
  g: number
  /** 0..1 */
  b: number
  /** 0..1 */
  a: number
}

const colorCache = new Map<string, RgbaColor | null>()
const COLOR_CACHE_MAX = 512

/**
 * Parse any CSS color string (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`,
 * `hsl()`, named colors) into normalized `[0..1]` RGBA channels.
 * Returns `null` for `none` / `transparent` / invalid colors.
 */
export function parseCssColor(raw?: string | null): RgbaColor | null {
  if (!raw) return null
  const key = raw.trim()
  if (!key || key === 'none' || key === 'transparent') return null
  if (colorCache.has(key)) return colorCache.get(key) ?? null

  const tc = tinycolor(key)
  let parsed: RgbaColor | null = null
  if (tc.isValid()) {
    const rgba = tc.toRgb()
    const a = Number.isFinite(rgba.a) ? Math.max(0, Math.min(1, rgba.a)) : 1
    if (a > 0) {
      parsed = {
        r: Math.max(0, Math.min(1, rgba.r / 255)),
        g: Math.max(0, Math.min(1, rgba.g / 255)),
        b: Math.max(0, Math.min(1, rgba.b / 255)),
        a,
      }
    }
  }
  if (colorCache.size >= COLOR_CACHE_MAX) colorCache.clear()
  colorCache.set(key, parsed)
  return parsed
}

export function fmtPdfNum(n: number): string {
  if (!Number.isFinite(n)) return '0'
  const rounded = Math.round(n * 10000) / 10000
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

import type { Slide, TextInset } from '@/types/slides'

export const DEFAULT_TEXT_INSET: readonly [number, number, number, number] = [10, 10, 10, 10]

export type TextInsetInput =
  | readonly [number, number, number, number]
  | { top?: number; right?: number; bottom?: number; left?: number }
  | number
  | null
  | undefined

/**
 * Normalize a text inset value into a 4-tuple `[top, right, bottom, left]`.
 *
 * Accepts a 4-tuple (or 1/2-element shorthand array), an object `{ top?, right?, bottom?, left? }`,
 * or a scalar number `n -> [n, n, n, n]`. Non-finite slots fall back to the provided default.
 */
export function normalizeTextInset(
  inset: unknown,
  fallback: readonly [number, number, number, number] = DEFAULT_TEXT_INSET,
): [number, number, number, number] {
  const fTop = Number.isFinite(fallback[0]) ? Math.max(0, fallback[0]) : 10
  const fRight = Number.isFinite(fallback[1]) ? Math.max(0, fallback[1]) : 10
  const fBottom = Number.isFinite(fallback[2]) ? Math.max(0, fallback[2]) : 10
  const fLeft = Number.isFinite(fallback[3]) ? Math.max(0, fallback[3]) : 10

  if (typeof inset === 'number') {
    if (Number.isFinite(inset)) {
      const v = Math.max(0, inset)
      return [v, v, v, v]
    }
    return [fTop, fRight, fBottom, fLeft]
  }

  if (Array.isArray(inset)) {
    const slot = (i: number, fb: number) => (
      typeof inset[i] === 'number' && Number.isFinite(inset[i]) ? Math.max(0, inset[i]) : fb
    )
    if (inset.length === 1) {
      const v = slot(0, fTop)
      return [v, v, v, v]
    }
    if (inset.length === 2) {
      const v = slot(0, fTop)
      const h = slot(1, fRight)
      return [v, h, v, h]
    }
    return [slot(0, fTop), slot(1, fRight), slot(2, fBottom), slot(3, fLeft)]
  }

  if (inset && typeof inset === 'object') {
    const obj = inset as Record<string, unknown>
    const pick = (key: string, fb: number) => (
      typeof obj[key] === 'number' && Number.isFinite(obj[key] as number) ? Math.max(0, obj[key] as number) : fb
    )
    return [pick('top', fTop), pick('right', fRight), pick('bottom', fBottom), pick('left', fLeft)]
  }

  return [fTop, fRight, fBottom, fLeft]
}

/** The stored form: four finite numbers, `[top, right, bottom, left]`. */
function isStoredTextInset(inset: unknown): inset is TextInset {
  return Array.isArray(inset) && inset.length === 4 && inset.every(v => typeof v === 'number' && Number.isFinite(v))
}

/**
 * Text elements and shape text keep `inset` as `[top, right, bottom, left]`;
 * the editor reads it as an array. An element or patch that brings another
 * form (`{ top, left, … }`, a number, a short array) gets the tuple instead.
 * Returns `value` itself when it holds no inset or only stored ones.
 */
export function withStoredTextInsets<T extends object>(value: T): T {
  const record = value as { inset?: unknown; text?: unknown }
  const fixInset = record.inset !== undefined && record.inset !== null && !isStoredTextInset(record.inset)
  const text = record.text as { inset?: unknown } | null | undefined
  const fixTextInset = !!text && typeof text === 'object' && text.inset !== undefined && text.inset !== null && !isStoredTextInset(text.inset)
  if (!fixInset && !fixTextInset) return value
  return {
    ...value,
    ...(fixInset ? { inset: normalizeTextInset(record.inset) } : {}),
    ...(fixTextInset ? { text: { ...text, inset: normalizeTextInset(text!.inset) } } : {}),
  }
}

/**
 * Decks saved while the agent API stored an inset as given (an object) crash
 * the text element on render. Loading rewrites those insets into the stored
 * tuple. Returns `slides` itself when every inset is already stored.
 */
export function repairTextInsets(slides: Slide[]): Slide[] {
  let changed = false
  const repaired = slides.map((slide) => {
    const elements = slide.elements || []
    let slideChanged = false
    const next = elements.map((element) => {
      const fixed = withStoredTextInsets(element)
      if (fixed !== element) slideChanged = true
      return fixed
    })
    if (!slideChanged) return slide
    changed = true
    return { ...slide, elements: next }
  })
  return changed ? repaired : slides
}

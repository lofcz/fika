import type { PPTElement, TextInset } from '@/types/slides'

export const DEFAULT_TEXT_INSET: Readonly<TextInset> = [10, 10, 10, 10]

export type TextInsetInput =
  | readonly [number]
  | readonly [number, number]
  | Readonly<TextInset>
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
  fallback: Readonly<TextInset> = DEFAULT_TEXT_INSET,
): TextInset {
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

/** Keep valid tuples by reference. Missing insets inherit the editor default. */
export function normalizeTextBox<T extends { inset?: TextInset }>(text: T): T {
  const { inset } = text
  if (inset === undefined) return text
  if (Array.isArray(inset) && inset.length === 4 &&
      Number.isFinite(inset[0]) && Number.isFinite(inset[1]) &&
      Number.isFinite(inset[2]) && Number.isFinite(inset[3])) return text
  return { ...text, inset: normalizeTextInset(inset) }
}

/** A live resize only measures text when the element's height follows it. */
export function autoHeightInsetSum(element: PPTElement): number | null {
  const box = element.type === 'text' && !element.fixedHeight && !element.vertical
    ? element
    : element.type === 'shape' && element.text?.fixedHeight === false ? element.text : null
  if (!box) return null
  const inset = box.inset ?? DEFAULT_TEXT_INSET
  return inset[0] + inset[2]
}

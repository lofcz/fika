import {
  materializeRichInlineLineRange,
} from '@chenglou/pretext/rich-inline'
import { parseFragment } from 'parse5'

import type { TextAlign, TextAlignVertical } from '@/types/slides'
import { serializeRichTextHtml, normalizeFittedFontSizes } from '@/utils/prosemirror'
import { getInlineMathRaster } from '@/paint/rasterResources'
import { estimateInlineMathBox, latexFallbackText, MATH_CLASS } from '@/utils/inlineMathBox'
import { measureInlineMathBox, mathReady } from '@/utils/math'
import { cssLengthToPx } from '@/utils/cssLength'
import {
  DEFAULT_TEXT_FONT_FAMILY,
  DEFAULT_TEXT_FONT_SIZE,
  LIST_MARKER_GAP_EM,
  applyMeasuredMathBoxes,
  walkEditorTextLines,
  extractBlocksCached,
  normalizeFontFamilyName,
  prepareRichInlineCached,
  subscribeTextFontChanges,
  blockLineBoxHeight,
  fixedLineMetrics,
  listColumnInset,
  paragraphGap,
  pickSpaceRun,
  richInlineFromRun,
  runVisualSize,
  textFitScaleForHtml,
  type TextFitBlock,
  type TextFitRun,
} from '@/utils/textFit'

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

export type CanvasTextPaintOptions = {
  html: string
  x: number
  y: number
  width: number
  height: number
  defaultFontFamily: string
  defaultColor: string
  defaultSize?: number
  defaultWeight?: number
  defaultItalic?: boolean
  lineHeight?: number
  letterSpacing?: number
  paragraphSpace?: number
  inset?: TextInsetInput
  vAlign?: TextAlignVertical
  align?: TextAlign
  fit?: boolean
  minFontSize?: number
  opacity?: number
  vertical?: boolean
  shadow?: { h: number; v: number; blur: number; color: string }
  invalidate?: () => void
  onIncomplete?: () => void
}

export type RichTextLayoutOptions = Omit<CanvasTextPaintOptions, 'shadow'> & {
  /** Optional 2D context for exact font baseline/width measurements. */
  measureCtx?: CanvasRenderingContext2D | null
}

export type RichTextPositionedRun = {
  kind: 'text'
  text: string
  x: number
  baseline: number
  lineTop: number
  lineHeight: number
  width: number
  /** Exact rendered ink width used for underline/strikethrough parity. */
  decorationWidth: number
  fontFamily: string
  fontSize: number
  bold: boolean
  fontWeight: number
  italic: boolean
  color: string
  underline: boolean
  strikethrough: boolean
  highlight?: string
  link?: string
  isCode?: boolean
  superscript?: boolean
  subscript?: boolean
  letterSpacing: number
}

export type RichTextPositionedMarker = {
  kind: 'marker'
  text: string
  /** Right-aligned anchor X (matches canvas textAlign='right'). */
  rightX: number
  baseline: number
  lineTop: number
  lineHeight: number
  fontFamily: string
  fontSize: number
  color: string
  ordered: boolean
}

export type RichTextPositionedMath = {
  kind: 'math'
  latex: string
  display: boolean
  x: number
  y: number
  width: number
  height: number
  lineTop: number
  lineHeight: number
  baseline: number
  fontSize: number
  fontFamily: string
  color: string
}

export type RichTextPositionedItem =
  | RichTextPositionedRun
  | RichTextPositionedMarker
  | RichTextPositionedMath

export type RichTextLayoutLine = {
  top: number
  height: number
  baseline: number
  width: number
  items: RichTextPositionedItem[]
}

export type RichTextLayoutResult = {
  fitScale: number
  totalHeight: number
  vertical: boolean
  /** Local rotation origin when `vertical` is true: translate(x + width, y) rotate(90deg). */
  verticalOrigin?: { x: number; y: number }
  lines: RichTextLayoutLine[]
}

type ExtraInlineAttrs = {
  highlight?: string
  link?: string
  isCode?: boolean
  superscript?: boolean
  subscript?: boolean
}

type PreparedLine = {
  block: TextFitBlock
  blockIndex: number
  items: TextFitRun[]
  extras: ExtraInlineAttrs[]
  fragments: ReturnType<typeof materializeRichInlineLineRange>['fragments']
  width: number
  height: number
}

const quoteFamily = (family: string) => {
  const value = (family || '').trim()
  if (!value) return DEFAULT_TEXT_FONT_FAMILY
  if (value.includes(',')) return value
  const unquoted = value.replace(/^['"]+|['"]+$/g, '')
  return /\s/.test(unquoted) ? `"${unquoted.replace(/"/g, '\\"')}"` : unquoted
}

const fontOf = (run: TextFitRun, fallbackFamily: string, scale: number) => {
  const style = run.italic ? 'italic' : 'normal'
  const weight = run.bold ? '700' : String(run.fontWeight || 400)
  return `${style} ${weight} ${Math.max(0.1, run.size * scale)}px ${quoteFamily(run.fontFamily || fallbackFamily)}`
}

const requestedFonts = new Set<string>()
const GENERIC_FONT_FAMILIES = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  '-apple-system',
  'blinkmacsystemfont',
  'cursive',
  'fantasy',
  'emoji',
])

/**
 * Lightweight fallback for faces declared via `@font-face` that were not yet
 * preloaded at deck load time. Skips generic stacks and undeclared system fonts,
 * and relies on the coalesced `document.fonts` `loadingdone` handler instead of
 * triggering per-run invalidations.
 */
const ensurePaintFontLoaded = (
  run: Pick<TextFitRun, 'italic' | 'bold' | 'fontWeight' | 'fontFamily'>,
  fallbackFamily: string,
  invalidate?: () => void,
) => {
  if (typeof document === 'undefined' || !document.fonts?.load) return
  const rawFamily = run.fontFamily || fallbackFamily
  const primary = normalizeFontFamilyName(rawFamily)
  if (!primary || GENERIC_FONT_FAMILIES.has(primary)) return
  const style = run.italic ? 'italic' : 'normal'
  const weight = run.bold ? '700' : String(run.fontWeight || 400)
  const faceKey = `${style} ${weight} 16px ${primary}`
  if (requestedFonts.has(faceKey)) return
  requestedFonts.add(faceKey)
  // Only load if a matching `@font-face` exists in `document.fonts` and is still unloaded.
  let hasUnloadedDeclaredFace = false
  try {
    for (const face of document.fonts as unknown as Iterable<FontFace>) {
      if (face.status === 'unloaded' && normalizeFontFamilyName(face.family) === primary) {
        hasUnloadedDeclaredFace = true
        break
      }
    }
  }
  catch {
    return
  }
  if (!hasUnloadedDeclaredFace) return
  void document.fonts.load(`${style} ${weight} 16px ${quoteFamily(rawFamily)}`).then(faces => {
    // Only invalidate if no global loadingdone event will cover it (e.g. mocked fonts).
    if (faces.some(face => face.status === 'loaded') && typeof document.fonts.addEventListener !== 'function') {
      invalidate?.()
    }
  }).catch(() => {})
}

const graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null

const graphemeCount = (text: string) => {
  if (!graphemeSegmenter) return text.length
  let count = 0
  for (const _part of graphemeSegmenter.segment(text)) count++
  return count
}

const baselineMetricsCache = new Map<string, { ascent: number; descent: number }>()
const BASELINE_METRICS_CACHE_MAX = 600
subscribeTextFontChanges(() => {
  baselineMetricsCache.clear()
})

let fallbackMeasureCtx: CanvasRenderingContext2D | null | undefined
const getMeasureCtx = (explicit?: CanvasRenderingContext2D | null): CanvasRenderingContext2D | null => {
  if (explicit) return explicit
  if (fallbackMeasureCtx === undefined) {
    fallbackMeasureCtx = typeof document !== 'undefined'
      ? document.createElement('canvas').getContext('2d')
      : null
  }
  return fallbackMeasureCtx
}

const textRunOf = (items: TextFitRun[]) => items.find(run => !run.mathLatex) || items[0]

/**
 * One baseline per line, from the *font* metrics of its largest text run. Ink
 * bounds (`actualBoundingBox*`) differ per fragment — a trailing "." after a
 * bold or math run has almost no ascent, and centring it by its own ink would
 * float it to the middle of the line.
 */
const lineBaseline = (
  ctx: CanvasRenderingContext2D | null,
  line: { block: TextFitBlock; height: number; items: TextFitRun[]; fragments: { itemIndex: number; text?: string }[] },
  y: number,
  fallbackFamily: string,
  scale: number,
) => {
  if (line.block.lineHeightPx != null) {
    const runs = line.fragments.map(fragment => line.items[fragment.itemIndex]).filter(Boolean)
    return y + fixedLineMetrics(line.block, runs.length ? runs : line.items, scale).ascent
  }
  let anchor: TextFitRun | undefined
  for (const fragment of line.fragments) {
    const run = line.items[fragment.itemIndex]
    if (!run || run.mathLatex || !fragment.text) continue
    if (!anchor || run.size > anchor.size) anchor = run
  }
  anchor ??= textRunOf(line.items)
  const size = (anchor?.size || DEFAULT_TEXT_FONT_SIZE) * scale
  const font = anchor ? fontOf({ ...anchor, italic: false }, fallbackFamily, scale) : (ctx?.font || `${size}px sans-serif`)
  let cached = baselineMetricsCache.get(font)
  if (!cached) {
    if (ctx) {
      if (anchor) ctx.font = font
      const metrics = ctx.measureText('Hg')
      cached = {
        ascent: metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent || size * 0.8,
        descent: metrics.fontBoundingBoxDescent || metrics.actualBoundingBoxDescent || size * 0.2,
      }
    }
    else {
      cached = { ascent: size * 0.8, descent: size * 0.2 }
    }
    if (baselineMetricsCache.size >= BASELINE_METRICS_CACHE_MAX) baselineMetricsCache.clear()
    baselineMetricsCache.set(font, cached)
  }
  // Half-leading may go negative: with line-height below the font's own box
  // (e.g. `1` on a badge digit) CSS still centres the content area, so the
  // canvas must too — clamping at 0 sat the glyph a few px low.
  return y + (line.height - cached.ascent - cached.descent) / 2 + cached.ascent
}

const hasExtraInlineMarkup = (html: string): boolean => (
  /<(?:a|code|sup|sub)\b|background(?:-color)?\s*:/i.test(html)
)

const extractExtraInlineAttrsByBlock = (html: string): ExtraInlineAttrs[][] => {
  if (typeof DOMParser === 'undefined' || !hasExtraInlineMarkup(html)) return []
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const root = doc.body
  if (!root) return []
  const blockEls = Array.from(root.querySelectorAll('li, p, blockquote')).filter(el => {
    if (el.tagName === 'BLOCKQUOTE' && el.querySelector('p, li')) return false
    return el.tagName === 'LI' || !el.closest('li')
  })
  const candidates = blockEls.length ? blockEls : Array.from(root.children)
  const result: ExtraInlineAttrs[][] = []
  for (const block of candidates) {
    const preserveWhitespace = /^(pre|pre-wrap|break-spaces)$/.test((block as HTMLElement).style?.whiteSpace || '')
    const extras: ExtraInlineAttrs[] = []
    const walk = (el: Element, inherited: ExtraInlineAttrs) => {
      const htmlEl = el as HTMLElement
      const tag = el.tagName
      const bg = htmlEl.style?.backgroundColor || ''
      const next: ExtraInlineAttrs = {
        highlight: bg && bg !== 'transparent' && bg !== 'inherit' ? bg : inherited.highlight,
        link: (tag === 'A' ? htmlEl.getAttribute('href') || undefined : undefined) ?? inherited.link,
        isCode: inherited.isCode || tag === 'CODE',
        superscript: inherited.superscript || tag === 'SUP',
        subscript: inherited.subscript || tag === 'SUB',
      }
      for (const node of el.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          const source = node.textContent || ''
          const text = preserveWhitespace ? source : source.replace(/\s+/g, ' ')
          if (text) extras.push(next)
        }
        else if (node.nodeType === Node.ELEMENT_NODE) {
          const child = node as HTMLElement
          if (block.tagName === 'LI' && (child.tagName === 'UL' || child.tagName === 'OL')) continue
          if (child.tagName === 'BR') {
            if (!child.classList.contains('ProseMirror-trailingBreak')) extras.push(next)
            continue
          }
          if (child.classList?.contains(MATH_CLASS)) {
            const latex = (child.getAttribute('data-latex') || '').trim()
            if (latex) extras.push(next)
            continue
          }
          walk(child, next)
        }
      }
    }
    walk(block, {})
    result.push(extras)
  }
  return result
}

const prepareLines = (
  blocks: TextFitBlock[],
  extrasByBlock: ExtraInlineAttrs[][],
  width: number,
  family: string,
  defaultColor: string,
  scale: number,
  lineHeight: number,
  letterSpacing: number,
): PreparedLine[] => {
  const lines: PreparedLine[] = []
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex]
    const sourceRuns = block.runs?.length
      ? block.runs
      : [{
          text: block.text,
          size: block.size || DEFAULT_TEXT_FONT_SIZE,
          bold: block.bold,
          fontWeight: block.fontWeight,
          italic: block.italic,
          color: defaultColor,
          fontFamily: block.fontFamily,
        }]
    const blockExtras = extrasByBlock[blockIndex] || []
    const items = sourceRuns.map(run => ({
      ...run,
      color: run.color || defaultColor,
      fontFamily: run.fontFamily || block.fontFamily || family,
    }))
    const extras = items.map((_, i) => blockExtras[i] || {})
    const prepared = prepareRichInlineCached(items.map(run => (
      richInlineFromRun(run, fontOf(run, family, scale), scale, letterSpacing || undefined)
    )), block.whiteSpace, letterSpacing || undefined)
    const firstLine = lines.length
    const lineWidth = Math.max(1, width - listColumnInset(block, scale))
    const spaceRun = pickSpaceRun(items)
    walkEditorTextLines(prepared, lineWidth, fontOf(spaceRun, family, scale), range => {
      const line = materializeRichInlineLineRange(prepared, range)
      const lineRuns: TextFitRun[] = []
      for (const fragment of line.fragments) {
        const run = items[fragment.itemIndex]
        if (run) lineRuns.push(run)
      }
      if (!lineRuns.length) lineRuns.push(...items)
      lines.push({
        block,
        blockIndex,
        items,
        extras,
        fragments: line.fragments,
        width: line.width,
        height: Math.max(1, blockLineBoxHeight(block, lineRuns, scale, lineHeight)),
      })
    })
    // Empty paragraphs have no glyph fragments but still own an authored line.
    if (lines.length === firstLine) lines.push({
      block,
      blockIndex,
      items,
      extras,
      fragments: [],
      width: 0,
      height: Math.max(1, blockLineBoxHeight(block, items, scale, lineHeight)),
    })
  }
  return lines
}

/* ---------- Headless (Node/Bun, no DOMParser/Canvas) fallback ---------- */

type Parse5Node = {
  nodeName: string
  tagName?: string
  value?: string
  attrs?: Array<{ name: string; value: string }>
  childNodes?: Parse5Node[]
  parentNode?: Parse5Node
}

const p5Attr = (node: Parse5Node, name: string): string | undefined => (
  node.attrs?.find(a => a.name.toLowerCase() === name.toLowerCase())?.value
)

const parseInlineCss = (raw?: string): Record<string, string> => {
  const out: Record<string, string> = {}
  if (!raw) return out
  for (const part of raw.split(';')) {
    const colon = part.indexOf(':')
    if (colon <= 0) continue
    const key = part.slice(0, colon).trim().toLowerCase()
    const val = part.slice(colon + 1).trim()
    if (key && val) out[key] = val
  }
  return out
}

const ZERO_WIDTH_CHARS = new Set(['\u200B', '\u200C', '\u200D', '\uFEFF', '\u00AD'])
const UPPERCASE_LETTER_RE = /\p{Lu}/u
const WIDE_FONT_FAMILY_RE = /\b(?:montserrat|merriweather)\b/i
const COMPACT_FONT_FAMILY_RE = /\b(?:calibri|carlito)\b/i
const SEMI_COMPACT_FONT_FAMILY_RE = /\b(?:source\s*sans(?:\s*pro|\s*3)?|sourcesanspro|aptos)\b/i
const MID_FONT_FAMILY_RE = /\b(?:lato|open\s*sans|opensans|roboto|caladea|cambria)\b/i
const ULTRA_NARROW_CHARS = 'ilIj|!.,:;\'"`'
const NARROW_CHARS = 'frt()[]'

const fontFamilyWidthScale = (fontFamily?: string): number => {
  if (!fontFamily) return 1
  if (WIDE_FONT_FAMILY_RE.test(fontFamily)) return 1.12
  if (COMPACT_FONT_FAMILY_RE.test(fontFamily)) return 0.89
  if (SEMI_COMPACT_FONT_FAMILY_RE.test(fontFamily)) return 0.92
  if (MID_FONT_FAMILY_RE.test(fontFamily)) return 0.97
  return 1
}

const estimateTextWidth = (
  text: string,
  fontSize: number,
  bold: boolean,
  isMono: boolean,
  letterSpacing: number,
  fontFamily?: string,
): number => {
  if (!text) return 0
  let total = 0
  let visibleCount = 0
  const baseFactor = isMono ? 0.6 : (bold ? 0.58 : 0.55)
  const upperFactor = isMono ? 0.6 : (bold ? 0.72 : 0.67)
  const faceScale = isMono ? 1 : fontFamilyWidthScale(fontFamily)
  for (const ch of text) {
    if (ZERO_WIDTH_CHARS.has(ch)) continue
    visibleCount++
    if (ch === ' ' || ch === '\t' || ch === '\u00A0') total += fontSize * (isMono ? 0.6 : 0.27)
    else if (ULTRA_NARROW_CHARS.includes(ch)) total += fontSize * (isMono ? 0.6 : 0.27)
    else if (NARROW_CHARS.includes(ch)) total += fontSize * (isMono ? 0.6 : 0.35)
    else if ('mwMW@%→←↔⇒⇐⇔'.includes(ch)) total += fontSize * (isMono ? 0.6 : (bold ? 0.88 : 0.82))
    else if (UPPERCASE_LETTER_RE.test(ch)) total += fontSize * upperFactor
    else total += fontSize * baseFactor
  }
  total *= faceScale
  if (letterSpacing && visibleCount > 1) total += (visibleCount - 1) * letterSpacing
  return total
}

const splitOverlongToken = (
  tok: string,
  maxW: number,
  measure: (s: string) => number,
): string[] => {
  // Prefer breaking after URL/identifier punctuation before falling back to char-level break-word.
  const punctParts = tok.match(/[^/?&=\-_.]*[/?&=\-_.]+|[^/?&=\-_.]+/g) || [tok]
  const pieces: string[] = []
  for (const piece of punctParts) {
    if (!piece) continue
    if (measure(piece) <= maxW) {
      pieces.push(piece)
    }
    else {
      const chars = Array.from(piece)
      let chunk = ''
      for (const ch of chars) {
        const candidate = chunk + ch
        if (chunk && measure(candidate) > maxW) {
          pieces.push(chunk)
          chunk = ch
        }
        else {
          chunk = candidate
        }
      }
      if (chunk) pieces.push(chunk)
    }
  }
  return pieces
}

const HEADLESS_BLOCK_TAGS = new Set([
  'p',
  'div',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'blockquote',
])

const hasDescendantBlock = (node: Parse5Node): boolean => {
  for (const child of node.childNodes || []) {
    const tag = child.tagName?.toLowerCase()
    if (!tag) continue
    if (HEADLESS_BLOCK_TAGS.has(tag)) return true
    if (hasDescendantBlock(child)) return true
  }
  return false
}

const isMeaningfulInlineNode = (node: Parse5Node): boolean => {
  if (node.nodeName === '#text') return /\S/.test(node.value || '')
  const tag = node.tagName?.toLowerCase()
  if (!tag) return false
  if (tag === 'br') return !(p5Attr(node, 'class') || '').includes('ProseMirror-trailingBreak')
  if ((p5Attr(node, 'class') || '').includes(MATH_CLASS) || p5Attr(node, 'data-latex') != null) return true
  return (node.childNodes || []).some(isMeaningfulInlineNode)
}

type HeadlessRun = TextFitRun & ExtraInlineAttrs

type HeadlessBlock = {
  runs: HeadlessRun[]
  align?: TextAlign
  listItem?: boolean
  listOrdered?: boolean
  listMarker?: string
  listFontSize?: number
  listColor?: string
  firstInList?: boolean
  paragraphSize: number
  paragraphIndent: number
  lineHeight?: number
  marginTop?: number
  marginBottom?: number
  fontFamily: string
}

const extractHeadlessBlocks = (
  html: string,
  defaultFontFamily: string,
  defaultColor: string,
  defaultSize: number,
  defaultWeight?: number,
  defaultItalic?: boolean,
  defaultAlign?: TextAlign,
): HeadlessBlock[] => {
  const frag = parseFragment(html) as unknown as Parse5Node
  const blocks: HeadlessBlock[] = []

  const flushInlineBuffer = (buf: Parse5Node[], parent: Parse5Node, out: Parse5Node[]) => {
    if (buf.some(isMeaningfulInlineNode)) {
      out.push({ nodeName: 'p', tagName: 'p', attrs: [], childNodes: [...buf], parentNode: parent })
    }
    buf.length = 0
  }

  const collectBlockNodes = (node: Parse5Node, out: Parse5Node[]) => {
    const inlineBuf: Parse5Node[] = []
    for (const child of node.childNodes || []) {
      if (child.nodeName === '#text') {
        inlineBuf.push(child)
        continue
      }
      const tag = child.tagName?.toLowerCase()
      if (!tag) continue
      if (tag === 'li' || tag === 'p' || tag === 'blockquote' || tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6' || tag === 'div') {
        flushInlineBuffer(inlineBuf, node, out)
        const hasNestedBlocks = hasDescendantBlock(child)
        if (tag === 'li') {
          out.push(child)
          // Also collect any nested ul/ol inside this li
          for (const nested of child.childNodes || []) {
            const nt = nested.tagName?.toLowerCase()
            if (nt === 'ul' || nt === 'ol') collectBlockNodes(nested, out)
          }
        }
        else if (hasNestedBlocks && (tag === 'div' || tag === 'blockquote')) {
          collectBlockNodes(child, out)
        }
        else {
          out.push(child)
        }
      }
      else if (tag === 'ul' || tag === 'ol') {
        flushInlineBuffer(inlineBuf, node, out)
        collectBlockNodes(child, out)
      }
      else if (hasDescendantBlock(child)) {
        // Malformed HTML: inline tag (e.g. <strong>, <span>, <em>, <a>, <font>) wrapping block element(s).
        flushInlineBuffer(inlineBuf, node, out)
        collectBlockNodes(child, out)
      }
      else {
        inlineBuf.push(child)
      }
    }
    flushInlineBuffer(inlineBuf, node, out)
  }

  const blockNodes: Parse5Node[] = []
  collectBlockNodes(frag, blockNodes)

  type HeadlessRunStyle = {
    size: number
    bold: boolean
    fontWeight?: number
    italic: boolean
    underline: boolean
    strikethrough: boolean
    color: string
    fontFamily: string
    highlight?: string
    link?: string
    isCode?: boolean
    superscript?: boolean
    subscript?: boolean
  }

  const applyInlineStyle = (child: Parse5Node, inherited: HeadlessRunStyle): HeadlessRunStyle => {
    const tag = child.tagName?.toLowerCase() || ''
    const css = parseInlineCss(p5Attr(child, 'style'))
    const ownSize = cssLengthToPx(css['font-size'], DEFAULT_TEXT_FONT_SIZE) || 0
    const rawWeight = css['font-weight']
    const numWeight = rawWeight ? Number(rawWeight) : NaN
    const explicitNormal = rawWeight === 'normal' || numWeight === 400
    const nextWeight = Number.isFinite(numWeight) && numWeight > 0 ? numWeight : rawWeight === 'normal' ? 400 : inherited.fontWeight
    const decoration = css['text-decoration'] || ''
    const ownFamily = css['font-family'] && !['inherit', 'initial', 'unset'].includes(css['font-family']) ? css['font-family'] : undefined
    const bg = css['background-color'] || css['background']
    return {
      size: ownSize > 0 ? ownSize : inherited.size,
      bold: explicitNormal ? false : (inherited.bold || tag === 'strong' || tag === 'b' || rawWeight === 'bold' || numWeight >= 600),
      fontWeight: nextWeight,
      italic: css['font-style'] === 'normal' ? false : (inherited.italic || tag === 'em' || tag === 'i' || css['font-style'] === 'italic'),
      underline: inherited.underline || tag === 'u' || (tag === 'a' && !decoration.includes('none')) || decoration.includes('underline'),
      strikethrough: inherited.strikethrough || tag === 's' || tag === 'strike' || decoration.includes('line-through'),
      color: css['color'] || inherited.color,
      fontFamily: ownFamily || (tag === 'code' ? 'JetBrainsMono' : inherited.fontFamily),
      highlight: (bg && bg !== 'transparent' && bg !== 'inherit' ? bg : undefined) ?? inherited.highlight,
      link: (tag === 'a' ? p5Attr(child, 'href') : undefined) ?? inherited.link,
      isCode: inherited.isCode || tag === 'code',
      superscript: inherited.superscript || tag === 'sup',
      subscript: inherited.subscript || tag === 'sub',
    }
  }

  const walkRuns = (
    node: Parse5Node,
    isLi: boolean,
    inherited: HeadlessRunStyle,
    out: HeadlessRun[],
  ) => {
    for (const child of node.childNodes || []) {
      if (child.nodeName === '#text') {
        const raw = (child.value || '').normalize('NFC')
        const text = raw.replace(/\s+/g, ' ')
        if (text) out.push({ text, ...inherited })
        continue
      }
      const tag = child.tagName?.toLowerCase()
      if (!tag) continue
      if (isLi && (tag === 'ul' || tag === 'ol')) continue
      if (tag === 'br') {
        const cls = p5Attr(child, 'class') || ''
        if (!cls.includes('ProseMirror-trailingBreak')) out.push({ text: '\n', ...inherited })
        continue
      }
      const next = applyInlineStyle(child, inherited)
      const cls = p5Attr(child, 'class') || ''
      const dataLatex = p5Attr(child, 'data-latex')
      if ((cls.includes(MATH_CLASS) || dataLatex != null) && dataLatex?.trim()) {
        const latex = dataLatex.trim()
        const display = p5Attr(child, 'data-display') === 'true'
        const box = estimateInlineMathBox(latex, next.size, display)
        out.push({
          text: '',
          ...next,
          mathLatex: latex,
          mathDisplay: display,
          extraWidth: box.width,
          mathHeight: box.height,
        })
        continue
      }
      walkRuns(child, isLi, next, out)
    }
  }

  for (const el of blockNodes) {
    const tag = el.tagName?.toLowerCase() || 'p'
    const isList = tag === 'li'
    const parent = el.parentNode
    const parentTag = parent?.tagName?.toLowerCase()
    const listOrdered = isList && parentTag === 'ol'
    const css = parseInlineCss(p5Attr(el, 'style'))
    const innerP = isList ? (el.childNodes || []).find(c => c.tagName?.toLowerCase() === 'p') : undefined
    const innerCss = innerP ? parseInlineCss(p5Attr(innerP, 'style')) : {}
    const alignRaw = (css['text-align'] || innerCss['text-align'] || '').trim()
    const align = (alignRaw === 'left' || alignRaw === 'center' || alignRaw === 'right' || alignRaw === 'justify')
      ? alignRaw
      : (isList ? 'left' : defaultAlign)

    // Inherit inline styles from any malformed ancestor inline wrappers (e.g. <strong><p>...</p></strong>).
    const inlineAncestors: Parse5Node[] = []
    let cursor = el.parentNode
    while (cursor && cursor.tagName) {
      const ct = cursor.tagName.toLowerCase()
      if (HEADLESS_BLOCK_TAGS.has(ct)) break
      inlineAncestors.push(cursor)
      cursor = cursor.parentNode
    }
    let inheritedBase: HeadlessRunStyle = {
      size: defaultSize,
      bold: defaultWeight != null && defaultWeight >= 600,
      fontWeight: defaultWeight,
      italic: !!defaultItalic,
      underline: false,
      strikethrough: false,
      color: defaultColor,
      fontFamily: defaultFontFamily,
    }
    for (let i = inlineAncestors.length - 1; i >= 0; i--) {
      inheritedBase = applyInlineStyle(inlineAncestors[i], inheritedBase)
    }

    const ownSize = cssLengthToPx(css['font-size'] || innerCss['font-size'], DEFAULT_TEXT_FONT_SIZE) || inheritedBase.size
    const ownFamily = css['font-family'] || innerCss['font-family'] || inheritedBase.fontFamily
    const ownColor = css['color'] || innerCss['color'] || inheritedBase.color
    const runs: HeadlessRun[] = []
    walkRuns(el, isList, {
      ...inheritedBase,
      size: ownSize,
      italic: inheritedBase.italic || tag === 'blockquote',
      color: ownColor,
      fontFamily: ownFamily,
    }, runs)

    let listMarker: string | undefined
    let firstInList = false
    if (isList && parent) {
      const siblings = (parent.childNodes || []).filter(c => c.tagName?.toLowerCase() === 'li')
      const idx = Math.max(0, siblings.indexOf(el))
      firstInList = idx === 0
      if (listOrdered) {
        const start = Number(p5Attr(parent, 'start'))
        listMarker = `${(Number.isFinite(start) && start > 0 ? start : 1) + idx}.`
      }
      else {
        const parentCss = parseInlineCss(p5Attr(parent, 'style'))
        const st = parentCss['list-style-type'] || ''
        listMarker = st === 'circle' ? '◦' : st === 'square' ? '▪' : '•'
      }
    }

    const leading = Number(css['line-height'] || innerCss['line-height'])
    const indentNum = Number(p5Attr(el, 'data-indent') || (innerP ? p5Attr(innerP, 'data-indent') : 0)) || 0
    blocks.push({
      runs,
      align,
      listItem: isList,
      listOrdered,
      listMarker,
      listFontSize: ownSize,
      listColor: ownColor,
      firstInList,
      paragraphSize: ownSize,
      paragraphIndent: Math.max(0, Math.min(8, indentNum)) * ownSize,
      lineHeight: Number.isFinite(leading) && leading > 0 ? leading : undefined,
      fontFamily: ownFamily,
    })
  }

  if (!blocks.length) {
    const plain = html.replace(/<[^>]+>/g, '').normalize('NFC').replace(/\s+/g, ' ').trim()
    if (plain) {
      blocks.push({
        runs: [{
          text: plain,
          size: defaultSize,
          bold: defaultWeight != null && defaultWeight >= 600,
          fontWeight: defaultWeight,
          italic: !!defaultItalic,
          color: defaultColor,
          fontFamily: defaultFontFamily,
        }],
        align: defaultAlign,
        paragraphSize: defaultSize,
        paragraphIndent: 0,
        fontFamily: defaultFontFamily,
      })
    }
  }
  return blocks
}

const layoutRichTextHeadless = (options: RichTextLayoutOptions): RichTextLayoutResult => {
  const html = normalizeFittedFontSizes(options.html)
  const inset = normalizeTextInset(options.inset)
  if (options.vertical) {
    if (!(options.height > 0)) {
      return { fitScale: 1, totalHeight: 0, vertical: true, lines: [] }
    }
    const inner = layoutRichTextHeadless({
      ...options,
      x: inset[0],
      y: 0,
      width: options.height,
      height: options.width,
      inset: [inset[3], inset[0], inset[1], inset[2]],
      vertical: false,
    })
    return {
      ...inner,
      vertical: true,
      verticalOrigin: { x: options.x + options.width, y: options.y },
    }
  }
  const hasPositiveHeight = Number.isFinite(options.height) && options.height > 0
  const innerWidth = Math.max(1, options.width - inset[1] - inset[3])
  const innerHeight = hasPositiveHeight ? Math.max(1, options.height - inset[0] - inset[2]) : 0
  const fit = !!options.fit && hasPositiveHeight
  const vAlign = hasPositiveHeight ? options.vAlign : 'top'
  const defaultSize = options.defaultSize ?? DEFAULT_TEXT_FONT_SIZE
  const lineHeightMul = options.lineHeight ?? 1.5
  const letterSpacing = options.letterSpacing || 0
  const paragraphSpace = options.paragraphSpace ?? 5
  const blocks = extractHeadlessBlocks(
    html,
    options.defaultFontFamily,
    options.defaultColor,
    defaultSize,
    options.defaultWeight,
    options.defaultItalic,
    options.align,
  )
  if (!blocks.length) return { fitScale: 1, totalHeight: 0, vertical: false, lines: [] }

  const layoutAtScale = (scale: number) => {
    type Seg = { run: HeadlessRun; text: string; width: number; isMath?: boolean }
    const builtLines: Array<{ block: HeadlessBlock; firstOfBlock: boolean; segs: Seg[]; width: number; height: number; maxFontSize: number }> = []
    for (const block of blocks) {
      const indent = block.listItem
        ? ((block.listFontSize ?? block.paragraphSize) * scale * (1 + LIST_MARKER_GAP_EM))
        : block.paragraphIndent * scale
      const maxW = Math.max(1, innerWidth - indent)
      let curSegs: Seg[] = []
      let curW = 0
      let firstOfBlock = true
      const flushLine = () => {
        const lh = block.lineHeight ?? lineHeightMul
        let maxFont = block.paragraphSize * scale
        let maxMath = 0
        for (const s of curSegs) {
          const sz = s.run.size * scale
          if (sz > maxFont) maxFont = sz
          if (s.run.mathHeight) maxMath = Math.max(maxMath, s.run.mathHeight * scale)
        }
        const leading = Math.max(0, maxFont * (lh - 1))
        const h = Math.max(1, maxFont * lh, maxMath + leading)
        builtLines.push({ block, firstOfBlock, segs: curSegs, width: curW, height: h, maxFontSize: maxFont })
        curSegs = []
        curW = 0
        firstOfBlock = false
      }

      for (const run of block.runs) {
        if (run.mathLatex) {
          const w = (run.extraWidth ?? run.size) * scale
          if (curW > 0 && curW + w > maxW) flushLine()
          curSegs.push({ run, text: '', width: w, isMath: true })
          curW += w
          continue
        }
        const runFamily = run.fontFamily || block.fontFamily
        const isMono = /mono|consolas|courier/i.test(runFamily) || !!run.isCode
        const size = run.size * scale
        const measure = (s: string) => estimateTextWidth(s, size, !!run.bold, isMono, letterSpacing, runFamily)
        const appendPiece = (piece: string, w: number) => {
          const last = curSegs[curSegs.length - 1]
          if (last && !last.isMath && last.run === run) {
            last.text += piece
            last.width += w
          }
          else {
            curSegs.push({ run, text: piece, width: w })
          }
          curW += w
        }
        const hardLines = run.text.split('\n')
        for (let hi = 0; hi < hardLines.length; hi++) {
          if (hi > 0) flushLine()
          const part = hardLines[hi]
          if (!part) continue
          // Split on zero-width break opportunities (\u200B) first so long URLs/identifiers wrap cleanly.
          const zwParts = part.split('\u200B')
          for (const zwPart of zwParts) {
            if (!zwPart) continue
            const tokens = zwPart.match(/\S+\s*|\s+/g) || [zwPart]
            for (const tok of tokens) {
              if (curW === 0 && !tok.trim()) continue
              const w = measure(tok)
              if (w > maxW && tok.trim()) {
                const pieces = splitOverlongToken(tok, maxW, measure)
                for (const piece of pieces) {
                  if (curW === 0 && !piece.trim()) continue
                  const pw = measure(piece)
                  if (curW > 0 && curW + pw > maxW && piece.trim()) {
                    flushLine()
                  }
                  appendPiece(piece, pw)
                }
                continue
              }
              if (curW > 0 && curW + w > maxW && tok.trim()) {
                flushLine()
              }
              appendPiece(tok, w)
            }
          }
        }
      }
      if (curSegs.length || firstOfBlock) flushLine()
    }
    const scaledParagraphSpace = paragraphSpace * scale
    let totalHeight = 0
    for (let i = 0; i < builtLines.length; i++) {
      if (i > 0 && builtLines[i].firstOfBlock && !builtLines[i].block.firstInList) {
        totalHeight += scaledParagraphSpace
      }
      totalHeight += builtLines[i].height
    }
    return { builtLines, totalHeight }
  }

  let fitScale = 1
  let measured = layoutAtScale(1)
  if (fit && measured.totalHeight > innerHeight && innerHeight > 0) {
    const minSizes = blocks.flatMap(b => b.runs.filter(r => r.text.trim()).map(r => r.size)).filter(s => s > 0)
    const minScale = innerHeight <= 2
      ? Math.max(0.02, Math.min(0.1, innerHeight / Math.max(1, measured.totalHeight)))
      : Math.max(0.1, options.minFontSize && minSizes.length ? options.minFontSize / Math.min(...minSizes) : 0.1)
    let lo = minScale
    let hi = 1
    let best = minScale
    for (let i = 0; i < 10 && hi - lo > 0.005; i++) {
      const mid = (lo + hi) / 2
      if (layoutAtScale(mid).totalHeight <= innerHeight + 0.49) {
        best = mid
        lo = mid
      }
      else hi = mid
    }
    fitScale = best
    measured = layoutAtScale(fitScale)
  }

  const vOffset = vAlign === 'middle'
    ? Math.max(0, (innerHeight - measured.totalHeight) / 2)
    : vAlign === 'bottom'
      ? Math.max(0, innerHeight - measured.totalHeight)
      : 0

  const scaledParagraphSpace = paragraphSpace * fitScale
  let y = options.y + inset[0] + vOffset
  const lines: RichTextLayoutLine[] = []
  for (let i = 0; i < measured.builtLines.length; i++) {
    const bl = measured.builtLines[i]
    if (i > 0 && bl.firstOfBlock && !bl.block.firstInList) y += scaledParagraphSpace
    const indent = bl.block.listItem
      ? ((bl.block.listFontSize ?? bl.block.paragraphSize) * fitScale * (1 + LIST_MARKER_GAP_EM))
      : bl.block.paragraphIndent * fitScale
    const align = bl.block.align || (bl.block.listItem ? 'left' : options.align) || 'left'
    const available = innerWidth - indent
    let x = options.x + inset[3] + indent
    if (align === 'center') x += Math.max(0, (available - bl.width) / 2)
    else if (align === 'right') x += Math.max(0, available - bl.width)

    const ascent = bl.maxFontSize * 0.8
    const descent = bl.maxFontSize * 0.2
    const baseline = y + (bl.height - ascent - descent) / 2 + ascent
    const items: RichTextPositionedItem[] = []

    if (bl.block.listMarker && bl.firstOfBlock) {
      const markerEm = Math.max(1, (bl.block.listFontSize ?? bl.block.paragraphSize) * fitScale)
      const markerFamily = bl.block.listOrdered ? bl.block.fontFamily : "Arial, 'Segoe UI', sans-serif"
      items.push({
        kind: 'marker',
        text: bl.block.listMarker,
        rightX: options.x + inset[3] + Math.max(0, indent - LIST_MARKER_GAP_EM * markerEm),
        baseline,
        lineTop: y,
        lineHeight: bl.height,
        fontFamily: markerFamily,
        fontSize: markerEm,
        color: bl.block.listColor || options.defaultColor,
        ordered: !!bl.block.listOrdered,
      })
    }

    for (const seg of bl.segs) {
      if (seg.isMath && seg.run.mathLatex) {
        const chipH = runVisualSize(seg.run) * fitScale
        const chipY = y + Math.max(0, (bl.height - chipH) / 2)
        items.push({
          kind: 'math',
          latex: seg.run.mathLatex,
          display: !!seg.run.mathDisplay,
          x,
          y: chipY,
          width: seg.width,
          height: chipH,
          lineTop: y,
          lineHeight: bl.height,
          baseline,
          fontSize: Math.max(0.1, seg.run.size * fitScale),
          fontFamily: seg.run.fontFamily || options.defaultFontFamily,
          color: seg.run.color || options.defaultColor,
        })
        x += seg.width
        continue
      }
      if (seg.text) {
        items.push({
          kind: 'text',
          text: seg.text,
          x,
          baseline,
          lineTop: y,
          lineHeight: bl.height,
          width: seg.width,
          decorationWidth: seg.width,
          fontFamily: seg.run.fontFamily || options.defaultFontFamily,
          fontSize: Math.max(0.1, seg.run.size * fitScale),
          bold: !!seg.run.bold,
          fontWeight: seg.run.bold ? 700 : (seg.run.fontWeight || 400),
          italic: !!seg.run.italic,
          color: seg.run.color || options.defaultColor,
          underline: !!seg.run.underline,
          strikethrough: !!seg.run.strikethrough,
          highlight: seg.run.highlight,
          link: seg.run.link,
          isCode: seg.run.isCode,
          superscript: seg.run.superscript,
          subscript: seg.run.subscript,
          letterSpacing,
        })
      }
      x += seg.width
    }
    lines.push({ top: y, height: bl.height, baseline, width: bl.width, items })
    y += bl.height
  }

  return { fitScale, totalHeight: measured.totalHeight, vertical: false, lines }
}

/**
 * Pure, side-effect-free rich-text layout engine shared by Canvas painting and
 * native vector PDF export so both have 1:1 line wrapping and baseline parity.
 */
export const layoutRichText = (options: RichTextLayoutOptions): RichTextLayoutResult => {
  if (!options.html || !(options.width > 0) || (options.vertical && !(options.height > 0))) {
    return { fitScale: 1, totalHeight: 0, vertical: false, lines: [] }
  }
  if (typeof DOMParser === 'undefined' || typeof document === 'undefined') {
    return layoutRichTextHeadless(options)
  }

  const html = normalizeFittedFontSizes(serializeRichTextHtml(options.html))
  const inset = normalizeTextInset(options.inset)
  if (options.vertical) {
    const inner = layoutRichText({
      ...options,
      x: inset[0],
      y: 0,
      width: options.height,
      height: options.width,
      inset: [inset[3], inset[0], inset[1], inset[2]],
      vertical: false,
    })
    return {
      ...inner,
      vertical: true,
      verticalOrigin: { x: options.x + options.width, y: options.y },
    }
  }

  const hasPositiveHeight = Number.isFinite(options.height) && options.height > 0
  const innerWidth = Math.max(1, options.width - inset[1] - inset[3])
  const innerHeight = hasPositiveHeight ? Math.max(1, options.height - inset[0] - inset[2]) : 0
  const fit = !!options.fit && hasPositiveHeight
  const vAlign = hasPositiveHeight ? options.vAlign : 'top'
  const defaultSize = options.defaultSize ?? DEFAULT_TEXT_FONT_SIZE
  const lineHeight = options.lineHeight ?? 1.5
  const letterSpacing = options.letterSpacing || 0
  const paragraphSpace = options.paragraphSpace ?? 5
  const { blocks: cachedBlocks, metricKey, mathMeasured } = extractBlocksCached(
    html,
    options.defaultFontFamily,
    defaultSize,
    options.defaultWeight,
    options.defaultItalic,
  )
  if (!cachedBlocks.length) {
    return { fitScale: 1, totalHeight: 0, vertical: false, lines: [] }
  }

  // Shallow-clone blocks/runs before applying per-paint defaults so the shared
  // extraction cache stays immutable across calls with different colors/aligns.
  const blocks: TextFitBlock[] = cachedBlocks.map(block => {
    const fontFamily = block.fontFamily || options.defaultFontFamily
    const runs = block.runs?.map(run => {
      const nextRun: TextFitRun = {
        ...run,
        color: run.color || options.defaultColor,
        fontFamily: run.fontFamily || fontFamily,
      }
      ensurePaintFontLoaded(nextRun, options.defaultFontFamily, options.invalidate)
      return nextRun
    })
    if (!runs) ensurePaintFontLoaded(block, options.defaultFontFamily, options.invalidate)
    return {
      ...block,
      align: block.listItem ? block.align : (block.align || options.align),
      fontFamily,
      ...(runs ? { runs } : {}),
    }
  })
  if (!mathMeasured && mathReady.value) applyMeasuredMathBoxes(blocks, measureInlineMathBox)
  const fitScale = fit
    ? textFitScaleForHtml(html, {
        innerWidth,
        innerHeight,
        defaultFontFamily: options.defaultFontFamily,
        defaultSize,
        defaultWeight: options.defaultWeight,
        defaultItalic: options.defaultItalic,
        lineHeight,
        letterSpacing,
        blockSpace: paragraphSpace,
        minFontSize: options.minFontSize,
        metricKey,
      })
    : 1

  const measureCtx = getMeasureCtx(options.measureCtx)
  const extrasByBlock = extractExtraInlineAttrsByBlock(html)
  const preparedLines = prepareLines(blocks, extrasByBlock, innerWidth, options.defaultFontFamily, options.defaultColor, fitScale, lineHeight, letterSpacing)
  let totalHeight = preparedLines.reduce((sum, line) => sum + line.height, 0)
  totalHeight += blocks.reduce((sum, block, index) => sum + paragraphGap(blocks[index - 1], block, paragraphSpace), 0) + (blocks.at(-1)?.marginBottom ?? 0)
  const vOffset = vAlign === 'middle'
    ? Math.max(0, (innerHeight - totalHeight) / 2)
    : vAlign === 'bottom'
      ? Math.max(0, innerHeight - totalHeight)
      : 0

  let y = options.y + inset[0] + vOffset
  let previousBlock: TextFitBlock | undefined
  const layoutLines: RichTextLayoutLine[] = []

  for (const line of preparedLines) {
    if (previousBlock !== line.block) y += paragraphGap(previousBlock, line.block, paragraphSpace)
    const indent = listColumnInset(line.block, fitScale)
    const align = line.block.align || (line.block.listItem ? 'left' : options.align) || 'left'
    const available = innerWidth - indent
    let x = options.x + inset[3] + indent
    if (align === 'center') x += Math.max(0, (available - line.width) / 2)
    else if (align === 'right') x += Math.max(0, available - line.width)

    const baseline = lineBaseline(measureCtx, line, y, options.defaultFontFamily, fitScale)
    const positioned: RichTextPositionedItem[] = []

    if (line.block.listMarker && previousBlock !== line.block) {
      // Match CSS `ul > li::marker / ol > li::marker`: sized in the list's own
      // `1em`, regular weight, and `currentColor` from <li>/<ul> (not an inner span).
      const markerEm = Math.max(1, (line.block.listFontSize ?? line.block.paragraphSize ?? DEFAULT_TEXT_FONT_SIZE) * fitScale)
      const markerFamily = line.block.listOrdered
        ? (line.block.fontFamily || options.defaultFontFamily)
        : "Arial, 'Segoe UI', sans-serif"
      positioned.push({
        kind: 'marker',
        text: line.block.listMarker,
        rightX: options.x + inset[3] + Math.max(0, indent - LIST_MARKER_GAP_EM * markerEm),
        baseline,
        lineTop: y,
        lineHeight: line.height,
        fontFamily: markerFamily,
        fontSize: markerEm,
        color: line.block.listColor || options.defaultColor,
        ordered: !!line.block.listOrdered,
      })
    }

    for (const fragment of line.fragments) {
      x += fragment.gapBefore
      const run = line.items[fragment.itemIndex]
      const extra = line.extras[fragment.itemIndex] || {}
      if (!run) {
        x += fragment.occupiedWidth
        continue
      }
      if (run.mathLatex) {
        const color = run.color || options.defaultColor
        const chipW = fragment.occupiedWidth
        const chipH = runVisualSize(run) * fitScale
        const chipY = y + Math.max(0, (line.height - chipH) / 2)
        positioned.push({
          kind: 'math',
          latex: run.mathLatex,
          display: !!run.mathDisplay,
          x,
          y: chipY,
          width: chipW,
          height: chipH,
          lineTop: y,
          lineHeight: line.height,
          baseline,
          fontSize: Math.max(0.1, run.size * fitScale),
          fontFamily: run.fontFamily || options.defaultFontFamily,
          color,
        })
        x += fragment.occupiedWidth
        continue
      }
      if (!fragment.text) {
        x += fragment.occupiedWidth
        continue
      }
      let decorationWidth = fragment.occupiedWidth
      if ((run.underline || run.strikethrough) && measureCtx) {
        measureCtx.font = fontOf(run, options.defaultFontFamily, fitScale)
        const metrics = measureCtx.measureText(fragment.text)
        decorationWidth = letterSpacing
          ? metrics.width + Math.max(0, graphemeCount(fragment.text) - 1) * letterSpacing
          : metrics.width
      }
      positioned.push({
        kind: 'text',
        text: fragment.text,
        x,
        baseline,
        lineTop: y,
        lineHeight: line.height,
        width: fragment.occupiedWidth,
        decorationWidth,
        fontFamily: run.fontFamily || options.defaultFontFamily,
        fontSize: Math.max(0.1, run.size * fitScale),
        bold: !!run.bold,
        fontWeight: run.bold ? 700 : (run.fontWeight || 400),
        italic: !!run.italic,
        color: run.color || options.defaultColor,
        underline: !!run.underline,
        strikethrough: !!run.strikethrough,
        highlight: extra.highlight,
        link: extra.link,
        isCode: extra.isCode,
        superscript: extra.superscript,
        subscript: extra.subscript,
        letterSpacing,
      })
      x += fragment.occupiedWidth
    }

    layoutLines.push({
      top: y,
      height: line.height,
      baseline,
      width: line.width,
      items: positioned,
    })
    y += line.height
    previousBlock = line.block
  }

  return {
    fitScale,
    totalHeight,
    vertical: false,
    lines: layoutLines,
  }
}

const paintPositionedRun = (
  ctx: CanvasRenderingContext2D,
  item: RichTextPositionedRun,
) => {
  const style = item.italic ? 'italic' : 'normal'
  const weight = item.bold ? '700' : String(item.fontWeight || 400)
  ctx.font = `${style} ${weight} ${item.fontSize}px ${quoteFamily(item.fontFamily)}`
  ctx.fillStyle = item.color || '#333'
  const canvasText = ctx as CanvasRenderingContext2D & { letterSpacing?: string }
  if ('letterSpacing' in canvasText) canvasText.letterSpacing = `${item.letterSpacing}px`
  ctx.fillText(item.text, item.x, item.baseline)
  if (!item.underline && !item.strikethrough) return
  const width = item.decorationWidth
  const size = item.fontSize
  ctx.lineWidth = Math.max(0.75, size * 0.055)
  ctx.strokeStyle = item.color || '#333'
  if (item.underline) {
    ctx.beginPath()
    ctx.moveTo(item.x, item.baseline + Math.max(1, size * 0.08))
    ctx.lineTo(item.x + width, item.baseline + Math.max(1, size * 0.08))
    ctx.stroke()
  }
  if (item.strikethrough) {
    ctx.beginPath()
    ctx.moveTo(item.x, item.baseline - size * 0.3)
    ctx.lineTo(item.x + width, item.baseline - size * 0.3)
    ctx.stroke()
  }
}

/**
 * Paint ProseMirror HTML without mounting DOM. Pretext owns Unicode-aware
 * wrapping; Canvas owns glyph shaping and rasterization at the final DPR.
 */
export const paintRichText = (
  ctx: CanvasRenderingContext2D,
  options: CanvasTextPaintOptions,
): number => {
  if (!options.html || !(options.width > 0) || (options.vertical && !(options.height > 0))) return 0
  const layout = layoutRichText({ ...options, measureCtx: ctx })
  if (!layout.lines.length) return 0

  ctx.save()
  ctx.globalAlpha *= options.opacity ?? 1
  if (options.shadow) {
    ctx.shadowOffsetX = options.shadow.h
    ctx.shadowOffsetY = options.shadow.v
    ctx.shadowBlur = options.shadow.blur
    ctx.shadowColor = options.shadow.color
  }
  if (layout.vertical && layout.verticalOrigin) {
    ctx.translate(layout.verticalOrigin.x, layout.verticalOrigin.y)
    ctx.rotate(Math.PI / 2)
  }

  for (const line of layout.lines) {
    for (const item of line.items) {
      if (item.kind === 'marker') {
        ctx.font = `normal 400 ${item.fontSize}px ${quoteFamily(item.fontFamily)}`
        ctx.fillStyle = item.color
        ctx.textAlign = 'right'
        ctx.textBaseline = 'alphabetic'
        ctx.fillText(item.text, item.rightX, item.baseline)
        ctx.textAlign = 'left'
        continue
      }
      if (item.kind === 'math') {
        const raster = getInlineMathRaster(
          item.latex,
          item.fontSize,
          item.color,
          item.display,
          options.invalidate ?? (() => {}),
          options.onIncomplete,
        )
        if (raster && item.width > 0 && item.height > 0) {
          const natW = Math.max(1, raster.width)
          const natH = Math.max(1, raster.height)
          const scale = Math.min(item.width / natW, item.height / natH)
          const dw = natW * scale
          const dh = natH * scale
          ctx.drawImage(raster, item.x, item.y + Math.max(0, (item.height - dh) / 2), dw, dh)
        }
        else {
          options.onIncomplete?.()
          if (item.width > 0) {
            ctx.save()
            ctx.font = `normal 400 ${item.fontSize}px ${quoteFamily(item.fontFamily)}`
            ctx.fillStyle = item.color
            ctx.textAlign = 'left'
            ctx.textBaseline = 'middle'
            ctx.fillText(latexFallbackText(item.latex), item.x, item.lineTop + item.lineHeight / 2, item.width)
            ctx.restore()
          }
        }
        continue
      }
      ctx.textAlign = 'left'
      ctx.textBaseline = 'alphabetic'
      paintPositionedRun(ctx, item)
    }
  }

  ctx.restore()
  return layout.totalHeight
}

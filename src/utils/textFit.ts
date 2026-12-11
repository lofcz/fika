/**
 * Shared text-fitting primitives built on `@chenglou/pretext`.
 *
 * Given a fixed-size text box, find the largest uniform font factor at which
 * the content still fits — by measuring wrapped line count with pretext, then
 * painting that factor as *actual font sizes* (Excel shrink-to-fit). Never a
 * CSS zoom of the authored layout: zoom keeps the original wraps and scales
 * paragraph gaps, which leaves a large empty region under the last line.
 *
 * pretext uses canvas, so this only does real work in a DOM/canvas runtime;
 * callers wrap usage so a non-DOM context falls back gracefully.
 */
import { DEFAULT_TEXT_INSET } from './textInset';
import { layout as pretextLayout, prepare as pretextPrepare, clearCache as clearPretextCache } from '@chenglou/pretext';
import { prepareRichInline, layoutNextRichInlineLineRange, type PreparedRichInline, type RichInlineCursor, type RichInlineLineRange } from '@chenglou/pretext/rich-inline';
import { normalizeFittedFontSizes } from './richTextFontSize';
import { cssLengthParts, cssLengthToPx } from './cssLength';
import { estimateInlineMathBox, isPlausibleInlineMathBox, MATH_CLASS } from './inlineMathBox';

/** ProseMirror's default text size (assets/styles/prosemirror.scss). */
export const DEFAULT_TEXT_FONT_SIZE = 16;
export const MATH_FONT_CHANGE_TOKEN = '__math__';
let fontRevision = 0;
let mathRevision = 0;
const familyRevisions = new Map<string, number>();

export function normalizeFontFamilyName(family: string | null | undefined): string {
  if (!family) return '';
  const primary = family.split(',')[0] || '';
  return primary.replace(/^['"]+|['"]+$/g, '').trim().toLowerCase();
}

export function getFontRevision(): number {
  return fontRevision;
}

export function getMathRevision(): number {
  return mathRevision;
}

/**
 * Revision scoped to the specific font families (and optional math) a slide uses,
 * so unrelated font arrivals never invalidate unaffected thumbnail bitmaps.
 */
export function getScopedFontRevision(families: Iterable<string>, hasMath: boolean): string {
  let acc = hasMath ? `m${mathRevision}` : 'm0';
  for (const raw of families) {
    const name = normalizeFontFamilyName(raw);
    if (!name) continue;
    const rev = familyRevisions.get(name);
    if (rev) acc += `|${name}:${rev}`;
  }
  if (hasMath) {
    for (const [name, rev] of familyRevisions) {
      if (name.includes('katex')) acc += `|${name}:${rev}`;
    }
  }
  return acc;
}
/**
 * Live text boxes use `$textElementFont` when the theme/element family is
 * empty. Canvas wrap must use the same stack — generic `sans-serif` is a
 * different face and packs a different number of words per line.
 */
export const DEFAULT_TEXT_FONT_FAMILY = 'Calibri, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol"'
/** @deprecated Use DEFAULT_TEXT_FONT_FAMILY */
export const DEFAULT_FIT_FONT_FAMILY = DEFAULT_TEXT_FONT_FAMILY

export function resolvePaintFontFamily(family?: string | null): string {
  return usableFamily(family) || DEFAULT_TEXT_FONT_FAMILY
}
/** Matches `ul, ol { padding-inline-start: 1em }` when the list has no inline pad. */
export const DEFAULT_LIST_PADDING_EM = 1;
/** Matches `li { padding-inline-start: 0.5333333333em }` (marker-to-text gap). */
export const LIST_MARKER_GAP_EM = 0.4 * (4 / 3);
/**
 * @deprecated Prefer per-block `listIndentPx` from the imported list padding.
 * Kept as a fallback indent (px) when a list item has no padding of its own.
 */
export const BULLET_INDENT = 40;

export interface TextFitRun {
  text: string;
  size: number;
  bold?: boolean;
  fontWeight?: number;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  color?: string;
  fontFamily?: string;
  /** Authored TeX from `span.fika-math[data-latex]` — painted as a raster chip. */
  mathLatex?: string;
  mathDisplay?: boolean;
  /** Chip width at authored `size` (not yet fit-scaled). */
  extraWidth?: number;
  /** Chip height at authored `size` (fractions are taller than the font). */
  mathHeight?: number;
}

/** A single measurable text block (one paragraph or one list item). */
export interface TextFitBlock {
  /** Plain text of the block (markers stripped). */
  text: string;
  /** Explicit preformatted text and hard breaks retain authored whitespace. */
  whiteSpace?: 'pre-wrap';
  /** Authored font size in px (its largest run, to stay safe). */
  size: number;
  /** Paragraph properties are independent of the largest inline font. */
  paragraphSize?: number;
  paragraphIndent?: number;
  lineHeight?: number;
  lineHeightPx?: number;
  marginTop?: number;
  marginBottom?: number;
  bold?: boolean;
  fontWeight?: number;
  italic?: boolean;
  fontFamily: string;
  /** When true, a list marker indent is subtracted from the text column. */
  listItem?: boolean;
  /** True for the first `<li>` in a list (CSS `ul, ol { margin: 0 }` has no gap above it). */
  firstInList?: boolean;
  /** Computed CSS font-size (px, unscaled) of `<li>`/`<ul>`/`<ol>` that governs `1em` list padding and `::marker`. */
  listFontSize?: number;
  /** Computed CSS `currentColor` on `<li>`/`<ul>`/`<ol>` used for `::marker`. */
  listColor?: string;
  /** True for `<ol>`, false for `<ul>`. */
  listOrdered?: boolean;
  /** `ul`/`ol` padding-inline-start in px, when authored as px. */
  listIndentPx?: number;
  /** `ul`/`ol` padding-inline-start in em, when authored as em. */
  listIndentEm?: number;
  /**
   * Mixed-size runs inside one paragraph, measured exactly: each run gets its
   * own font and pretext's rich-inline line breaker, so wrapping and per-line
   * heights match what the browser paints (a 57px body with one 120px word
   * wraps like 57px and only that one line is 120px tall).
   */
  runs?: TextFitRun[];
  /** Canvas/static-paint metadata. It does not affect fitting math. */
  align?: 'left' | 'center' | 'right' | 'justify';
  listMarker?: string;
}
export interface MeasureBlocksOptions {
  /** Box content width in px (insets already removed). */
  innerWidth: number;
  /** Line height multiplier (e.g. 1.5). */
  lineHeight: number;
  /**
   * Vertical gap between consecutive blocks, in px. CSS `--paragraphSpace` is
   * a fixed px value on the box — it does **not** shrink with the font (Excel
   * cell padding / our fittedContent paint). Do not scale this with sizeScale.
   */
  blockSpace?: number;
  /** Fallback list gutter in px when a list item has no `listIndentPx`/`Em`. */
  bulletIndent?: number;
  letterSpacing?: number;
  /** Multiply every block's font size by this factor before measuring (default 1). */
  sizeScale?: number;
}
function roundTo(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Extra inner-height reserved so overflow:hidden does not clip glyph ink that
 *  sits outside the CSS line box (PowerPoint lnSpcReduction / line-height < 1).
 *  Sized from the font, not a fixed slab — large pads look like over-shrink. */
export function fitClipPadding(maxFontSize: number, lineHeight: number): number {
  const tight = Math.max(0, 1.2 - lineHeight);
  return Math.max(3, Math.ceil(Math.max(0, maxFontSize) * Math.max(tight, 0.08) * 0.55));
}
export const MIN_FIT_SCALE = 0.2;

/**
 * Excel-style shrink-to-fit from a *real* laid-out height: the largest scale
 * `<= 1` at which `contentHeight * scale <= innerHeight`. Never grows past 100%.
 * When content already fits, returns 1 (empty space in a tall box is authored).
 */
export function fitScaleFromContentHeight(contentHeight: number, innerHeight: number, options?: {
  minScale?: number;
}): number {
  const minScale = options?.minScale ?? MIN_FIT_SCALE;
  if (!(contentHeight > 0) || !(innerHeight > 0)) return 1;
  if (contentHeight <= innerHeight) return 1;
  return Math.round(Math.max(minScale, innerHeight / contentHeight) * 10000) / 10000;
}

/**
 * Natural (unzoomed) scroll height of a text-fit host. Forces zoom to 1 for
 * one synchronous layout read (no clone — cloning a focused ProseMirror can
 * under-measure and snap the scale back to 100% on click). Width is locked to
 * the box inner width because Chrome `zoom` shrinks `clientWidth`.
 */
/**
 * Content-box size of the clipped text frame (padding already removed).
 * Prefers the live DOM box so shrink-to-fit tracks applyLiveSize / resize
 * instead of the last committed store width/height.
 */
export function innerBoxFromContentElement(
  box: HTMLElement | null | undefined,
  fallback: { innerWidth: number; innerHeight: number },
): { innerWidth: number; innerHeight: number } {
  if (!box) return fallback
  const style = getComputedStyle(box)
  const innerWidth = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  const innerHeight = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
  if (!(innerWidth > 1) || !(innerHeight > 1)) return fallback
  return { innerWidth, innerHeight }
}

const parseStylePx = (value: string | undefined): number => {
  if (!value) return 0
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * Inner box from applyLiveSize inline styles + authored inset.
 * No getComputedStyle / clientWidth — safe on the resize hot path.
 */
export function innerBoxFromLiveStyles(
  box: HTMLElement | null | undefined,
  el: { width: number; height: number; inset?: readonly [number, number, number, number] },
): { innerWidth: number; innerHeight: number } {
  const inset = el.inset ?? DEFAULT_TEXT_INSET
  const width = parseStylePx(box?.style.width) || el.width
  const height = parseStylePx(box?.style.height) || el.height
  return {
    innerWidth: Math.max(1, width - inset[1] - inset[3]),
    innerHeight: Math.max(1, height - inset[0] - inset[2]),
  }
}

export function contentBoxOfHost(host: HTMLElement | null | undefined): HTMLElement | null {
  if (!host) return null
  return (host.closest('[data-live-box]') as HTMLElement | null) ?? host.parentElement
}

export function measureUnzoomedScrollHeight(host: HTMLElement, innerWidth: number): number {
  const content = host.querySelector('.ProseMirror, .ProseMirror-static, .prosemirror-editor') as HTMLElement | null;
  const target = content || host;
  const prevZoom = host.style.zoom;
  const prevWidth = host.style.width;
  host.style.zoom = '1';
  host.style.width = `${Math.max(1, innerWidth)}px`;
  const height = Math.max(target.scrollHeight, target.offsetHeight);
  host.style.zoom = prevZoom;
  host.style.width = prevWidth;
  return height;
}
function quoteFontFamily(family: string): string {
  const trimmed = (family || '').trim();
  if (!trimmed) return DEFAULT_TEXT_FONT_FAMILY;
  if (trimmed.includes(',')) return trimmed;
  const unquoted = trimmed.replace(/^['"]+|['"]+$/g, '');
  if (/^[a-zA-Z0-9-]+$/.test(unquoted)) return unquoted;
  return `"${unquoted.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
function canvasFont(block: TextFitBlock, size: number): string {
  const style = block.italic ? 'italic' : 'normal';
  const weight = block.bold ? '700' : String(block.fontWeight || 400);
  return `${style} ${weight} ${size}px ${quoteFontFamily(block.fontFamily)}`;
}
export function listColumnInset(block: TextFitBlock, sizeScale = 1, fallbackIndent?: number): number {
  if (!block.listItem) return (block.paragraphIndent || 0) * sizeScale;
  const em = (block.listFontSize ?? block.paragraphSize ?? DEFAULT_TEXT_FONT_SIZE) * sizeScale;
  const gutter = block.listIndentPx != null
    ? block.listIndentPx
    : block.listIndentEm != null
      ? block.listIndentEm * em
      : fallbackIndent ?? DEFAULT_LIST_PADDING_EM * em;
  return gutter + LIST_MARKER_GAP_EM * em;
}

/**
 * Total wrapped height (px) of `blocks` laid out in a column of `innerWidth`,
 * with each block's font size multiplied by `sizeScale`. Each block is measured
 * independently with pretext, then summed with the (unscaled, px-fixed)
 * inter-block gap. Returns 0 for an empty input.
 */
/** Canvas font for one run at a scaled size. */
const runFont = (run: { bold?: boolean; fontWeight?: number; italic?: boolean }, family: string, size: number): string => {
  const style = run.italic ? 'italic' : 'normal'
  const weight = run.bold ? '700' : String(run.fontWeight || 400)
  return `${style} ${weight} ${size}px ${quoteFontFamily(family)}`
}

export const pickSpaceRun = (runs: TextFitRun[]): TextFitRun => (
  runs.reduce((best, run) => (
    !run.mathLatex && run.size > (best?.size ?? 0) ? run : best
  ), runs.find(run => !run.mathLatex) || runs[0])
)

/** Line-box size for a run: math chips use the typeset height, not the font. */
export const runVisualSize = (run: TextFitRun): number => (
  Math.max(run.size, run.mathHeight ?? 0)
)

/**
 * Line box for the runs sharing one line. Text costs `size × lineHeight`; a
 * math chip is taller than its font but gets the *same* leading as the words
 * beside it — never leading scaled by its own height — so a fraction widens
 * the line by its excess height only, not by a 3 em gap.
 */
export const lineBoxHeight = (runs: TextFitRun[], sizeScale: number, lineHeight: number): number => {
  let text = 0
  let math = 0
  for (const run of runs) {
    if (run.size > text) text = run.size
    const chip = run.mathHeight ?? 0
    if (chip > math) math = chip
  }
  const leading = Math.max(0, text * (lineHeight - 1))
  return Math.max(text * lineHeight, math + leading) * sizeScale
}

/**
 * Stand-in grapheme for a math chip. pretext drops items whose text is empty
 * or whitespace-only, so a chip must carry one real `text`-kind grapheme to
 * exist in the flow; its glyph advance is subtracted from `extraWidth` so the
 * item occupies exactly the chip width.
 */
export const MATH_PLACEHOLDER = '\uFFFC'

let metricsContext: CanvasRenderingContext2D | null | undefined
const fontMetricsCache = new Map<string, { ascent: number; descent: number }>()
export const fixedLineMetrics = (block: TextFitBlock, runs: TextFitRun[], scale: number) => {
  if (metricsContext === undefined && typeof document !== 'undefined') {
    metricsContext = document.createElement('canvas').getContext('2d')
  }
  let ascent = 0, descent = 0
  // CSS aligns every inline box AND the paragraph's own strut on one baseline.
  // With absolute leading, different font sizes can make the line taller than
  // that leading, even though each inline box has the same line-height.
  for (const run of [{ text: '', size: block.paragraphSize || DEFAULT_TEXT_FONT_SIZE, fontFamily: block.fontFamily }, ...runs]) {
    const size = run.size * scale
    const font = runFont(run, run.fontFamily || block.fontFamily, size)
    let metrics = fontMetricsCache.get(font)
    if (!metrics) {
      if (metricsContext) metricsContext.font = font
      const measured = metricsContext?.measureText('Hg')
      metrics = { ascent: measured?.fontBoundingBoxAscent || size * .8, descent: measured?.fontBoundingBoxDescent || size * .2 }
      if (fontMetricsCache.size > 1000) fontMetricsCache.clear()
      fontMetricsCache.set(font, metrics)
    }
    const halfLeading = ((block.lineHeightPx || 0) - metrics.ascent - metrics.descent) / 2
    ascent = Math.max(ascent, metrics.ascent + halfLeading)
    descent = Math.max(descent, metrics.descent + halfLeading)
  }
  return { ascent, descent }
}

export const blockLineBoxHeight = (block: TextFitBlock, runs: TextFitRun[], scale: number, fallback: number): number => {
  if (block.lineHeightPx != null) {
    const metrics = fixedLineMetrics(block, runs, scale)
    return Math.max(metrics.ascent + metrics.descent, ...runs.map(run => (run.mathHeight || 0) * scale))
  }
  return Math.max((block.paragraphSize || DEFAULT_TEXT_FONT_SIZE) * scale * (block.lineHeight ?? fallback),
    lineBoxHeight(runs, scale, block.lineHeight ?? fallback));
}

export const paragraphGap = (previous: TextFitBlock | undefined, block: TextFitBlock, fallback: number): number => {
  if (!previous) return block.marginTop ?? 0;
  // CSS `ul, ol { margin: 0; li { margin: 0; } li + li { margin-top: var(--paragraphSpace); } }`
  // adds no inter-block gap above the first <li> of a list.
  const top = block.marginTop ?? (block.firstInList ? 0 : fallback);
  return Math.max(previous.marginBottom ?? 0, top);
}
const placeholderWidthCache = new Map<string, number>()
const spaceWidthCache = new Map<string, number>()
let placeholderCtx: CanvasRenderingContext2D | null | undefined
const measureCanvasContext = (): CanvasRenderingContext2D | null => {
  if (placeholderCtx === undefined) {
    placeholderCtx = typeof document === 'undefined'
      ? null
      : document.createElement('canvas').getContext('2d')
  }
  return placeholderCtx
}
const placeholderWidth = (font: string): number => {
  const cached = placeholderWidthCache.get(font)
  if (cached !== undefined) return cached
  const ctx = measureCanvasContext()
  let width = 0
  if (ctx) {
    ctx.font = font
    width = ctx.measureText(MATH_PLACEHOLDER).width
  }
  placeholderWidthCache.set(font, width)
  return width
}

/**
 * Live ProseMirror uses `white-space: break-spaces`: the space after the last
 * word on a line still occupies width, so the wrap column is one space
 * narrower than the content box. pretext is `white-space: normal` and would
 * otherwise pack an extra word per line (thumb vs slide).
 */
export const measureSpaceWidth = (font: string): number => {
  const cached = spaceWidthCache.get(font)
  if (cached !== undefined) return cached
  const ctx = measureCanvasContext()
  let width = 0
  if (ctx) {
    ctx.font = font
    width = ctx.measureText(' ').width
  }
  spaceWidthCache.set(font, width)
  return width
}

export const breakSpacesWrapWidth = (width: number, spaceWidth: number): number => (
  Math.max(1, width - Math.max(0, spaceWidth))
)

export const editorWrapWidth = (width: number, font: string): number => (
  breakSpacesWrapWidth(width, measureSpaceWidth(font))
)

/** Match break-spaces without reserving a nonexistent space after the final line. */
export function walkEditorTextLines(
  prepared: PreparedRichInline,
  width: number,
  font: string,
  onLine: (line: RichInlineLineRange) => void,
) {
  let cursor: RichInlineCursor | undefined
  while (true) {
    const full = layoutNextRichInlineLineRange(prepared, width, cursor)
    if (!full) return
    const final = !layoutNextRichInlineLineRange(prepared, width, full.end)
    const line = final ? full : layoutNextRichInlineLineRange(prepared, editorWrapWidth(width, font), cursor)!
    onLine(line)
    cursor = line.end
  }
}

export const richInlineFromRun = (
  run: TextFitRun,
  font: string,
  sizeScale: number,
  letterSpacing?: number,
) => ({
  text: run.mathLatex ? MATH_PLACEHOLDER : run.text,
  font,
  ...(letterSpacing ? { letterSpacing } : {}),
  ...(run.mathLatex ? {
    break: 'never' as const,
    extraWidth: Math.max(0, (run.extraWidth ?? 0) * sizeScale - placeholderWidth(font)),
  } : {}),
})

const richInlineCache = new Map<string, ReturnType<typeof prepareRichInline>>()
const RICH_INLINE_CACHE_MAX = 600

export const prepareRichInlineCached = (
  items: Array<ReturnType<typeof richInlineFromRun>>,
  whiteSpace?: TextFitBlock['whiteSpace'],
  letterSpacing?: number,
): ReturnType<typeof prepareRichInline> => {
  const key = `${items.map(item => `${item.font}\0${item.text}\0${item.extraWidth ?? 0}\0${item.break ?? ''}`).join('\x1f')}\0${letterSpacing ?? 0}\0${whiteSpace ?? 'normal'}`
  let prepared = richInlineCache.get(key)
  if (!prepared) {
    prepared = prepareRichInline(items, { whiteSpace })
    if (richInlineCache.size >= RICH_INLINE_CACHE_MAX) {
      const oldest = richInlineCache.keys().next().value
      if (oldest !== undefined) richInlineCache.delete(oldest)
    }
    richInlineCache.set(key, prepared)
  }
  return prepared
}

/**
 * Exact height of a mixed-size block: rich-inline breaks lines across the
 * per-run fonts; every line costs the max run size on it × lineHeight.
 */
const measureRunsHeight = (
  runs: NonNullable<TextFitBlock['runs']>,
  family: string,
  sizeScale: number,
  width: number,
  lineHeight: number,
  letterSpacing?: number,
  whiteSpace?: TextFitBlock['whiteSpace'],
  block?: TextFitBlock,
): number => {
  const items = runs.map(run => richInlineFromRun(
    run,
    runFont(run, run.fontFamily || family, run.size * sizeScale),
    sizeScale,
    letterSpacing,
  ))
  const prepared = prepareRichInlineCached(items, whiteSpace, letterSpacing)
  const spaceRun = pickSpaceRun(runs)
  let height = 0
  walkEditorTextLines(prepared, Math.max(1, width), runFont(spaceRun, spaceRun.fontFamily || family, spaceRun.size * sizeScale), line => {
    const lineRuns: TextFitRun[] = []
    for (const fragment of line.fragments) {
      const run = runs[fragment.itemIndex]
      if (run) lineRuns.push(run)
    }
    height += block ? blockLineBoxHeight(block, lineRuns.length ? lineRuns : runs, sizeScale, lineHeight) : lineBoxHeight(lineRuns.length ? lineRuns : runs, sizeScale, lineHeight)
  })
  return Math.max(height, block ? blockLineBoxHeight(block, runs, sizeScale, lineHeight) : lineBoxHeight(runs, sizeScale, lineHeight))
}

/**
 * Global pretext prepare cache: the fit search re-prepares the same (text,
 * font) pair across candidates and frames — canvas prepares are the hot cost
 * of the re-wrap search, and handles are immutable.
 */
const preparedHandleCache = new Map<string, ReturnType<typeof pretextPrepare>>()
const PREPARED_CACHE_MAX = 600
const prepareCached = (text: string, font: string, letterSpacing?: number, whiteSpace?: TextFitBlock['whiteSpace']) => {
  const key = `${text.length}\0${text}\0${font}\0${letterSpacing ?? 0}\0${whiteSpace ?? 'normal'}`
  let prepared = preparedHandleCache.get(key)
  if (!prepared) {
    prepared = pretextPrepare(text, font, { letterSpacing, whiteSpace })
    if (preparedHandleCache.size >= PREPARED_CACHE_MAX) {
      const oldest = preparedHandleCache.keys().next().value
      if (oldest !== undefined) preparedHandleCache.delete(oldest)
    }
    preparedHandleCache.set(key, prepared)
  }
  return prepared
}

export function measureTextBlocksHeight(blocks: TextFitBlock[], options: MeasureBlocksOptions): number {
  if (!blocks.length) return 0;
  const sizeScale = options.sizeScale ?? 1;
  let total = 0;
  let previous: TextFitBlock | undefined;
  for (const block of blocks) {
    total += paragraphGap(previous, block, options.blockSpace ?? 0);
    previous = block;
    const width = Math.max(1, options.innerWidth - listColumnInset(block, sizeScale, options.bulletIndent));
    if (block.runs?.length) {
      // Mixed-size paragraph: measure exactly — rich-inline breaks lines across
      // the per-run fonts and each line costs its own max run size.
      total += measureRunsHeight(block.runs, block.fontFamily, sizeScale, width, options.lineHeight, options.letterSpacing, block.whiteSpace, block)
      continue
    }
    const size = block.size * sizeScale;
    if (size <= 0) continue;
    const lineHeightPx = blockLineBoxHeight(block, [{ text: '', size: block.size }], sizeScale, options.lineHeight);
    const font = canvasFont(block, size);
    const prepared = prepareCached(block.text, font, options.letterSpacing || undefined, block.whiteSpace);
    total += Math.max(lineHeightPx, pretextLayout(prepared, editorWrapWidth(width, font), lineHeightPx).height);
  }
  total += previous?.marginBottom ?? 0;
  return total
}
export interface FitFontScaleOptions {
  innerWidth: number;
  innerHeight: number;
  lineHeight: number;
  blockSpace?: number;
  bulletIndent?: number;
  letterSpacing?: number;
  /** Smallest font factor to fall back to before clipping takes over (default 0.1). */
  minScale?: number;
  minFontSize?: number;
}

/** Never make any authored run smaller than the caller's explicit floor. */
export function minimumTextFitScale(blocks: TextFitBlock[], minFontSize?: number): number {
  if (!minFontSize || !Number.isFinite(minFontSize) || minFontSize <= 0) return 0;
  const sizes = blocks.flatMap(block => block.runs?.length
    ? block.runs.filter(run => run.text.trim()).map(run => run.size)
    : block.text.trim() ? [block.size] : []).filter(size => Number.isFinite(size) && size > 0);
  return sizes.length ? minFontSize / Math.min(...sizes) : 0;
}
function measureAt(blocks: TextFitBlock[], options: FitFontScaleOptions, sizeScale: number): number {
  return measureTextBlocksHeight(blocks, {
    innerWidth: options.innerWidth,
    lineHeight: options.lineHeight,
    blockSpace: options.blockSpace,
    bulletIndent: options.bulletIndent,
    letterSpacing: options.letterSpacing,
    sizeScale
  });
}

/**
 * Largest uniform font factor in `[minScale, 1]` at which `blocks` fit
 * `innerHeight`, found by binary search over pretext measurements. The factor
 * multiplies the authored font sizes; because wrapping changes as the type
 * shrinks, this re-measures at each candidate (not a single geometric divide).
 * Returns 1 when content already fits (or measurement isn't possible).
 */
export function fitFontScaleForBlocks(blocks: TextFitBlock[], options: FitFontScaleOptions): number {
  const minScale = Math.max(options.minScale ?? 0.1, minimumTextFitScale(blocks, options.minFontSize));
  if (minScale >= 1) return minScale;
  if (!blocks.length || options.innerWidth <= 2 || options.innerHeight <= 2) return 1;
  try {
    const h1 = measureAt(blocks, options, 1);
    if (h1 <= options.innerHeight) return 1;
    let lo = minScale;
    let hi = 1;
    let best = minScale;
    // Analytical 2D-area first guess (`sqrt(innerHeight / h1)`): wrapped text
    // height shrinks super-linearly with scale, so probing near the analytical
    // root narrows `[lo, hi]` sharply and cuts Pretext prepares roughly in half.
    const ratio = options.innerHeight / Math.max(1, h1);
    const guess = Math.max(lo + 0.002, Math.min(hi - 0.002, Math.sqrt(ratio)));
    if (guess > lo && guess < hi) {
      if (measureAt(blocks, options, guess) <= options.innerHeight) {
        best = guess;
        lo = guess;
        const upper = Math.min(hi - 0.002, guess * 1.15);
        if (upper > lo && measureAt(blocks, options, upper) > options.innerHeight) {
          hi = upper;
        }
      }
      else {
        hi = guess;
        const lower = Math.max(lo + 0.002, Math.min(guess * 0.82, ratio));
        if (lower < hi && measureAt(blocks, options, lower) <= options.innerHeight) {
          best = lower;
          lo = lower;
        }
      }
    }
    // Refine to 0.1% font precision (matching useTextFit's DOM search).
    for (let i = 0; i < 10 && hi - lo > 0.001; i++) {
      const mid = (lo + hi) / 2;
      if (measureAt(blocks, options, mid) <= options.innerHeight) {
        best = mid;
        lo = mid;
      } else hi = mid;
    }
    return best;
  } catch {
    return 1;
  }
}

/**
 * Uniform zoom factor `innerHeight / height(authored)` — wrapping stays at the
 * authored size. Only for the live editor (authored HTML + CSS zoom). Fitted
 * static/thumbnail paint must use {@link fitFontScaleForBlocks} instead.
 */
export function fitZoomScaleForBlocks(blocks: TextFitBlock[], options: FitFontScaleOptions): number {
  const minScale = options.minScale ?? 0.1;
  if (!blocks.length || options.innerWidth <= 2 || options.innerHeight <= 2) return 1;
  try {
    const height = measureAt(blocks, options, 1);
    if (height <= options.innerHeight) return 1;
    return Math.max(minScale, Math.min(1, options.innerHeight / height));
  } catch {
    return 1;
  }
}

export type FitMeasureSession = {
  key: string
  lineHeight: number
  maxFont: number
  letterSpacing?: number
  items: Array<{
    block: TextFitBlock
    size: number
    handle: ReturnType<typeof pretextPrepare>
  }>
}

export function fitSessionKey(
  html: string,
  fontFamily: string,
  lineHeight: number,
  letterSpacing: number,
  locale: string,
  defaultSize = DEFAULT_TEXT_FONT_SIZE,
): string {
  return `${fontRevision}\0${locale}\0${fontFamily}\0${lineHeight}\0${letterSpacing}\0${defaultSize}\0${html}`
}

/**
 * One-time pretext `prepare()` for authored font sizes. Resize then only
 * calls `layout()` with the new width (no canvas, no DOM, no re-prepare).
 */
export function createFitMeasureSession(
  html: string,
  options: {
    key: string
    defaultFontFamily: string
    lineHeight: number
    letterSpacing?: number
    /** Painted size for runs with no inline `font-size` (placeholder body is 20, not 16). */
    defaultSize?: number
  },
): FitMeasureSession | null {
  const defaultSize = options.defaultSize ?? DEFAULT_TEXT_FONT_SIZE
  const { blocks } = extractFitBlocksFromHtml(html, {
    defaultFontFamily: options.defaultFontFamily,
    defaultSize,
  })
  const maxFont = blocks.reduce((max, block) => Math.max(max, block.size), defaultSize)
  if (!blocks.length) {
    return { key: options.key, lineHeight: options.lineHeight, maxFont, items: [] }
  }
  try {
    const prepareOptions = options.letterSpacing ? { letterSpacing: options.letterSpacing } : undefined
    return {
      key: options.key,
      lineHeight: options.lineHeight,
      maxFont,
      letterSpacing: options.letterSpacing,
      items: blocks.map(block => ({
        block,
        size: block.size,
        handle: pretextPrepare(block.text, canvasFont(block, block.size), { ...prepareOptions, whiteSpace: block.whiteSpace }),
      })),
    }
  }
  catch {
    return null
  }
}

/** Resize hot path: pure `layout()` over cached prepare handles. */
export function measureSessionHeight(
  session: FitMeasureSession,
  innerWidth: number,
  blockSpace = 0,
  bulletIndent?: number,
): number {
  if (!session.items.length) return 0
  let total = 0
  let previous: TextFitBlock | undefined
  for (const item of session.items) {
    total += paragraphGap(previous, item.block, blockSpace)
    previous = item.block
    const width = Math.max(1, innerWidth - listColumnInset(item.block, 1, bulletIndent))
    if (item.block.runs?.length) {
      total += measureRunsHeight(
        item.block.runs,
        item.block.fontFamily,
        1,
        width,
        session.lineHeight,
        session.letterSpacing,
        item.block.whiteSpace,
        item.block,
      )
      continue
    }
    const lineHeightPx = blockLineBoxHeight(item.block, [{ text: '', size: item.size }], 1, session.lineHeight)
    total += Math.max(lineHeightPx, pretextLayout(item.handle, editorWrapWidth(width, canvasFont(item.block, item.size)), lineHeightPx).height)
  }
  total += previous?.marginBottom ?? 0
  return total
}

export function fitZoomScaleFromSession(
  session: FitMeasureSession,
  innerWidth: number,
  innerHeight: number,
  blockSpace = 0,
): number {
  const pad = fitClipPadding(session.maxFont, session.lineHeight)
  const height = measureSessionHeight(session, innerWidth, blockSpace)
  return fitScaleFromContentHeight(height, Math.max(1, innerHeight - pad))
}


const stripFitScale = normalizeFittedFontSizes
export const stripFitScaleForProbe = stripFitScale

/**
 * Memoized one-shot scales: the live editor keeps a cached measure session,
 * so its zoom never flips when font metrics resolve slightly differently
 * between measurements. The raster must do the same — re-measuring per paint
 * let identical inputs produce different zooms (and different cached booth
 * bitmaps) across repaints.
 */
const fitScaleMemo = new Map<string, number>()
const FIT_SCALE_MEMO_MAX = 400

type InlineMathMeasurer = (latex: string, fontSize: number, display: boolean) => { width: number; height: number } | null
let inlineMathMeasurer: InlineMathMeasurer | null = null

export function registerInlineMathMeasurer(measurer: InlineMathMeasurer) {
  inlineMathMeasurer = measurer
}

export function notifyInlineMathReady() {
  fontRevision++
  mathRevision++
  blocksMemo.clear()
  richInlineCache.clear()
  fitScaleMemo.clear()
  const changed = new Set<string>([MATH_FONT_CHANGE_TOKEN])
  for (const listener of fontChangeListeners) listener(changed)
}

/**
 * Extraction memo: a resize drag or thumbnail scroll changes box geometry or
 * remounts frames while the authored html rarely changes — DOMParser + the run
 * walk + metric signature must not run per frame.
 */
type BlocksMemoEntry = {
  blocks: TextFitBlock[]
  metricKey: string
  /** True when `inlineMathMeasurer` ran on these cached blocks. */
  mathMeasured: boolean
}
const blocksMemo = new Map<string, BlocksMemoEntry>()
const BLOCKS_MEMO_MAX = 400
const computeBlocksMetricKey = (blocks: TextFitBlock[]): string => {
  const parts: string[] = []
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    parts.push(
      `${b.text}\x01${b.whiteSpace ?? ''}\x01${b.size}\x01${b.paragraphSize ?? ''}\x01${b.paragraphIndent ?? ''}\x01${b.lineHeight ?? ''}\x01${b.lineHeightPx ?? ''}\x01${b.marginTop ?? ''}\x01${b.marginBottom ?? ''}\x01${b.bold ? 1 : 0}\x01${b.fontWeight ?? ''}\x01${b.italic ? 1 : 0}\x01${b.fontFamily}\x01${b.listItem ? 1 : 0}\x01${b.firstInList ? 1 : 0}\x01${b.listFontSize ?? ''}\x01${b.listOrdered ? 1 : 0}\x01${b.listIndentPx ?? ''}\x01${b.listIndentEm ?? ''}\x01${b.align ?? ''}\x01${b.listMarker ?? ''}`,
    )
    const runs = b.runs
    if (runs?.length) {
      for (let j = 0; j < runs.length; j++) {
        const r = runs[j]
        parts.push(
          `\x02${r.text}\x03${r.size}\x03${r.bold ? 1 : 0}\x03${r.fontWeight ?? ''}\x03${r.italic ? 1 : 0}\x03${r.underline ? 1 : 0}\x03${r.strikethrough ? 1 : 0}\x03${r.fontFamily ?? ''}\x03${r.mathLatex ?? ''}\x03${r.mathDisplay ? 1 : 0}\x03${r.extraWidth ?? ''}\x03${r.mathHeight ?? ''}`,
        )
      }
    }
  }
  return parts.join('\x04')
}

export const extractBlocksCached = (
  html: string,
  fontFamily: string,
  defaultSize: number,
  defaultWeight?: number,
  defaultItalic?: boolean,
): BlocksMemoEntry => {
  const normalized = stripFitScale(html)
  const key = `${fontRevision}\0${fontFamily}\0${defaultSize}\0${defaultWeight ?? 400}\0${defaultItalic ? 1 : 0}\0${normalized}`
  let entry = blocksMemo.get(key)
  if (!entry) {
    const blocks = extractFitBlocksFromHtml(normalized, {
      defaultFontFamily: fontFamily,
      defaultSize,
      defaultWeight,
      defaultItalic,
    }).blocks
    const mathMeasured = !!inlineMathMeasurer
    if (inlineMathMeasurer) applyMeasuredMathBoxes(blocks, inlineMathMeasurer)
    entry = { blocks, metricKey: computeBlocksMetricKey(blocks), mathMeasured }
    if (blocksMemo.size >= BLOCKS_MEMO_MAX) {
      const oldest = blocksMemo.keys().next().value
      if (oldest !== undefined) blocksMemo.delete(oldest)
    }
    blocksMemo.set(key, entry)
  }
  else {
    blocksMemo.delete(key)
    blocksMemo.set(key, entry)
  }
  return entry
}

export type FitScaleOptions = {
  innerWidth: number
  innerHeight: number
  defaultFontFamily?: string
  defaultSize?: number
  defaultWeight?: number
  defaultItalic?: boolean
  lineHeight: number
  letterSpacing?: number
  blockSpace?: number
  locale?: string
  /** Pre-extracted blocks (e.g. after MathLive refined math chip sizes). */
  blocks?: TextFitBlock[]
  /** Precomputed metricKey from `extractBlocksCached` to skip redundant cache lookup. */
  metricKey?: string
  minFontSize?: number
}

const fitScaleMemoKey = (html: string, options: FitScaleOptions, precomputedMetricKey?: string) => {
  const fontFamily = resolvePaintFontFamily(options.defaultFontFamily)
  const defaultSize = options.defaultSize ?? DEFAULT_TEXT_FONT_SIZE
  const metricKey = precomputedMetricKey
    ?? options.metricKey
    ?? extractBlocksCached(html, fontFamily, defaultSize, options.defaultWeight, options.defaultItalic).metricKey
  // Color rewrites and rendered CSS spelling do not change text geometry.
  const key = fitSessionKey(
    metricKey,
    fontFamily,
    options.lineHeight,
    options.letterSpacing || 0,
    options.locale || 'en',
    defaultSize,
  )
  return `${key}\0${Math.round(options.innerWidth)}x${Math.round(options.innerHeight)}\0${options.blockSpace ?? 0}\0${options.minFontSize ?? 0}`
}

/**
 * Persist a DOM-verified correction: the editor measured the REAL rendered
 * height and found the searched scale overflowing. Remembered so the rail,
 * later applies, and export reuse the corrected value instead of re-overflow.
 */
const fitScaleListeners = new Set<(elementId: string) => void>()
const fitScaleElementVersions = new Map<string, number>()
let fitScaleVersionSeq = 0

export function getElementFitScaleVersion(elementId: string): number {
  return fitScaleElementVersions.get(elementId) ?? 0
}

export type TextFontChangeListener = (families?: ReadonlySet<string>) => void
const fontChangeListeners = new Set<TextFontChangeListener>()
export function subscribeTextFontChanges(listener: TextFontChangeListener) {
  fontChangeListeners.add(listener)
  return () => { fontChangeListeners.delete(listener) }
}

const seenLoadedFontFaces = new Set<string>()
let pendingFontFamilies: Set<string> | null = null
let pendingFontFlushFrame = 0

const flushPendingFontChanges = () => {
  pendingFontFlushFrame = 0
  const families = pendingFontFamilies
  pendingFontFamilies = null
  if (!families || families.size === 0) return
  fontRevision++
  for (const family of families) {
    familyRevisions.set(family, (familyRevisions.get(family) ?? 0) + 1)
    if (family.includes('katex')) mathRevision++
  }
  clearPretextCache()
  preparedHandleCache.clear()
  richInlineCache.clear()
  fontMetricsCache.clear()
  placeholderWidthCache.clear()
  spaceWidthCache.clear()
  blocksMemo.clear()
  fitScaleMemo.clear()
  for (const listener of fontChangeListeners) listener(families)
}

if (typeof document !== 'undefined') document.fonts?.addEventListener('loadingdone', (event) => {
  // Collect only genuinely newly-loaded font faces; ignore already-seen faces
  // so routine `document.fonts.load` checks never cause global invalidation.
  const faces = (event as FontFaceSetLoadEvent | undefined)?.fontfaces
  const newlyLoaded: string[] = []
  if (faces && faces.length > 0) {
    for (const face of faces) {
      if (face.status && face.status !== 'loaded') continue
      const family = normalizeFontFamilyName(face.family)
      if (!family) continue
      const faceKey = `${family}|${face.weight}|${face.style}|${face.unicodeRange}`
      if (seenLoadedFontFaces.has(faceKey)) continue
      seenLoadedFontFaces.add(faceKey)
      newlyLoaded.push(family)
    }
    if (!newlyLoaded.length) return
  }
  else {
    return
  }
  if (!pendingFontFamilies) pendingFontFamilies = new Set()
  for (const family of newlyLoaded) pendingFontFamilies.add(family)
  if (!pendingFontFlushFrame) {
    if (typeof requestAnimationFrame === 'function') {
      pendingFontFlushFrame = requestAnimationFrame(flushPendingFontChanges)
    }
    else {
      pendingFontFlushFrame = 1
      Promise.resolve().then(flushPendingFontChanges)
    }
  }
})
export function subscribeFitScaleChanges(listener: (elementId: string) => void) {
  fitScaleListeners.add(listener)
  return () => { fitScaleListeners.delete(listener) }
}

const FIT_SCALE_CHANGE_EPSILON = 0.0005

export function rememberFitScale(html: string, options: FitScaleOptions, scale: number, elementId?: string) {
  if (!html) return
  const fontFamily = resolvePaintFontFamily(options.defaultFontFamily)
  const defaultSize = options.defaultSize ?? DEFAULT_TEXT_FONT_SIZE
  const { blocks, metricKey } = extractBlocksCached(
    html,
    fontFamily,
    defaultSize,
    options.defaultWeight,
    options.defaultItalic,
  )
  scale = Math.max(scale, minimumTextFitScale(blocks, options.minFontSize))
  const key = fitScaleMemoKey(html, options, metricKey)
  const prev = fitScaleMemo.get(key)
  if (prev !== undefined && Math.abs(prev - scale) < FIT_SCALE_CHANGE_EPSILON) return
  // If DOM's binary search settled fractionally above a Pretext wrap cliff
  // (e.g. +0.08% font size), adopting it would push Canvas textPainter onto an
  // extra overflowing line. Keep Pretext's fitting scale when visually identical.
  if (prev !== undefined && scale > prev && blocks.length) {
    const maxFont = blocks.reduce((max, block) => Math.max(max, block.size), defaultSize)
    if ((scale - prev) * maxFont < 0.1) {
      const targetHeight = Math.max(1, Math.round(options.innerHeight)) + 0.49
      const measureOpts = {
        innerWidth: Math.max(1, options.innerWidth),
        lineHeight: options.lineHeight,
        blockSpace: options.blockSpace ?? 0,
        letterSpacing: options.letterSpacing || undefined,
      }
      const nextHeight = measureTextBlocksHeight(blocks, { ...measureOpts, sizeScale: scale })
      const prevHeight = measureTextBlocksHeight(blocks, { ...measureOpts, sizeScale: prev })
      if (nextHeight > targetHeight && prevHeight <= targetHeight) return
    }
  }
  if (fitScaleMemo.size >= FIT_SCALE_MEMO_MAX) {
    const oldest = fitScaleMemo.keys().next().value
    if (oldest !== undefined) fitScaleMemo.delete(oldest)
  }
  fitScaleMemo.set(key, scale)
  if (elementId) {
    fitScaleElementVersions.set(elementId, ++fitScaleVersionSeq)
    for (const listener of fitScaleListeners) listener(elementId)
  }
}

/**
 * One-shot locked-box scale for a rich-text HTML string. Editor resize keeps a
 * cached session; preview/export call this so they shrink with the same math.
 */
export function textFitScaleForHtml(
  html: string,
  options: FitScaleOptions,
): number {
  if (!html || options.innerWidth <= 2 || options.innerHeight <= 2) return 1
  const fontFamily = resolvePaintFontFamily(options.defaultFontFamily)
  const defaultSize = options.defaultSize ?? DEFAULT_TEXT_FONT_SIZE
  const letterSpacing = options.letterSpacing || 0
  let extracted: BlocksMemoEntry | undefined
  const metricKey = options.metricKey ?? (
    extracted = extractBlocksCached(html, fontFamily, defaultSize, options.defaultWeight, options.defaultItalic)
  ).metricKey
  const memoKey = fitScaleMemoKey(html, options, metricKey)
  const memoized = options.blocks ? undefined : fitScaleMemo.get(memoKey)
  if (memoized !== undefined) return memoized
  const blocks = options.blocks
    ?? (extracted ?? extractBlocksCached(html, fontFamily, defaultSize, options.defaultWeight, options.defaultItalic)).blocks
  // Re-wrap search against the exact inner box (`Math.round(innerHeight) + 0.49`
  // matches browser integer `Math.round(layoutHeight) === scrollHeight <= height`,
  // and full `innerWidth`) so unvisited thumbnails agree with the live editor.
  const measureWidth = Math.max(1, options.innerWidth)
  const measureHeight = Math.max(1, Math.round(options.innerHeight)) + 0.49
  const scale = !blocks.length
    ? 1
    : (() => {
      try {
        return fitFontScaleForBlocks(blocks, {
          innerWidth: measureWidth,
          innerHeight: measureHeight,
          lineHeight: options.lineHeight,
          blockSpace: options.blockSpace ?? 0,
          letterSpacing: letterSpacing || undefined,
          minFontSize: options.minFontSize,
        })
      }
      catch {
        return 1
      }
    })()
  if (!options.blocks) {
    if (fitScaleMemo.size >= FIT_SCALE_MEMO_MAX) {
      const oldest = fitScaleMemo.keys().next().value
      if (oldest !== undefined) fitScaleMemo.delete(oldest)
    }
    fitScaleMemo.set(memoKey, scale)
  }
  return scale
}

/** Replace estimated math chip boxes with a real typeset measure. */
export function applyMeasuredMathBoxes(
  blocks: TextFitBlock[],
  measure: (latex: string, fontSize: number, display: boolean) => { width: number; height: number } | null,
) {
  for (const block of blocks) {
    for (const run of block.runs ?? []) {
      if (!run.mathLatex) continue
      const box = measure(run.mathLatex, run.size, !!run.mathDisplay)
      if (!box) continue
      const estimate = estimateInlineMathBox(run.mathLatex, run.size, !!run.mathDisplay)
      if (!isPlausibleInlineMathBox(box, run.size, estimate)) continue
      run.extraWidth = box.width
      run.mathHeight = box.height
    }
  }
}
function parseFontSizePx(value: string | null | undefined): number {
  return cssLengthToPx(value, DEFAULT_TEXT_FONT_SIZE) ?? 0;
}

/** Largest inline px font size declared on `block` or any descendant (skipping nested lists). */
function blockFontSize(block: Element, defaultSize: number): number {
  let max = parseFontSizePx((block as HTMLElement).style?.fontSize);
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      if (block.tagName === 'LI' && (child.tagName === 'UL' || child.tagName === 'OL')) continue;
      const size = parseFontSizePx((child as HTMLElement).style?.fontSize);
      if (size > max) max = size;
      walk(child);
    }
  };
  walk(block);
  return max || defaultSize;
}

function alignFrom(el: Element | null | undefined): TextFitBlock['align'] {
  if (!el) return undefined
  const fromProp = (el as HTMLElement).style?.textAlign?.trim()
  const raw = fromProp || /text-align\s*:\s*([^;]+)/i.exec(el.getAttribute('style') || '')?.[1]?.trim()
  if (raw === 'center' || raw === 'right' || raw === 'left' || raw === 'justify') return raw
  return undefined
}

function paragraphAlignOf(el: Element): TextFitBlock['align'] {
  const own = alignFrom(el)
  if (own) return own
  // List blocks are the <li>; Left/Right live on the inner <p>. Reading only
  // the li made title-slot lists fall back to the host's center in thumbnails.
  if (el.tagName !== 'LI') return undefined
  for (const child of Array.from(el.children)) {
    if (child.tagName !== 'P' && child.tagName !== 'BLOCKQUOTE') continue
    const inner = alignFrom(child)
    if (inner) return inner
  }
  return alignFrom(el.closest('ul, ol'))
}

function usableFamily(family: string | undefined | null): string | null {
  if (!family) return null;
  const trimmed = family.trim();
  if (!trimmed || trimmed === 'inherit' || trimmed === 'initial' || trimmed === 'unset') return null;
  return trimmed;
}

/** First usable inline font-family declared on `block` or a descendant, else default. */
function blockFontFamily(block: Element, defaultFamily: string): string {
  const own = usableFamily((block as HTMLElement).style?.fontFamily);
  if (own) return own;
  const withFamily = block.querySelector<HTMLElement>('[style*="font-family"]');
  return usableFamily(withFamily?.style.fontFamily) || defaultFamily;
}
function cssLength(value: string | undefined | null): {
  px?: number;
  em?: number;
} {
  return cssLengthParts(value, DEFAULT_TEXT_FONT_SIZE);
}
/** Walk ancestor `<ul>`/`<ol>`/`<li>` elements to compute the inherited CSS font-size, color, and font-family of a list item. */
function listInheritedStyle(el: Element, defaultSize: number, defaultFamily: string): {
  listFontSize: number
  listColor?: string
  listFontFamily: string
} {
  let listFontSize = 0
  let listColor: string | undefined
  let listFontFamily: string | null = null
  let cur: HTMLElement | null = el as HTMLElement
  while (cur && (cur.tagName === 'LI' || cur.tagName === 'UL' || cur.tagName === 'OL')) {
    if (!listFontSize) listFontSize = parseFontSizePx(cur.style?.fontSize)
    if (!listColor && cur.style?.color) listColor = cur.style.color
    if (!listFontFamily) listFontFamily = usableFamily(cur.style?.fontFamily)
    cur = cur.parentElement
  }
  return {
    listFontSize: listFontSize || defaultSize,
    listColor,
    listFontFamily: listFontFamily || defaultFamily,
  }
}

function listIndentFrom(el: Element, listFontSize: number, defaultSize: number): Pick<TextFitBlock, 'listIndentPx' | 'listIndentEm'> {
  if (el.tagName !== 'LI') return {};
  const chain: Array<{ list: HTMLElement; li: HTMLElement }> = []
  let li: HTMLElement | null = el as HTMLElement
  while (li && li.tagName === 'LI') {
    const list = li.closest('ul, ol') as HTMLElement | null
    if (!list) break
    chain.push({ list, li })
    li = list.parentElement?.closest('li') as HTMLElement | null
  }
  if (!chain.length) return {};
  if (chain.length === 1) {
    const pad = cssLength(chain[0].list.style.paddingInlineStart || chain[0].list.style.paddingLeft);
    if (pad.px != null && pad.px > 0) return { listIndentPx: pad.px };
    if (pad.em != null && pad.em > 0) return { listIndentEm: pad.em };
    return {};
  }
  // Nested list: sum outer ul/ol + outer li paddings into the item's em units.
  let totalEm = 0
  for (let i = 0; i < chain.length; i++) {
    const { list, li: item } = chain[i]
    const ancestorEm = parseFontSizePx(list.style.fontSize) || defaultSize
    const pad = cssLength(list.style.paddingInlineStart || list.style.paddingLeft)
    const listPad = pad.px != null && pad.px > 0
      ? pad.px / listFontSize
      : (pad.em != null && pad.em > 0 ? pad.em : DEFAULT_LIST_PADDING_EM) * (ancestorEm / listFontSize)
    totalEm += listPad
    if (i > 0) {
      const itemEm = parseFontSizePx(item.style.fontSize) || ancestorEm
      totalEm += LIST_MARKER_GAP_EM * (itemEm / listFontSize)
    }
  }
  return { listIndentEm: totalEm }
}
export interface ExtractedContent {
  blocks: TextFitBlock[];
}
export interface ExtractOptions {
  defaultFontFamily: string;
  defaultSize?: number;
  defaultWeight?: number;
  defaultItalic?: boolean;
}
const BLOCK_SELECTOR = 'li, p, blockquote';

let sharedDomParser: DOMParser | null = null
const parseHtmlDocument = (html: string): Document => {
  if (!sharedDomParser) sharedDomParser = new DOMParser()
  return sharedDomParser.parseFromString(html, 'text/html')
}

type RunProfileResult = {
  runs: NonNullable<TextFitBlock['runs']>
  maxSize: number
  hasBoldTag: boolean
  hasItalicTag: boolean
  firstFamily: string | null
}

/**
 * Inline run profile of a block: one entry per styled run with its text,
 * size, and bold/italic ancestry (closest styled ancestor wins; unmarked
 * text uses the default size). Also collects block-level maxSize, bold/italic
 * tag presence, and first declared font-family in the same single DOM walk.
 */
const runSizeProfile = (
  block: Element,
  defaultSize: number,
  defaultFamily: string,
  preserveWhitespace: boolean,
  inheritedBase?: {
    color?: string
    fontFamily?: string
    fontWeight?: number
    italic?: boolean
  },
): RunProfileResult => {
  const runs: NonNullable<TextFitBlock['runs']> = []
  let maxSize = parseFontSizePx((block as HTMLElement).style?.fontSize)
  let hasBoldTag = false
  let hasItalicTag = false
  let firstFamily = usableFamily((block as HTMLElement).style?.fontFamily)
  const initialFamily = firstFamily || inheritedBase?.fontFamily || defaultFamily
  const walk = (
    el: Element,
    inherited: {
      size: number
      bold: boolean
      fontWeight?: number
      italic: boolean
      underline: boolean
      strikethrough: boolean
      color?: string
      fontFamily: string
    },
  ) => {
    const htmlEl = el as HTMLElement
    const ownSize = parseFontSizePx(htmlEl.style?.fontSize)
    if (ownSize > maxSize) maxSize = ownSize
    const size = ownSize > 0 ? ownSize : inherited.size
    const tag = el.tagName
    if (el !== block) {
      if (tag === 'STRONG' || tag === 'B') hasBoldTag = true
      if (tag === 'EM' || tag === 'I') hasItalicTag = true
    }
    const ownFamily = usableFamily(htmlEl.style?.fontFamily)
    if (!firstFamily && ownFamily) firstFamily = ownFamily
    const decoration = htmlEl.style?.textDecoration || ''
    const rawWeight = htmlEl.style?.fontWeight
    const numericWeight = rawWeight ? Number(rawWeight) : NaN
    const explicitNormal = rawWeight === 'normal' || numericWeight === 400
    const nextWeight = Number.isFinite(numericWeight) && numericWeight > 0
      ? numericWeight
      : rawWeight === 'normal'
        ? 400
        : inherited.fontWeight
    const next = {
      size,
      bold: explicitNormal ? false : (inherited.bold || tag === 'STRONG' || tag === 'B' || rawWeight === 'bold' || numericWeight >= 600),
      ...(nextWeight && nextWeight !== 400 ? { fontWeight: nextWeight } : {}),
      italic: htmlEl.style?.fontStyle === 'normal' ? false : (inherited.italic || tag === 'EM' || tag === 'I' || htmlEl.style?.fontStyle === 'italic'),
      // A link is underlined like in the editor (prosemirror.scss), unless its own style removes it.
      underline: inherited.underline || tag === 'U' || (tag === 'A' && !decoration.includes('none')) || decoration.includes('underline'),
      strikethrough: inherited.strikethrough || tag === 'S' || tag === 'STRIKE' || decoration.includes('line-through'),
      color: htmlEl.style?.color || inherited.color,
      fontFamily: ownFamily || inherited.fontFamily,
    }
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        const source = node.textContent || ''
        const text = preserveWhitespace ? source : source.replace(/\s+/g, ' ')
        if (text) runs.push({ text, ...next })
      }
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const child = node as HTMLElement
        if (block.tagName === 'LI' && (child.tagName === 'UL' || child.tagName === 'OL')) {
          continue
        }
        if (child.tagName === 'BR') {
          if (!child.classList.contains('ProseMirror-trailingBreak')) runs.push({ text: '\n', ...next })
          continue
        }
        if (child.classList?.contains(MATH_CLASS)) {
          const latex = (child.getAttribute('data-latex') || '').trim()
          if (latex) {
            const display = child.getAttribute('data-display') === 'true'
            const box = estimateInlineMathBox(latex, next.size, display)
            runs.push({
              text: '',
              ...next,
              mathLatex: latex,
              mathDisplay: display,
              extraWidth: box.width,
              mathHeight: box.height,
            })
          }
          continue
        }
        walk(child, next)
      }
    }
  }
  const baseWeight = inheritedBase?.fontWeight
  walk(block, {
    size: defaultSize,
    bold: baseWeight != null && baseWeight >= 600,
    ...(baseWeight && baseWeight !== 400 ? { fontWeight: baseWeight } : {}),
    italic: !!inheritedBase?.italic,
    underline: false,
    strikethrough: false,
    color: (block as HTMLElement).style?.color || inheritedBase?.color || undefined,
    fontFamily: initialFamily,
  })
  return { runs, maxSize: maxSize || defaultSize, hasBoldTag, hasItalicTag, firstFamily }
}

/**
 * Parse a Fika rich-text HTML string into measurable blocks. Each list item
 * and top-level paragraph/quote becomes one block; a block's representative font
 * size is the largest inline size in it (so the clip pad never under-
 * estimates), while wrapping measures the mixed-size run profile.
 * Empty paragraphs occupy one native line. List items are tagged
 * so the marker indent is accounted for.
 */
export function extractFitBlocksFromHtml(html: string, options: ExtractOptions): ExtractedContent {
  const empty: ExtractedContent = {
    blocks: []
  };
  if (!html || typeof DOMParser === 'undefined') return empty;
  const doc = parseHtmlDocument(html);
  const root = doc.body;
  if (!root) return empty;
  const defaultSize = options.defaultSize ?? DEFAULT_TEXT_FONT_SIZE;
  const defaultFamily = resolvePaintFontFamily(options.defaultFontFamily);
  const blockEls = Array.from(root.querySelectorAll(BLOCK_SELECTOR))
    .filter(el => {
      if (el.tagName === 'BLOCKQUOTE' && el.querySelector('p, li')) return false;
      return el.tagName === 'LI' || !el.closest('li');
    });
  const candidates = blockEls.length ? blockEls : Array.from(root.children);
  const blocks: TextFitBlock[] = [];
  for (const el of candidates) {
    const isList = el.tagName === 'LI';
    const inBlockquote = el.tagName === 'BLOCKQUOTE' || !!el.closest('blockquote');
    const listInfo = isList ? listInheritedStyle(el, defaultSize, defaultFamily) : null;
    const blockBaseSize = listInfo ? listInfo.listFontSize : defaultSize;
    const blockBaseFamily = listInfo ? listInfo.listFontFamily : defaultFamily;
    const preserveWhitespace = /^(pre|pre-wrap|break-spaces)$/.test((el as HTMLElement).style?.whiteSpace || '')
    const { runs, maxSize, hasBoldTag, hasItalicTag, firstFamily } = runSizeProfile(el, blockBaseSize, blockBaseFamily, preserveWhitespace, {
      color: listInfo?.listColor,
      fontFamily: blockBaseFamily,
      fontWeight: options.defaultWeight,
      italic: options.defaultItalic || inBlockquote,
    })
    const sourceText = runs.map(run => run.text).join('')
    const text = preserveWhitespace ? sourceText : sourceText.replace(/^ +| +$/g, '')
    const whiteSpace = preserveWhitespace || sourceText.includes('\n') ? 'pre-wrap' as const : undefined
    const list = isList ? el.closest('ol, ul') as HTMLElement | null : null
    const listOrdered = list?.tagName === 'OL'
    let listMarker: string | undefined
    if (isList) {
      if (listOrdered && list) {
        const startAttr = Number(list.getAttribute('start'))
        const start = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1
        const items = Array.from(list.children).filter(child => child.tagName === 'LI')
        listMarker = `${start + Math.max(0, items.indexOf(el))}.`
      }
      else {
        const styleType = list?.style?.listStyleType || ''
        listMarker = styleType === 'circle' ? '◦' : styleType === 'square' ? '▪' : '•'
      }
    }
    const firstInList = isList && !el.previousElementSibling
    const align = paragraphAlignOf(el)
    const paragraph = (isList ? el.querySelector(':scope > p') ?? el : el) as HTMLElement
    const paragraphSize = parseFontSizePx(paragraph.style.fontSize) || blockBaseSize
    const leading = paragraph.style.lineHeight
    const leadingValue = Number(leading)
    const toPx = (value: string) => {
      if (/^0(?:px|pt|em)?$/.test(value)) return 0
      const length = cssLengthParts(value, paragraphSize)
      return length.px ?? (length.em != null ? length.em * paragraphSize : undefined)
    }
    blocks.push({
      text,
      ...(whiteSpace ? { whiteSpace } : {}),
      size: maxSize,
      paragraphSize,
      paragraphIndent: Math.max(0, Math.min(8, Number(paragraph.dataset.indent) || 0)) * paragraphSize,
      ...(leading && Number.isFinite(leadingValue) && leadingValue > 0 ? { lineHeight: leadingValue } : leading ? { lineHeightPx: toPx(leading) } : {}),
      ...(paragraph.style.marginTop ? { marginTop: toPx(paragraph.style.marginTop) } : {}),
      ...(paragraph.style.marginBottom ? { marginBottom: toPx(paragraph.style.marginBottom) } : {}),
      bold: runs[0]?.bold || (options.defaultWeight != null && options.defaultWeight >= 600) || hasBoldTag,
      ...(options.defaultWeight && options.defaultWeight !== 400 ? { fontWeight: options.defaultWeight } : {}),
      italic: runs[0]?.italic || !!options.defaultItalic || inBlockquote || hasItalicTag,
      fontFamily: firstFamily || blockBaseFamily,
      listItem: isList,
      ...(firstInList ? { firstInList: true } : {}),
      ...(listInfo ? { listFontSize: listInfo.listFontSize } : {}),
      ...(listInfo?.listColor ? { listColor: listInfo.listColor } : {}),
      ...(listOrdered ? { listOrdered: true } : {}),
      align,
      listMarker,
      ...(isList ? listIndentFrom(el, listInfo!.listFontSize, defaultSize) : {}),
      // A single styled run still carries color, weight, and italic metadata.
      ...(runs.length ? { runs } : {})
    });
  }

  if (!blocks.length) {
    const text = (root.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) {
      blocks.push({
        text,
        size: blockFontSize(root, defaultSize),
        ...(options.defaultWeight && options.defaultWeight !== 400 ? { fontWeight: options.defaultWeight } : {}),
        ...(options.defaultItalic ? { italic: true } : {}),
        fontFamily: blockFontFamily(root, defaultFamily)
      });
    }
  }
  return {
    blocks
  };
}

/**
 * Return a copy of `html` with every inline `font-size:Npx` multiplied by
 * `scale` (rounded to 0.1px). Text without an explicit size is untouched here —
 * the renderer scales that through the `--text-fit-base-size` CSS variable. A
 * scale >= 1 (or a non-DOM context) returns the HTML unchanged.
 */
export function scaleHtmlFontSizes(html: string, scale: number): string {
  if (!html || scale >= 1 || typeof DOMParser === 'undefined') return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.body.querySelectorAll<HTMLElement>('[style]').forEach(el => {
    const size = parseFontSizePx(el.style.fontSize);
    if (size > 0) el.style.fontSize = `${roundTo(size * scale)}px`;
  });
  return doc.body.innerHTML;
}

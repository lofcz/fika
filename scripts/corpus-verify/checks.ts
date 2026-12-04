import { inflateSync } from 'node:zlib'
import { parseFragment } from 'parse5'
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  type PDFPage,
} from '@cantoo/pdf-lib'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { CODE_LINE_HEIGHT, CODE_PAD_Y } from '@/configs/code'
import { markdownMathSegments } from '@/text/index'
import { frameClipPolygon } from '@/utils/nestedFrames'
import { isUnfilledPlaceholder } from '@/utils/placeholderPaint'
import type { Slide, SlideTheme, PPTElement } from '@/types/slides'
import type { SlideSceneDocument, SlideScenePage, SlideSceneTextRun, SlideSceneTransform } from '@/export/ir/types'

export type DefectCode =
  | 'IR_THROW'
  | 'PDF_THROW'
  | 'RASTER_FALLBACK'
  | 'IR_NON_FINITE'
  | 'PDF_PARSE_ERROR'
  | 'PAGE_COUNT_MISMATCH'
  | 'STREAM_CORRUPT_NUMBERS'
  | 'TEXT_MISSING_ON_SLIDE'
  | 'TEXT_RECALL_LOW'
  | 'REPLACEMENT_CHAR'
  | 'DIACRITICS_LOST'
  | 'ZERO_OR_HUGE_SIZE'
  | 'ANNOT_INVALID'
  | 'ELEMENT_COUNT_SANITY'

export interface DefectRecord {
  deckId: string
  slideIndex: number
  code: DefectCode
  message: string
  detail?: Record<string, unknown>
}

export interface NormalizedDeck {
  deckId: string
  title: string
  slides: Slide[]
  theme: SlideTheme
  viewportSize: number
  viewportRatio: number
  viewportWidthInches?: number
  locale?: string
  embeddedDataImageBytes: number
  featureCounts: DeckFeatureCounts
}

export interface DeckFeatureCounts {
  slides: number
  text: number
  shape: number
  line: number
  table: number
  code: number
  image: number
  imageDataUrl: number
  imageRemote: number
  imageSvg: number
  chart: number
  mermaid: number
  latex: number
  inlineMath: number
  video: number
  audio: number
  links: number
  gradients: number
  rotated: number
}

export const DEFAULT_THEME: SlideTheme = {
  backgroundColor: '#ffffff',
  themeColors: ['#2563eb', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6'],
  fontColor: '#1e293b',
  fontName: 'Inter',
  outline: { width: 1, color: '#cbd5e1', style: 'solid' },
  shadow: { h: 0, v: 0, blur: 0, color: '#000000' },
}

const DIACRITICS_CHARS = Array.from('ěščřžýáíéůúťďňľĺŕôäąęćłńśźż')
const DIACRITICS_SET = new Set(DIACRITICS_CHARS)

/**
 * Normalize an arbitrary error message into a compact root-cause signature for
 * grouping across 14k decks.
 */
export function normalizeSignature(code: DefectCode, message: string): string {
  const norm = message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
    .replace(/https?:\/\/\S+/gi, '<URL>')
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}/gi, '<DATA_IMG>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<HEX>')
    .replace(/layers\[\d+\]/g, 'layers[<N>]')
    .replace(/runs\[\d+\]/g, 'runs[<N>]')
    .replace(/cells\[\d+\]/g, 'cells[<N>]')
    .replace(/borders\[\d+\]/g, 'borders[<N>]')
    .replace(/stops\[\d+\]/g, 'stops[<N>]')
    .replace(/points\[\d+\]/g, 'points[<N>]')
    .replace(/mathItems\[\d+\]/g, 'mathItems[<N>]')
    .replace(/\b\d+(\.\d+)?%?/g, '<NUM>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180)
  return `${code}::${norm}`
}

/**
 * Parse a raw NDJSON record or standalone presentation JSON into a NormalizedDeck.
 * Returns `null` if the record has no valid slides array.
 */
export function parseRawDeckRecord(raw: unknown, fallbackId: string): NormalizedDeck | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>

  const deckId = String(rec.deckId ?? rec.id ?? rec.material_id ?? rec.artifact_id ?? fallbackId)

  let doc: Record<string, unknown> | null = null
  if (Array.isArray(rec.slides)) {
    doc = rec
  }
  else if (typeof rec.data === 'string') {
    doc = JSON.parse(rec.data) as Record<string, unknown>
  }
  else if (rec.data && typeof rec.data === 'object') {
    doc = rec.data as Record<string, unknown>
  }
  else if (typeof rec.content === 'string') {
    doc = JSON.parse(rec.content) as Record<string, unknown>
  }
  else if (rec.content && typeof rec.content === 'object') {
    doc = rec.content as Record<string, unknown>
  }
  else if (rec.deck && typeof rec.deck === 'object') {
    doc = rec.deck as Record<string, unknown>
  }

  if (!doc || !Array.isArray(doc.slides)) return null
  const slides = doc.slides as Slide[]

  const rawTheme = (doc.theme && typeof doc.theme === 'object' ? doc.theme : {}) as Partial<SlideTheme>
  const theme: SlideTheme = {
    ...DEFAULT_THEME,
    ...rawTheme,
    backgroundColor: rawTheme.backgroundColor || DEFAULT_THEME.backgroundColor,
    fontColor: rawTheme.fontColor || DEFAULT_THEME.fontColor,
    fontName: rawTheme.fontName || DEFAULT_THEME.fontName,
    themeColors: Array.isArray(rawTheme.themeColors) && rawTheme.themeColors.length
      ? rawTheme.themeColors
      : DEFAULT_THEME.themeColors,
  }

  const vp = (doc.viewport && typeof doc.viewport === 'object' ? doc.viewport : {}) as {
    size?: number
    ratio?: number
    widthInches?: number
  }
  const viewportSize = Number.isFinite(vp.size) && (vp.size as number) > 0
    ? (vp.size as number)
    : Number.isFinite(doc.viewportSize) && (doc.viewportSize as number) > 0
      ? (doc.viewportSize as number)
      : 1000
  const viewportRatio = Number.isFinite(vp.ratio) && (vp.ratio as number) > 0
    ? (vp.ratio as number)
    : Number.isFinite(doc.viewportRatio) && (doc.viewportRatio as number) > 0
      ? (doc.viewportRatio as number)
      : 0.5625

  const title = String(doc.title ?? rec.title ?? deckId)
  const locale = typeof rec.locale === 'string'
    ? rec.locale
    : typeof doc.locale === 'string'
      ? doc.locale
      : 'cs'

  let embeddedDataImageBytes = 0
  const featureCounts: DeckFeatureCounts = {
    slides: slides.length,
    text: 0,
    shape: 0,
    line: 0,
    table: 0,
    code: 0,
    image: 0,
    imageDataUrl: 0,
    imageRemote: 0,
    imageSvg: 0,
    chart: 0,
    mermaid: 0,
    latex: 0,
    inlineMath: 0,
    video: 0,
    audio: 0,
    links: 0,
    gradients: 0,
    rotated: 0,
  }

  const accountMedia = (src?: string) => {
    if (!src) return
    if (src.startsWith('data:')) {
      featureCounts.imageDataUrl++
      if (src.startsWith('data:image/svg+xml')) featureCounts.imageSvg++
      embeddedDataImageBytes += Math.floor(src.length * 0.75)
    }
    else if (/^https?:\/\//i.test(src)) {
      featureCounts.imageRemote++
      if (src.toLowerCase().includes('.svg')) featureCounts.imageSvg++
    }
  }

  for (const slide of slides) {
    if (slide?.background?.type === 'gradient') featureCounts.gradients++
    if (slide?.background?.type === 'image' && slide.background.image?.src) {
      accountMedia(slide.background.image.src)
    }
    const elements = Array.isArray(slide?.elements) ? slide.elements : []
    for (const el of elements) {
      if (!el || typeof el !== 'object') continue
      if (el.rotate && Math.abs(el.rotate) > 0.01) featureCounts.rotated++
      if (el.link?.target) featureCounts.links++
      switch (el.type) {
        case 'text':
          featureCounts.text++
          if (typeof el.content === 'string') {
            if (el.content.includes('fika-math') || el.content.includes('data-latex')) featureCounts.inlineMath++
            if (el.content.includes('<a ')) featureCounts.links++
          }
          break
        case 'shape':
          featureCounts.shape++
          if (el.gradient) featureCounts.gradients++
          if (el.pattern) accountMedia(el.pattern)
          if (typeof el.text?.content === 'string') {
            if (el.text.content.includes('fika-math') || el.text.content.includes('data-latex')) featureCounts.inlineMath++
            if (el.text.content.includes('<a ')) featureCounts.links++
          }
          break
        case 'line':
          featureCounts.line++
          break
        case 'table':
          featureCounts.table++
          break
        case 'code':
          featureCounts.code++
          break
        case 'image':
          featureCounts.image++
          accountMedia(el.src)
          break
        case 'chart':
          featureCounts.chart++
          break
        case 'mermaid':
          featureCounts.mermaid++
          break
        case 'latex':
          featureCounts.latex++
          break
        case 'video':
          featureCounts.video++
          if (el.poster) accountMedia(el.poster)
          break
        case 'audio':
          featureCounts.audio++
          break
      }
    }
  }

  return {
    deckId,
    title,
    slides,
    theme,
    viewportSize,
    viewportRatio,
    viewportWidthInches: vp.widthInches,
    locale,
    embeddedDataImageBytes,
    featureCounts,
  }
}

/**
 * Check 4: Walk the entire SlideScenePage IR tree and verify every numeric field
 * is finite, required numeric fields are present, and gradient stops are in 0..100.
 */
export function checkIrNonFinite(
  deckId: string,
  page: SlideScenePage,
): DefectRecord[] {
  const defects: DefectRecord[] = []
  const MAX_PER_PAGE = 10

  const add = (path: string, value: unknown, extra?: string) => {
    if (defects.length >= MAX_PER_PAGE) return
    defects.push({
      deckId,
      slideIndex: page.slideIndex,
      code: 'IR_NON_FINITE',
      message: `Non-finite or invalid IR value at ${path}: ${String(value)}${extra ? ` (${extra})` : ''}`,
      detail: { path, value: String(value) },
    })
  }

  const checkRequiredPositive = (path: string, val: unknown) => {
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
      add(path, val, 'expected finite > 0')
    }
  }

  const checkRequiredFinite = (path: string, val: unknown) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      add(path, val, 'expected finite number')
    }
  }

  checkRequiredPositive('widthPx', page.widthPx)
  checkRequiredPositive('heightPx', page.heightPx)
  checkRequiredPositive('widthPt', page.widthPt)
  checkRequiredPositive('heightPt', page.heightPt)

  const checkGradient = (grad: Record<string, unknown>, path: string) => {
    checkRequiredFinite(`${path}.rotate`, grad.rotate)
    checkRequiredFinite(`${path}.width`, grad.width)
    checkRequiredFinite(`${path}.height`, grad.height)
    const stops = grad.stops
    if (Array.isArray(stops)) {
      for (let i = 0; i < stops.length; i++) {
        const s = stops[i] as Record<string, unknown> | undefined
        if (!s || typeof s.pos !== 'number' || !Number.isFinite(s.pos)) {
          add(`${path}.stops[${i}].pos`, s?.pos, 'non-finite gradient stop')
        }
        else if (s.pos < 0 || s.pos > 100) {
          add(`${path}.stops[${i}].pos`, s.pos, 'gradient stop out of 0..100')
        }
      }
    }
  }

  const checkTransform = (t: Record<string, unknown>, path: string) => {
    checkRequiredFinite(`${path}.x`, t.x)
    checkRequiredFinite(`${path}.y`, t.y)
    checkRequiredFinite(`${path}.width`, t.width)
    checkRequiredFinite(`${path}.height`, t.height)
    if (t.rotate !== undefined) checkRequiredFinite(`${path}.rotate`, t.rotate)
  }

  const walk = (node: unknown, path: string) => {
    if (defects.length >= MAX_PER_PAGE) return
    if (node === null || node === undefined) return
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) add(path, node)
      return
    }
    if (typeof node !== 'object') return
    if (ArrayBuffer.isView(node)) return // Skip Uint8Array image byte buffers

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`)
        if (defects.length >= MAX_PER_PAGE) return
      }
      return
    }

    const obj = node as Record<string, unknown>

    // Semantic checks on known IR shapes
    if (obj.transform && typeof obj.transform === 'object') {
      checkTransform(obj.transform as Record<string, unknown>, `${path}.transform`)
    }
    if (obj.gradient && typeof obj.gradient === 'object') {
      checkGradient(obj.gradient as Record<string, unknown>, `${path}.gradient`)
    }
    if (obj.kind === 'text' && Array.isArray(obj.runs)) {
      for (let i = 0; i < obj.runs.length; i++) {
        const r = obj.runs[i] as Record<string, unknown>
        checkRequiredFinite(`${path}.runs[${i}].x`, r.x)
        checkRequiredFinite(`${path}.runs[${i}].baseline`, r.baseline)
        checkRequiredFinite(`${path}.runs[${i}].width`, r.width)
        checkRequiredPositive(`${path}.runs[${i}].fontSize`, r.fontSize)
      }
    }
    if (obj.opacity !== undefined) {
      if (typeof obj.opacity !== 'number' || !Number.isFinite(obj.opacity)) {
        add(`${path}.opacity`, obj.opacity, 'non-finite opacity')
      }
    }
    if (obj.stroke && typeof obj.stroke === 'object') {
      const st = obj.stroke as Record<string, unknown>
      checkRequiredFinite(`${path}.stroke.width`, st.width)
    }

    for (const [k, v] of Object.entries(obj)) {
      if (k === 'bytes') continue
      walk(v, path ? `${path}.${k}` : k)
      if (defects.length >= MAX_PER_PAGE) return
    }
  }

  walk(page.layers, 'layers')
  walk(page.links, 'links')

  return defects
}

/**
 * Check 3 helper: Inspect IR scene for any SVG layer that requires raster fallback
 * (e.g. contains `<foreignObject` or carries a `fallbackRaster`).
 */
export function checkIrRasterFallback(deckId: string, scene: SlideSceneDocument): DefectRecord[] {
  const defects: DefectRecord[] = []
  for (const page of scene.pages) {
    for (let i = 0; i < page.layers.length; i++) {
      const layer = page.layers[i]
      if (layer.kind === 'svg') {
        if (layer.fallbackRaster || layer.svg.includes('<foreignObject')) {
          defects.push({
            deckId,
            slideIndex: page.slideIndex,
            code: 'RASTER_FALLBACK',
            message: `SVG layer[${i}] requires raster fallback (${layer.svg.includes('<foreignObject') ? 'foreignObject' : 'fallbackRaster'})`,
            detail: { layerIndex: i, hasFallbackRaster: !!layer.fallbackRaster },
          })
        }
      }
    }
  }
  return defects
}

const BLOCK_TAGS = new Set(['p', 'div', 'li', 'br', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre'])
const SKIP_TAGS = new Set(['style', 'script', 'eq', 'math-field', 'math'])
const HAS_MATH_DELIM_RE = /(?:\$|\\\(|\\\[|\\begin\{)/

/**
 * Strip TeX math spans (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`, `\begin{...}`)
 * using the exact same `markdownMathSegments` tokenizer as `slidePainter.ts` (`tokenizeMath`).
 */
function stripDelimitedMath(text: string): string {
  if (!text || !HAS_MATH_DELIM_RE.test(text)) return text
  return markdownMathSegments(text)
    .map(seg => (seg.type === 'math' ? ' ' : seg.value))
    .join('')
}

interface Parse5Node {
  nodeName: string
  value?: string
  attrs?: Array<{ name: string; value: string }>
  childNodes?: Parse5Node[]
}

function isMathElementNode(node: Parse5Node): boolean {
  const tag = node.nodeName.toLowerCase()
  if (SKIP_TAGS.has(tag)) return true
  if (node.attrs) {
    for (const attr of node.attrs) {
      const name = attr.name.toLowerCase()
      if (name === 'data-latex' || name === 'data-math' || name === 'data-math-inline') return true
      if (name === 'class' && /\b(?:fika-math|ml__latex|katex|mathlive)\b/i.test(attr.value)) return true
    }
  }
  return false
}

/**
 * Parse HTML via `parse5` (exact DOM nesting), exclude inline math subtrees
 * (`<eq>`, `<span class="fika-math" data-latex="...">`, `<span class="ML__latex">`, etc.),
 * and return visible non-math plain text.
 */
export function extractNonMathTextFromHtml(html: string): string {
  if (!html) return ''
  const frag = parseFragment(html) as unknown as Parse5Node
  const chunks: string[] = []

  const walk = (node: Parse5Node) => {
    if (node.nodeName === '#text') {
      if (node.value) chunks.push(node.value)
      return
    }
    if (node.nodeName.startsWith('#')) {
      for (const child of node.childNodes || []) walk(child)
      return
    }
    if (isMathElementNode(node)) {
      chunks.push(' ')
      return
    }
    const isBlock = BLOCK_TAGS.has(node.nodeName.toLowerCase())
    if (isBlock) chunks.push(' ')
    for (const child of node.childNodes || []) walk(child)
    if (isBlock) chunks.push(' ')
  }

  walk(frag)
  return stripDelimitedMath(chunks.join(''))
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface OffPageAuthorWarning {
  elementId?: string
  elementType: string
  reason: string
  detail?: Record<string, unknown>
}

export interface ExpectedSlideText {
  /** Combined visible non-math plain text across text, shape text, table cells, and code blocks. */
  nonMathText: string
  /** Whether the slide has any non-empty visual elements at all. */
  hasVisualElements: boolean
  /** Count of renderable non-empty elements on the slide. */
  elementCount: number
  /** Informational warnings for author-placed off-page / degenerate collapsed elements skipped from recall. */
  offPageAuthorWarnings: OffPageAuthorWarning[]
}

function inferAuthoredFontSize(html: string, fallback = 16): number {
  if (!html) return fallback
  const re = /font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*(px|pt|em|rem)?/gi
  let minSize = Infinity
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const raw = parseFloat(match[1])
    if (!Number.isFinite(raw) || raw <= 0) continue
    const unit = (match[2] || 'px').toLowerCase()
    const px = unit === 'pt' ? raw * (4 / 3) : (unit === 'em' || unit === 'rem') ? raw * 16 : raw
    if (px < minSize) minSize = px
  }
  return Number.isFinite(minSize) ? minSize : fallback
}

/** Rare Latin Extended-D epigraphic / flipped codepoints (e.g. `ꟼ` U+A7FC) absent from standard fonts. */
// eslint-disable-next-line no-control-regex
const UNSUPPORTED_EPIGRAPHIC_RE = /[\uA7F2-\uA7FF\u0000-\u001F\u007F-\u009F]/g

function mapLocalPointToSlideCoords(
  lx: number,
  ly: number,
  transform?: SlideSceneTransform,
  vertical?: boolean,
  verticalOrigin?: { x: number; y: number },
): { x: number; y: number } {
  let px = lx
  let py = ly
  if (vertical && verticalOrigin) {
    const vx = verticalOrigin.x - py
    const vy = verticalOrigin.y + px
    px = vx
    py = vy
  }
  if (!transform) return { x: px, y: py }
  if (!transform.rotate && !transform.flipH && !transform.flipV) {
    return { x: transform.x + px, y: transform.y + py }
  }
  let dx = px - transform.width / 2
  let dy = py - transform.height / 2
  if (transform.flipH) dx = -dx
  if (transform.flipV) dy = -dy
  if (transform.rotate) {
    const rad = (transform.rotate * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const rx = dx * cos - dy * sin
    const ry = dx * sin + dy * cos
    dx = rx
    dy = ry
  }
  return {
    x: transform.x + transform.width / 2 + dx,
    y: transform.y + transform.height / 2 + dy,
  }
}

function mapIrRunSpanToSlideCoords(
  run: SlideSceneTextRun,
  transform?: SlideSceneTransform,
  vertical?: boolean,
  verticalOrigin?: { x: number; y: number },
): { minX: number; maxX: number; minY: number; maxY: number } {
  const w = Math.max(0, run.width)
  const lx0 = run.align === 'right' ? run.x - w : run.x
  const lx1 = run.align === 'right' ? run.x : run.x + w
  const ly = run.baseline
  const p0 = mapLocalPointToSlideCoords(lx0, ly, transform, vertical, verticalOrigin)
  const p1 = mapLocalPointToSlideCoords(lx1, ly, transform, vertical, verticalOrigin)
  return {
    minX: Math.min(p0.x, p1.x),
    maxX: Math.max(p0.x, p1.x),
    minY: Math.min(p0.y, p1.y),
    maxY: Math.max(p0.y, p1.y),
  }
}

/**
 * Extract every non-invisible IR text run whose horizontal span lies inside
 * `[0..widthPx]` (tolerance `2px`) and baseline lies inside `[0..heightPx]`.
 * Used for strict 100% IR-to-PDF text and diacritics fidelity verification.
 */
export function extractInViewportIrText(page: SlideScenePage): string {
  const parts: string[] = []
  const { widthPx, heightPx } = page
  const spanInViewport = (span: { minX: number; maxX: number; minY: number; maxY: number }) => (
    Number.isFinite(span.minX) && Number.isFinite(span.maxX)
    && Number.isFinite(span.minY) && Number.isFinite(span.maxY)
    && span.minX >= -2 && span.maxX <= widthPx + 2
    && span.minY >= 0 && span.maxY <= heightPx
  )
  const pushClean = (raw: string) => {
    const cleaned = raw.replace(UNSUPPORTED_EPIGRAPHIC_RE, '').trim()
    if (cleaned) parts.push(cleaned)
  }

  for (const layer of page.layers) {
    if ('opacity' in layer && typeof layer.opacity === 'number' && layer.opacity <= 0.001) continue
    if (layer.kind === 'text') {
      for (const run of layer.runs) {
        if (run.invisible || !run.text) continue
        const span = mapIrRunSpanToSlideCoords(run, layer.transform, layer.vertical, layer.verticalOrigin)
        if (spanInViewport(span)) pushClean(run.text)
      }
    }
    else if (layer.kind === 'table') {
      for (const cell of layer.cells) {
        for (const run of cell.runs) {
          if (run.invisible || !run.text) continue
          if (run.baseline < cell.y || run.baseline > cell.y + cell.height + run.fontSize * 0.25) continue
          const span = mapIrRunSpanToSlideCoords(run, layer.transform)
          if (spanInViewport(span)) pushClean(run.text)
        }
      }
    }
    else if (layer.kind === 'code') {
      for (const run of layer.runs) {
        if (run.invisible || !run.text) continue
        if (layer.height > 0 && run.baseline > layer.height + run.fontSize * 0.25) continue
        const span = mapIrRunSpanToSlideCoords(run, layer.transform)
        if (spanInViewport(span)) pushClean(run.text)
      }
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/**
 * Extract expected visible non-math text from a slide's raw JSON elements,
 * mirroring buildSlideScene visibility rules (skips unfilled placeholders,
 * opacity <= 0.001, completely frame-clipped elements, completely off-canvas
 * unrotated elements/rows starting outside `[0..widthPx, 0..heightPx]`,
 * covered table cells, and code lines clipped past element.height / heightPx).
 */
export function extractExpectedSlideText(
  slide: Slide,
  viewport?: { widthPx?: number; heightPx?: number },
): ExpectedSlideText {
  const parts: string[] = []
  const offPageAuthorWarnings: OffPageAuthorWarning[] = []
  const elements = Array.isArray(slide?.elements) ? slide.elements : []
  const widthPx = viewport?.widthPx && Number.isFinite(viewport.widthPx) && viewport.widthPx > 0
    ? viewport.widthPx
    : undefined
  const heightPx = viewport?.heightPx && Number.isFinite(viewport.heightPx) && viewport.heightPx > 0
    ? viewport.heightPx
    : undefined
  let elementCount = 0

  for (const el of elements) {
    if (!el || typeof el !== 'object') continue
    const clipPoly = safeFrameClip(el, elements)
    if (clipPoly && !clipPoly.length) continue

    const opacity = 'opacity' in el && typeof el.opacity === 'number' ? el.opacity : 1
    if (opacity <= 0.001) continue

    const isRotated = 'rotate' in el && typeof el.rotate === 'number' && Math.abs(el.rotate) > 0.01
    const left = typeof el.left === 'number' && Number.isFinite(el.left) ? el.left : 0
    const top = typeof el.top === 'number' && Number.isFinite(el.top) ? el.top : 0
    const width = typeof el.width === 'number' && Number.isFinite(el.width) ? el.width : 0
    const height = 'height' in el && typeof el.height === 'number' && Number.isFinite(el.height) ? el.height : 0

    if (el.type !== 'line' && !isRotated && widthPx !== undefined && heightPx !== undefined) {
      if (
        left >= widthPx
        || (width > 0 && left + width <= 0)
        || top >= heightPx
        || (height > 0 && top + height <= 0)
      ) {
        offPageAuthorWarnings.push({
          elementId: el.id,
          elementType: el.type,
          reason: 'off-canvas',
          detail: { left, top, width, height, widthPx, heightPx },
        })
        continue
      }
    }

    if (el.type !== 'line' && (width <= 2 || (height > 0 && height <= 2))) {
      offPageAuthorWarnings.push({
        elementId: el.id,
        elementType: el.type,
        reason: 'collapsed-element',
        detail: { left, top, width, height },
      })
      continue
    }

    elementCount++

    if (el.type === 'text') {
      if (isUnfilledPlaceholder(el)) continue
      const fontSize = inferAuthoredFontSize(el.content || '', el.placeholderFontSize || 16)
      if (!isRotated && !el.vertical && heightPx !== undefined && top + fontSize > heightPx) {
        offPageAuthorWarnings.push({
          elementId: el.id,
          elementType: el.type,
          reason: 'top-plus-fontSize-exceeds-viewport',
          detail: { top, fontSize, heightPx },
        })
        continue
      }
      const txt = extractNonMathTextFromHtml(el.content || '')
      if (txt) parts.push(txt)
    }
    else if (el.type === 'shape') {
      if (el.text?.content) {
        const fontSize = inferAuthoredFontSize(el.text.content, 16)
        if (!isRotated && heightPx !== undefined && top + fontSize > heightPx) {
          offPageAuthorWarnings.push({
            elementId: el.id,
            elementType: el.type,
            reason: 'top-plus-fontSize-exceeds-viewport',
            detail: { top, fontSize, heightPx },
          })
          continue
        }
        const txt = extractNonMathTextFromHtml(el.text.content)
        if (txt) parts.push(txt)
      }
    }
    else if (el.type === 'table') {
      const data = Array.isArray(el.data) ? el.data : []
      const rowHeight = data.length > 0
        ? Math.max(
            typeof el.cellMinHeight === 'number' && Number.isFinite(el.cellMinHeight) ? el.cellMinHeight : 0,
            typeof el.height === 'number' && Number.isFinite(el.height) ? el.height / data.length : 0,
          )
        : 0
      const elTop = top
      const occupied = new Set<string>()
      for (let r = 0; r < data.length; r++) {
        const row = Array.isArray(data[r]) ? data[r] : []
        const rowTop = elTop + r * rowHeight
        const rowOffPage = !isRotated && heightPx !== undefined
          && (rowTop >= heightPx || rowTop + rowHeight / 2 >= heightPx)
        if (rowOffPage) {
          offPageAuthorWarnings.push({
            elementId: el.id,
            elementType: 'table',
            reason: 'table-row-midpoint-off-page',
            detail: { rowIndex: r, rowTop, rowHeight, heightPx },
          })
        }
        for (let c = 0; c < row.length; c++) {
          if (occupied.has(`${r}:${c}`)) continue
          const cell = row[c]
          if (!cell) continue
          const colSpan = Math.max(1, cell.colspan || 1)
          const rowSpan = Math.max(1, cell.rowspan || 1)
          for (let rr = r; rr < r + rowSpan; rr++) {
            for (let cc = c; cc < c + colSpan; cc++) {
              if (rr !== r || cc !== c) occupied.add(`${rr}:${cc}`)
            }
          }
          if (rowOffPage) continue
          const rawText = cell.text || ''
          if (!rawText) continue
          const txt = cell.textFormat === 'html'
            ? extractNonMathTextFromHtml(rawText)
            : stripDelimitedMath(rawText.replace(/&nbsp;/gi, ' ')).replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim()
          if (txt) parts.push(txt)
        }
      }
    }
    else if (el.type === 'code') {
      const code = el.code || ''
      if (code) {
        const fontSize = Math.max(6, el.fontSize || 14)
        if (!isRotated && heightPx !== undefined && top + fontSize > heightPx) {
          offPageAuthorWarnings.push({
            elementId: el.id,
            elementType: 'code',
            reason: 'top-plus-fontSize-exceeds-viewport',
            detail: { top, fontSize, heightPx },
          })
          continue
        }
        const lineH = fontSize * CODE_LINE_HEIGHT
        const elTop = top
        const lines = code.split('\n')
        const visibleLines: string[] = []
        for (let i = 0; i < lines.length; i++) {
          const lineTop = CODE_PAD_Y + i * lineH
          if (lineTop > el.height) break
          if (!isRotated && heightPx !== undefined && elTop + lineTop >= heightPx) break
          visibleLines.push(lines[i])
        }
        const joined = visibleLines.join(' ').trim()
        if (joined) parts.push(joined)
      }
    }
  }

  return {
    nonMathText: parts.join(' ').replace(/\s+/g, ' ').trim(),
    hasVisualElements: elementCount > 0 || !!slide?.background,
    elementCount,
    offPageAuthorWarnings,
  }
}

function safeFrameClip(el: PPTElement, elements: PPTElement[]) {
  try {
    return frameClipPolygon(el, elements)
  }
  catch {
    return undefined
  }
}

/**
 * Keep only letters & digits from scripts supported by Fika's bundled TrueType fonts
 * (Latin, Greek, Cyrillic, ASCII digits) so emojis/exotic scripts skipped by pdfFonts
 * don't cause false-positive text-recall alarms.
 */
function extractSupportedAlnum(text: string): string {
  const cleaned = text.replace(UNSUPPORTED_EPIGRAPHIC_RE, '').normalize('NFKC').toLowerCase()
  const matches = cleaned.match(/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}0-9]+/gu)
  return matches ? matches.join('') : ''
}

function extractSupportedWords(text: string): string[] {
  const cleaned = text.replace(UNSUPPORTED_EPIGRAPHIC_RE, '').normalize('NFKC').toLowerCase()
  return cleaned.match(/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}0-9]{2,}/gu) ?? []
}

function multisetRecall(expectedStr: string, actualStr: string): number {
  if (!expectedStr.length) return 1
  const actualCounts = new Map<string, number>()
  for (const ch of actualStr) {
    actualCounts.set(ch, (actualCounts.get(ch) ?? 0) + 1)
  }
  let matched = 0
  let total = 0
  for (const ch of expectedStr) {
    total++
    const avail = actualCounts.get(ch) ?? 0
    if (avail > 0) {
      matched++
      actualCounts.set(ch, avail - 1)
    }
  }
  return total === 0 ? 1 : matched / total
}

/**
 * Check 7: Decompress every page content stream in pdfLibDoc and scan for
 * corrupt numeric tokens (`NaN`, `Infinity`, `undefined`, `null <op>`).
 */
const CORRUPT_STREAM_RE = /\bNaN\b|\bInfinity\b|\bundefined\b|\bnull\s+(?:m|l|c|re|Td|Tm|Tf|rg|RG|cm|w|Tc|Tr|gs|sh|d|M|J|j)\b/g

function decodePdfStreamText(stream: PDFRawStream): string {
  const filter = stream.dict.get(PDFName.of('Filter'))
  let isFlate = false
  if (filter instanceof PDFName && filter.decodeText() === 'FlateDecode') {
    isFlate = true
  }
  else if (filter instanceof PDFArray) {
    for (let i = 0; i < filter.size(); i++) {
      const f = filter.get(i)
      if (f instanceof PDFName && f.decodeText() === 'FlateDecode') {
        isFlate = true
        break
      }
    }
  }
  const bytes = isFlate ? inflateSync(Buffer.from(stream.contents)) : Buffer.from(stream.contents)
  return bytes.toString('latin1')
}

function stripPdfLiteralStrings(content: string): string {
  // Replace parenthesized PDF literal strings `(...)` (respecting `\` escapes and nesting)
  // so literal words like "NaN" or "undefined" inside text don't trigger operator corruption checks.
  // Note: Fika encodes TrueType text as hex `<...>` anyway, so this is pure defense-in-depth.
  let out = ''
  let depth = 0
  let escaped = false
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]
    if (depth > 0) {
      if (escaped) {
        escaped = false
      }
      else if (ch === '\\') {
        escaped = true
      }
      else if (ch === '(') {
        depth++
      }
      else if (ch === ')') {
        depth--
        if (depth === 0) out += ' '
      }
    }
    else if (ch === '(') {
      depth = 1
      out += ' '
    }
    else {
      out += ch
    }
  }
  return out
}

function checkPageContentStreams(
  deckId: string,
  slideIndex: number,
  doc: PDFDocument,
  page: PDFPage,
): DefectRecord[] {
  const defects: DefectRecord[] = []
  const contents = page.node.get(PDFName.of('Contents'))
  const refs: unknown[] = []
  if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) refs.push(contents.get(i))
  }
  else if (contents) {
    refs.push(contents)
  }

  for (let sIdx = 0; sIdx < refs.length; sIdx++) {
    const item = refs[sIdx]
    const stream = item instanceof PDFRef ? doc.context.lookup(item) : item
    if (!(stream instanceof PDFRawStream)) continue
    let decoded: string
    try {
      decoded = decodePdfStreamText(stream)
    }
    catch (err) {
      defects.push({
        deckId,
        slideIndex,
        code: 'STREAM_CORRUPT_NUMBERS',
        message: `Failed to inflate content stream[${sIdx}]: ${err instanceof Error ? err.message : String(err)}`,
      })
      continue
    }
    const stripped = stripPdfLiteralStrings(decoded)
    CORRUPT_STREAM_RE.lastIndex = 0
    const matches: string[] = []
    let m: RegExpExecArray | null
    while ((m = CORRUPT_STREAM_RE.exec(stripped)) !== null && matches.length < 5) {
      const start = Math.max(0, m.index - 24)
      const end = Math.min(stripped.length, m.index + m[0].length + 24)
      matches.push(stripped.slice(start, end).replace(/\s+/g, ' ').trim())
    }
    if (matches.length) {
      defects.push({
        deckId,
        slideIndex,
        code: 'STREAM_CORRUPT_NUMBERS',
        message: `Corrupt operator token(s) in content stream: ${matches[0]}`,
        detail: { streamIndex: sIdx, snippets: matches },
      })
    }
  }
  return defects
}

/**
 * Check 9b: Validate every `/Annot /Link` on a page has a finite `/Rect` and a valid `/URI` or `/Dest`.
 */
function checkPageAnnotations(
  deckId: string,
  slideIndex: number,
  doc: PDFDocument,
  page: PDFPage,
  validPageRefs: Set<PDFRef>,
): DefectRecord[] {
  const defects: DefectRecord[] = []
  const rawAnnots = page.node.get(PDFName.of('Annots'))
  if (!rawAnnots) return defects
  const annots = rawAnnots instanceof PDFRef ? doc.context.lookup(rawAnnots) : rawAnnots
  if (!(annots instanceof PDFArray)) {
    defects.push({
      deckId,
      slideIndex,
      code: 'ANNOT_INVALID',
      message: '/Annots entry is not a PDFArray',
    })
    return defects
  }

  for (let i = 0; i < annots.size(); i++) {
    const entry = annots.get(i)
    const dict = entry instanceof PDFRef ? doc.context.lookup(entry) : entry
    if (!(dict instanceof PDFDict)) {
      defects.push({
        deckId,
        slideIndex,
        code: 'ANNOT_INVALID',
        message: `Annotation[${i}] is not a PDFDict`,
      })
      continue
    }
    const subtype = dict.get(PDFName.of('Subtype'))
    if (!(subtype instanceof PDFName) || subtype.decodeText() !== 'Link') continue

    // Validate /Rect
    const rawRect = dict.get(PDFName.of('Rect'))
    const rect = rawRect instanceof PDFRef ? doc.context.lookup(rawRect) : rawRect
    if (!(rect instanceof PDFArray) || rect.size() !== 4) {
      defects.push({
        deckId,
        slideIndex,
        code: 'ANNOT_INVALID',
        message: `Link annotation[${i}] missing 4-element /Rect`,
      })
    }
    else {
      const nums: number[] = []
      let rectOk = true
      for (let j = 0; j < 4; j++) {
        const el = rect.get(j)
        if (!(el instanceof PDFNumber) || !Number.isFinite(el.asNumber())) {
          rectOk = false
          break
        }
        nums.push(el.asNumber())
      }
      if (!rectOk) {
        defects.push({
          deckId,
          slideIndex,
          code: 'ANNOT_INVALID',
          message: `Link annotation[${i}] has non-finite /Rect`,
        })
      }
    }

    // Validate /A -> /URI or /Dest
    const rawAction = dict.get(PDFName.of('A'))
    const action = rawAction instanceof PDFRef ? doc.context.lookup(rawAction) : rawAction
    const rawDest = dict.get(PDFName.of('Dest'))
    const dest = rawDest instanceof PDFRef ? doc.context.lookup(rawDest) : rawDest

    if (action instanceof PDFDict) {
      const uriObj = action.get(PDFName.of('URI'))
      const uriText = uriObj instanceof PDFString || uriObj instanceof PDFHexString
        ? uriObj.decodeText().trim()
        : ''
      if (!uriText) {
        defects.push({
          deckId,
          slideIndex,
          code: 'ANNOT_INVALID',
          message: `Link annotation[${i}] has /A action without non-empty /URI`,
        })
      }
    }
    else if (dest !== undefined) {
      if (dest instanceof PDFArray) {
        if (dest.size() < 1) {
          defects.push({
            deckId,
            slideIndex,
            code: 'ANNOT_INVALID',
            message: `Link annotation[${i}] has empty /Dest array`,
          })
        }
        else {
          const targetRef = dest.get(0)
          if (targetRef instanceof PDFRef && !validPageRefs.has(targetRef)) {
            defects.push({
              deckId,
              slideIndex,
              code: 'ANNOT_INVALID',
              message: `Link annotation[${i}] /Dest points to unknown page ref`,
            })
          }
        }
      }
      else if (!(dest instanceof PDFName) && !(dest instanceof PDFString)) {
        defects.push({
          deckId,
          slideIndex,
          code: 'ANNOT_INVALID',
          message: `Link annotation[${i}] has invalid /Dest type`,
        })
      }
    }
    else {
      defects.push({
        deckId,
        slideIndex,
        code: 'ANNOT_INVALID',
        message: `Link annotation[${i}] has neither /A (/URI) nor /Dest`,
      })
    }
  }
  return defects
}

export interface VerifyPdfOptions {
  onOffPageWarnings?: (slideIndex: number, warnings: OffPageAuthorWarning[]) => void
}

/**
 * Checks 5, 6, 7, 8, 9, 10: Full post-export PDF verification using BOTH
 * `@cantoo/pdf-lib` and `pdfjs-dist`.
 */
export async function verifyExportedPdf(
  deck: NormalizedDeck,
  pdfBytes: Uint8Array,
  scene?: SlideSceneDocument | null,
  options?: VerifyPdfOptions,
): Promise<DefectRecord[]> {
  const defects: DefectRecord[] = []
  const expectedSlideCount = deck.slides.length

  // Check 9a: ZERO_OR_HUGE_SIZE
  if (pdfBytes.byteLength < 500) {
    defects.push({
      deckId: deck.deckId,
      slideIndex: -1,
      code: 'ZERO_OR_HUGE_SIZE',
      message: `PDF too small: ${pdfBytes.byteLength} bytes`,
      detail: { bytes: pdfBytes.byteLength },
    })
  }
  else if (pdfBytes.byteLength > 15 * 1024 * 1024 && deck.embeddedDataImageBytes < 10 * 1024 * 1024) {
    defects.push({
      deckId: deck.deckId,
      slideIndex: -1,
      code: 'ZERO_OR_HUGE_SIZE',
      message: `PDF huge (${(pdfBytes.byteLength / (1024 * 1024)).toFixed(2)} MB) without large embedded base64 images`,
      detail: { bytes: pdfBytes.byteLength, embeddedDataImageBytes: deck.embeddedDataImageBytes },
    })
  }

  // Check 5a: Load with @cantoo/pdf-lib
  let pdfLibDoc: PDFDocument | null = null
  try {
    pdfLibDoc = await PDFDocument.load(pdfBytes)
  }
  catch (err) {
    defects.push({
      deckId: deck.deckId,
      slideIndex: -1,
      code: 'PDF_PARSE_ERROR',
      message: `pdf-lib load failed: ${err instanceof Error ? err.message : String(err)}`,
    })
  }

  if (pdfLibDoc) {
    const libCount = pdfLibDoc.getPageCount()
    if (libCount !== expectedSlideCount) {
      defects.push({
        deckId: deck.deckId,
        slideIndex: -1,
        code: 'PAGE_COUNT_MISMATCH',
        message: `pdf-lib page count ${libCount} !== expected ${expectedSlideCount}`,
        detail: { pdfLibPages: libCount, expectedPages: expectedSlideCount },
      })
    }

    const pages = pdfLibDoc.getPages()
    const validPageRefs = new Set<PDFRef>(pages.map(p => p.ref))
    for (let i = 0; i < pages.length; i++) {
      defects.push(...checkPageContentStreams(deck.deckId, i, pdfLibDoc, pages[i]))
      defects.push(...checkPageAnnotations(deck.deckId, i, pdfLibDoc, pages[i], validPageRefs))
    }
  }

  // Check 5b: Load with pdfjs-dist
  let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null
  try {
    loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(pdfBytes),
      verbosity: 0,
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
    })
    const pdfjsDoc = await loadingTask.promise

    // Check 6: PAGE_COUNT_MISMATCH (pdfjs)
    if (pdfjsDoc.numPages !== expectedSlideCount) {
      defects.push({
        deckId: deck.deckId,
        slideIndex: -1,
        code: 'PAGE_COUNT_MISMATCH',
        message: `pdfjs page count ${pdfjsDoc.numPages} !== expected ${expectedSlideCount}`,
        detail: { pdfjsPages: pdfjsDoc.numPages, expectedPages: expectedSlideCount },
      })
    }

    const pageLimit = Math.min(pdfjsDoc.numPages, expectedSlideCount)
    const slideViewport = {
      widthPx: Math.max(1, deck.viewportSize),
      heightPx: Math.max(1, deck.viewportSize * deck.viewportRatio),
    }
    for (let i = 0; i < pageLimit; i++) {
      const page = await pdfjsDoc.getPage(i + 1)
      const slide = deck.slides[i]
      const expected = extractExpectedSlideText(slide, slideViewport)
      if (expected.offPageAuthorWarnings.length) {
        options?.onOffPageWarnings?.(i, expected.offPageAuthorWarnings)
      }

      // Check 10: ELEMENT_COUNT_SANITY (viewport + operator list)
      const viewport = page.getViewport({ scale: 1 })
      if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) {
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'ELEMENT_COUNT_SANITY',
          message: `Invalid PDF viewport dimensions: ${viewport.width}x${viewport.height}`,
        })
      }

      const opList = await page.getOperatorList()
      if (expected.hasVisualElements && opList.fnArray.length === 0) {
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'ELEMENT_COUNT_SANITY',
          message: `Non-empty slide (${expected.elementCount} elements) produced 0 PDF operators`,
          detail: { elementCount: expected.elementCount },
        })
      }

      // Check 8: Text extraction, recall, replacement chars, diacritics
      const textContent = await page.getTextContent()
      const rawStrings: string[] = []
      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string') {
          rawStrings.push(item.str)
        }
      }
      const pdfJoinedSpace = rawStrings.join(' ')
      const pdfJoinedTight = rawStrings.join('')

      // 8c: REPLACEMENT_CHAR (tofu \uFFFD or control chars)
      // eslint-disable-next-line no-control-regex
      const badCharMatch = /[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/.exec(pdfJoinedTight)
      if (badCharMatch) {
        const cp = badCharMatch[0].codePointAt(0) ?? 0
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'REPLACEMENT_CHAR',
          message: `Extracted PDF text contains invalid char U+${cp.toString(16).toUpperCase().padStart(4, '0')}`,
          detail: { codePoint: cp, sample: pdfJoinedSpace.slice(Math.max(0, badCharMatch.index - 20), badCharMatch.index + 30) },
        })
      }

      const expectedAlnum = extractSupportedAlnum(expected.nonMathText)
      const pdfAlnum = extractSupportedAlnum(pdfJoinedTight)
      const pdfNfc = pdfJoinedTight.normalize('NFC').toLowerCase()

      // 8-IR: Strict in-viewport IR text & diacritics fidelity (100% of in-viewport IR runs MUST extract!)
      let irTextMissingFlagged = false
      let irTextRecallFlagged = false
      let irDiaFlagged = false
      const scenePage = scene?.pages[i]
      if (scenePage) {
        const irText = extractInViewportIrText(scenePage)
        const irAlnum = extractSupportedAlnum(irText)
        if (irAlnum.length >= 3 && pdfAlnum.length === 0) {
          irTextMissingFlagged = true
          defects.push({
            deckId: deck.deckId,
            slideIndex: i,
            code: 'TEXT_MISSING_ON_SLIDE',
            message: `Strict in-viewport IR text missing: expected ${irAlnum.length} IR chars, pdfjs extracted 0`,
            detail: { scope: 'in-viewport-ir', expectedSample: irText.slice(0, 120) },
          })
        }
        else if (irAlnum.length >= 3) {
          const irCharRecall = multisetRecall(irAlnum, pdfAlnum)
          if (irCharRecall < 0.99) {
            irTextRecallFlagged = true
            defects.push({
              deckId: deck.deckId,
              slideIndex: i,
              code: 'TEXT_RECALL_LOW',
              message: `Strict in-viewport IR text fidelity drop: charRecall=${(irCharRecall * 100).toFixed(1)}% (expected ${irAlnum.length} IR chars, got ${pdfAlnum.length})`,
              detail: {
                scope: 'in-viewport-ir',
                charRecall: Number(irCharRecall.toFixed(4)),
                expectedChars: irAlnum.length,
                pdfChars: pdfAlnum.length,
                expectedSample: irText.slice(0, 140),
                pdfSample: pdfJoinedSpace.replace(/\s+/g, ' ').trim().slice(0, 140),
              },
            })
          }
        }

        const irNfc = irText.normalize('NFC').toLowerCase()
        const irDia = new Map<string, number>()
        let irDiaTotal = 0
        for (const ch of irNfc) {
          if (DIACRITICS_SET.has(ch)) {
            irDia.set(ch, (irDia.get(ch) ?? 0) + 1)
            irDiaTotal++
          }
        }
        if (irDiaTotal > 0) {
          const pdfDia = new Map<string, number>()
          for (const ch of pdfNfc) {
            if (DIACRITICS_SET.has(ch)) pdfDia.set(ch, (pdfDia.get(ch) ?? 0) + 1)
          }
          let matchedDia = 0
          const missingChars: string[] = []
          for (const [ch, count] of irDia.entries()) {
            const got = pdfDia.get(ch) ?? 0
            matchedDia += Math.min(count, got)
            if (got < count) missingChars.push(ch)
          }
          const irDiaRecall = matchedDia / irDiaTotal
          if (missingChars.length > 0 || irDiaRecall < 1) {
            irDiaFlagged = true
            defects.push({
              deckId: deck.deckId,
              slideIndex: i,
              code: 'DIACRITICS_LOST',
              message: `Strict in-viewport IR diacritics lost: recall=${(irDiaRecall * 100).toFixed(1)}%, missing=[${missingChars.join('')}]`,
              detail: {
                scope: 'in-viewport-ir',
                diaRecall: Number(irDiaRecall.toFixed(4)),
                expectedDiacritics: irDiaTotal,
                matchedDiacritics: matchedDia,
                missingChars,
                expectedSample: irText.slice(0, 120),
                pdfSample: pdfJoinedSpace.replace(/\s+/g, ' ').trim().slice(0, 120),
              },
            })
          }
        }
      }

      // 8a: TEXT_MISSING_ON_SLIDE (authored slide text)
      if (!irTextMissingFlagged && expectedAlnum.length >= 5 && pdfAlnum.length === 0) {
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'TEXT_MISSING_ON_SLIDE',
          message: `Expected ${expectedAlnum.length} visible non-math chars, but pdfjs extracted 0 chars`,
          detail: { scope: 'authored-slide', expectedSample: expected.nonMathText.slice(0, 120) },
        })
      }
      // 8b: TEXT_RECALL_LOW (authored slide text)
      else if (!irTextRecallFlagged && expectedAlnum.length >= 5) {
        const charRecall = multisetRecall(expectedAlnum, pdfAlnum)
        const expectedWords = extractSupportedWords(expected.nonMathText)
        let wordRecall = 1
        if (expectedWords.length >= 3) {
          let foundWords = 0
          for (const w of expectedWords) {
            if (pdfAlnum.includes(w)) foundWords++
          }
          wordRecall = foundWords / expectedWords.length
        }
        // Use the higher of char multiset recall & word recall? Wait:
        // If text was genuinely dropped, BOTH drop! Using charRecall < 0.85 directly catches
        // dropped text boxes, dropped table cells, dropped code blocks, and truncated runs,
        // while being completely immune to pdfjs splitting a styled word across spans.
        // Also check wordRecall < 0.80 (when >= 4 words) to catch garbled/reordered glyphs!
        if (charRecall < 0.85 || (expectedWords.length >= 4 && wordRecall < 0.80)) {
          defects.push({
            deckId: deck.deckId,
            slideIndex: i,
            code: 'TEXT_RECALL_LOW',
            message: `Low text recall on slide: charRecall=${(charRecall * 100).toFixed(1)}%, wordRecall=${(wordRecall * 100).toFixed(1)}% (expected ${expectedAlnum.length} chars, got ${pdfAlnum.length})`,
            detail: {
              scope: 'authored-slide',
              charRecall: Number(charRecall.toFixed(4)),
              wordRecall: Number(wordRecall.toFixed(4)),
              expectedChars: expectedAlnum.length,
              pdfChars: pdfAlnum.length,
              expectedSample: expected.nonMathText.slice(0, 140),
              pdfSample: pdfJoinedSpace.replace(/\s+/g, ' ').trim().slice(0, 140),
            },
          })
        }
      }

      // 8d: DIACRITICS_LOST (authored slide text)
      if (!irDiaFlagged) {
        const expectedNfc = expected.nonMathText.normalize('NFC').toLowerCase()
        const expDia = new Map<string, number>()
        let expDiaTotal = 0
        for (const ch of expectedNfc) {
          if (DIACRITICS_SET.has(ch)) {
            expDia.set(ch, (expDia.get(ch) ?? 0) + 1)
            expDiaTotal++
          }
        }
        if (expDiaTotal > 0) {
          const pdfDia = new Map<string, number>()
          for (const ch of pdfNfc) {
            if (DIACRITICS_SET.has(ch)) {
              pdfDia.set(ch, (pdfDia.get(ch) ?? 0) + 1)
            }
          }
          let matchedDia = 0
          const missingChars: string[] = []
          for (const [ch, count] of expDia.entries()) {
            const got = pdfDia.get(ch) ?? 0
            matchedDia += Math.min(count, got)
            if (got === 0) missingChars.push(ch)
          }
          const diaRecall = matchedDia / expDiaTotal
          if (missingChars.length > 0 || diaRecall < 0.85) {
            defects.push({
              deckId: deck.deckId,
              slideIndex: i,
              code: 'DIACRITICS_LOST',
              message: `Diacritics lost/corrupted: recall=${(diaRecall * 100).toFixed(1)}%, missing=[${missingChars.join('')}]`,
              detail: {
                scope: 'authored-slide',
                diaRecall: Number(diaRecall.toFixed(4)),
                expectedDiacritics: expDiaTotal,
                matchedDiacritics: matchedDia,
                missingChars,
                expectedSample: expected.nonMathText.slice(0, 120),
                pdfSample: pdfJoinedSpace.replace(/\s+/g, ' ').trim().slice(0, 120),
              },
            })
          }
        }
      }
    }
  }
  catch (err) {
    defects.push({
      deckId: deck.deckId,
      slideIndex: -1,
      code: 'PDF_PARSE_ERROR',
      message: `pdfjs parse/inspect failed: ${err instanceof Error ? err.message : String(err)}`,
    })
  }
  finally {
    if (loadingTask) {
      await loadingTask.destroy().catch(() => {})
    }
  }

  return defects
}

import type {
  Gradient,
  PPTAudioElement,
  PPTChartElement,
  PPTCodeElement,
  PPTElement,
  PPTElementLink,
  PPTElementOutline,
  PPTImageElement,
  PPTLatexElement,
  PPTLineElement,
  PPTMermaidElement,
  PPTShapeElement,
  PPTTableElement,
  PPTTextElement,
  PPTVideoElement,
  Slide,
  SlideTheme,
} from '@/types/slides'
import { CLIPPATHS, ClipPathTypes } from '@/configs/imageClip'
import { DEFAULT_CHART_LINE_COLOR } from '@/configs/chart'
import { CODE_LINE_HEIGHT, CODE_PAD_X, CODE_PAD_Y, isLightCodeTheme } from '@/configs/code'
import { placeholderPromptSizeOf, placeholderTypedSizeOf, placeholderWeightOf } from '@/configs/textPresets'
import { getFikaExportMediaResolver, type FikaExportMediaResolver } from '@/configs/exportMediaResolver'
import { frameClipPolygon } from '@/utils/nestedFrames'
import { getLineElementRenderPath, getTableThemeColors } from '@/utils/element'
import { resolveOutlineRadiusPx, resolveShapePaintPath, roundedRectOutlinePath } from '@/utils/elementOutline'
import { imageCornerRadius, imageOpacity, lineDashArray, outlineDashArray } from '@/utils/elementPaint'
import { normalizeImageClipRange } from '@/utils/imageClip'
import { elementLocksTextBox, resolveTextBoxLayout } from '@/utils/placeholderLayout'
import { isUnfilledPlaceholder, placeholderAlignOf, placeholderPromptHtml } from '@/utils/placeholderPaint'
import { DEFAULT_TEXT_FONT_SIZE, resolvePaintFontFamily } from '@/utils/textFit'
import {
  fixColorForBackgrounds,
  preferredInk,
  resolveChartElementSeriesColors,
  resolveChartLabelColor,
  resolveElementSurfaces,
  resolveLiveTextPaint,
  resolvePlaceholderColor,
  resolveSlideSurfaceColors,
  resolveTableCellFill,
  resolveTableCellTextColor,
  rewriteHtmlTextColors,
} from '@/utils/textContrast'
import { toPoints } from '@/utils/svgPathParser'
import { latexFallbackText } from '@/utils/inlineMathBox'
import { toHfmathLatex } from '@/utils/latex'
import { deckHasMath, ensureMathliveReady } from '@/utils/math'
import { ensureHfmath } from '@/utils/hfmathLazy'
import { highlightCodeTokens } from '@/utils/codeHighlight'
import { hexForPptx, mixHex } from '@/utils/codePptxExport'
import { layoutRichText, normalizeTextInset, type RichTextLayoutResult, type RichTextPositionedMath } from '@/paint/textPainter'
import { tableTextHtml } from '@/paint/slidePainter'
import { collectRasterJobs, ensureMathFontsLoaded, getChartRaster, getInlineMathRaster, getLatexRaster, getMermaidRaster } from '@/paint/rasterResources'
import { getChartOption, expandChartThemeColors } from '@/views/components/element/ChartElement/chartOption'
import type {
  SlideSceneClip,
  SlideSceneDocument,
  SlideSceneGradient,
  SlideSceneLayer,
  SlideSceneLink,
  SlideSceneMathLayer,
  SlideScenePage,
  SlideScenePoint,
  SlideSceneRasterImage,
  SlideSceneStroke,
  SlideSceneTableCell,
  SlideSceneTextRun,
  SlideSceneTransform,
} from './types'

export interface SlideSceneDeckInput {
  title?: string
  slides: Slide[]
  theme: SlideTheme
  viewportSize: number
  viewportRatio: number
  viewportWidthInches?: number
}

export interface BuildSlideSceneOptions {
  mediaResolver?: FikaExportMediaResolver | null
  timeoutMs?: number
  transparentBackground?: boolean
  showPlaceholders?: boolean
  /** Export locale / language tag (e.g. `'cs'`, `'sk'`, `'pl'`, `'en'`) for locale-aware chart formatting. */
  locale?: string
  /** When true, missing remote images reject instead of drawing a subtle slot placeholder. */
  strictResources?: boolean
  /** Skip network fetches for http(s) images (useful in offline unit tests). */
  skipRemoteImages?: boolean
  /** Optional shared image cache across slides in a single export run. */
  imageCache?: Map<string, LoadedMedia | null>
  /** Optional slide id -> 0-based index map (computed automatically by buildSlideScene). */
  slideIndexById?: ReadonlyMap<string, number>
}

export type LoadedMedia =
  | { kind: 'raster'; image: SlideSceneRasterImage }
  | { kind: 'svg'; svg: string; naturalWidth: number; naturalHeight: number }

const CODE_CORNER_PX = 10

let svgEchartsPromise: Promise<typeof import('@/views/Myna/echartsSvgRuntime').default> | null = null
async function ensureSvgEcharts() {
  if (!svgEchartsPromise) {
    svgEchartsPromise = import('@/views/Myna/echartsSvgRuntime').then(mod => mod.default).catch(error => {
      svgEchartsPromise = null
      throw error
    })
  }
  return svgEchartsPromise
}

const finiteOrZero = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const finiteNonNeg = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0)
const finitePositive = (v: unknown, fallback: number): number => (
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback
)
const sanitizeOpacity = (v: unknown): number => (
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1
)

/**
 * Headless hfmath vector fallback lacks glyphs for non-ASCII Latin diacritics
 * (Czech/Slovak/Polish/etc.), mis-renders environments such as `\begin{cases}`,
 * corrupts subscripts inside `\mathrm{...}` (e.g. `\mathrm{H_2SO_4}`), overlaps
 * glyphs after `\neq`/`\ne`, and draws unknown macros literally as raw TeX text.
 * Skip hfmath SVG path generation for those so the PDF writer uses crisp TrueType `fallbackText`.
 */
const HFMATH_UNSUPPORTED_LATEX_RE = /[\u00C0-\u024F\u1E00-\u1EFF]|\\begin\s*\{\s*(?:cases|dcases|rcases|array|vmatrix|Vmatrix|gather\*?|split)\s*\}/

const HFMATH_SUPPORTED_COMMANDS = new Set([
  'frac', 'binom', 'sqrt', 'langle', 'rangle', 'begin', 'end', 'left', 'right', 'middle',
  'cdot', 'pm', 'mp', 'times', 'div', 'leqq', 'geqq', 'leq', 'geq', 'propto', 'sim', 'equiv',
  'dagger', 'ddagger', 'ell', 'vec', 'overrightarrow', 'overleftarrow', 'bar', 'overline',
  'widehat', 'hat', 'acute', 'grave', 'breve', 'tilde', 'underline', 'not',
  'exists', 'in', 'subset', 'supset', 'cup', 'cap', 'infty', 'partial', 'nabla', 'aleph',
  'wp', 'therefore', 'mid', 'sum', 'prod', 'bigoplus', 'bigodot', 'int', 'oint', 'oplus',
  'odot', 'perp', 'angle', 'triangle', 'Box', 'rightarrow', 'to', 'leftarrow', 'gets', 'circ',
  'bigcirc', 'bullet', 'star', 'diamond', 'ast', 'log', 'ln', 'exp', 'mod', 'lim',
  'sin', 'cos', 'tan', 'csc', 'sec', 'cot', 'sinh', 'cosh', 'tanh', 'csch', 'sech', 'coth',
  'arcsin', 'arccos', 'arctan', 'arccsc', 'arcsec', 'arccot',
  'text', 'mathnormal', 'mathrm', 'mathit', 'mathbf', 'mathsf', 'mathtt', 'mathfrak',
  'mathcal', 'mathbb', 'mathscr', 'rm', 'it', 'bf', 'sf', 'tt', 'frak', 'cal', 'bb', 'scr',
  'quad',
  'alpha', 'beta', 'gamma', 'delta', 'varepsilon', 'zeta', 'eta', 'vartheta', 'iota', 'kappa',
  'lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'rho', 'sigma', 'tau', 'upsilon', 'varphi',
  'chi', 'psi', 'omega', 'epsilon', 'theta', 'phi', 'varsigma',
  'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta', 'Theta', 'Iota', 'Kappa',
  'Lambda', 'Mu', 'Nu', 'Xi', 'Omicron', 'Pi', 'Rho', 'Sigma', 'Tau', 'Upsilon', 'Phi',
  'Chi', 'Psi', 'Omega',
])

const HFMATH_TEXT_STYLE_MACRO_RE = /\\(?:mathrm|text|mathbf|mathsf|mathtt|rm)\s*\{/g

function hasScriptInsideTextStyleMacro(latex: string): boolean {
  HFMATH_TEXT_STYLE_MACRO_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = HFMATH_TEXT_STYLE_MACRO_RE.exec(latex)) !== null) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < latex.length && depth > 0) {
      const ch = latex[i]
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '_' || ch === '^') return true
      i++
    }
  }
  return false
}

function normalizeForHfmath(latex: string): string {
  return toHfmathLatex(latex).replace(/\\qquad(?![A-Za-z])/g, '\\quad\\quad')
}

function canRenderWithHfmath(latex: string): boolean {
  const normalized = normalizeForHfmath(latex)
  if (!normalized) return false
  if (HFMATH_UNSUPPORTED_LATEX_RE.test(normalized)) return false
  if (hasScriptInsideTextStyleMacro(normalized)) return false
  for (const m of normalized.matchAll(/\\([A-Za-z]+)/g)) {
    if (!HFMATH_SUPPORTED_COMMANDS.has(m[1])) return false
  }
  return true
}

function measureSvgPathBounds(d: string): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (!d) return null
  try {
    const cmds = toPoints(d)
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    const visit = (x?: number, y?: number) => {
      if (typeof x === 'number' && Number.isFinite(x)) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
      }
      if (typeof y === 'number' && Number.isFinite(y)) {
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    for (const cmd of cmds) {
      visit(cmd.x, cmd.y)
      if (cmd.curve && cmd.curve.type === 'cubic') {
        visit(cmd.curve.x1, cmd.curve.y1)
        visit(cmd.curve.x2, cmd.curve.y2)
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) {
      return null
    }
    return { minX, minY, maxX, maxY }
  }
  catch {
    return null
  }
}

function toSceneGradient(gradient: Gradient, width: number, height: number): SlideSceneGradient {
  return {
    type: gradient.type,
    rotate: finiteOrZero(gradient.rotate),
    stops: gradient.colors.length
      ? gradient.colors.map(s => ({ pos: finiteOrZero(s.pos), color: s.color }))
      : [{ pos: 0, color: '#ffffff' }],
    width: finiteNonNeg(width),
    height: finiteNonNeg(height),
  }
}

function toSceneStroke(outline?: PPTElementOutline): SlideSceneStroke | undefined {
  const width = finiteNonNeg(outline?.width)
  if (!(width > 0)) return undefined
  return {
    color: outline?.color || '#18181b',
    width,
    dash: outlineDashArray(outline?.style, width),
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 8,
  }
}

function toElementTransform(
  el: { left?: number; top?: number; width?: number; height?: number; rotate?: number; flipH?: boolean; flipV?: boolean },
): SlideSceneTransform {
  const rotate = finiteOrZero(el.rotate)
  return {
    x: finiteOrZero(el.left),
    y: finiteOrZero(el.top),
    width: finiteNonNeg(el.width),
    height: finiteNonNeg(el.height),
    ...(rotate ? { rotate } : {}),
    ...(el.flipH ? { flipH: true } : {}),
    ...(el.flipV ? { flipV: true } : {}),
  }
}

function resolveElementLink(
  link: PPTElementLink | undefined,
  rect: { x: number; y: number; width: number; height: number },
  slideIndexById?: ReadonlyMap<string, number>,
): SlideSceneLink | undefined {
  if (!link?.target) return undefined
  const safeRect = {
    x: finiteOrZero(rect.x),
    y: finiteOrZero(rect.y),
    width: finiteNonNeg(rect.width),
    height: finiteNonNeg(rect.height),
  }
  if (link.type === 'slide') {
    const idx = slideIndexById?.get(link.target)
    return { type: 'slide', target: link.target, slideIndex: idx, ...safeRect }
  }
  return { type: 'web', target: link.target, ...safeRect }
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) }
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset++; continue }
    const marker = bytes[offset + 1]
    if (marker === 0xd8 || marker === 0x01) { offset += 2; continue }
    if (marker === 0xd9 || marker === 0xda) break
    const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3]
    if (segLen < 2) break
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6]
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8]
      return { width, height }
    }
    offset += 2 + segLen
  }
  return null
}

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(clean, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice()
  }
  const binary = atob(clean)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function detectImageMime(bytes: Uint8Array, headerMime?: string): 'image/png' | 'image/jpeg' | null {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (headerMime === 'image/png' || headerMime === 'image/jpeg') return headerMime
  return null
}

async function rasterToPngBytes(source: ImageBitmap | HTMLCanvasElement): Promise<SlideSceneRasterImage | null> {
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') return null
  const width = Math.max(1, source.width)
  const height = Math.max(1, source.height)
  if (typeof OffscreenCanvas !== 'undefined') {
    const offscreen = new OffscreenCanvas(width, height)
    const ctx = offscreen.getContext('2d')
    if (ctx) {
      ctx.drawImage(source, 0, 0)
      const blob = await offscreen.convertToBlob({ type: 'image/png' })
      offscreen.width = offscreen.height = 0
      return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/png', naturalWidth: width, naturalHeight: height }
    }
  }
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(source, 0, 0)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  canvas.width = canvas.height = 0
  if (!blob) return null
  return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/png', naturalWidth: width, naturalHeight: height }
}

async function decodeImageBytesInBrowser(bytes: Uint8Array, mime: string, filterCss?: string): Promise<SlideSceneRasterImage | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null
  try {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const blob = new Blob([copy], { type: mime })
    const bitmap = await createImageBitmap(blob)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, bitmap.width)
      canvas.height = Math.max(1, bitmap.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      if (filterCss && filterCss !== 'none') ctx.filter = filterCss
      ctx.drawImage(bitmap, 0, 0)
      const encoded = await rasterToPngBytes(canvas)
      canvas.width = canvas.height = 0
      return encoded
    }
    finally {
      bitmap.close()
    }
  }
  catch {
    return null
  }
}

function parseSvgDimensions(svg: string): { width: number; height: number } {
  const vb = /viewBox\s*=\s*["']([^"']+)["']/i.exec(svg)
  if (vb) {
    const parts = vb[1].trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) return { width: parts[2], height: parts[3] }
  }
  const w = /\bwidth\s*=\s*["']\s*([0-9.]+)/i.exec(svg)
  const h = /\bheight\s*=\s*["']\s*([0-9.]+)/i.exec(svg)
  return {
    width: w ? Math.max(1, parseFloat(w[1])) : 100,
    height: h ? Math.max(1, parseFloat(h[1])) : 100,
  }
}

async function loadMedia(src: string, options: BuildSlideSceneOptions): Promise<LoadedMedia | null> {
  if (!src) return null
  const cache = options.imageCache
  if (cache?.has(src)) return cache.get(src) ?? null

  const remember = (value: LoadedMedia | null) => {
    cache?.set(src, value)
    return value
  }

  const fromDataUrl = async (url: string): Promise<LoadedMedia | null> => {
    const comma = url.indexOf(',')
    if (comma < 0) return null
    const header = url.slice(5, comma)
    const payload = url.slice(comma + 1)
    const isBase64 = header.includes(';base64')
    const mime = header.split(';')[0].trim().toLowerCase()
    if (mime === 'image/svg+xml') {
      const svg = isBase64
        ? new TextDecoder().decode(decodeBase64(payload))
        : decodeURIComponent(payload)
      const dims = parseSvgDimensions(svg)
      return { kind: 'svg', svg, naturalWidth: dims.width, naturalHeight: dims.height }
    }
    const bytes = isBase64 ? decodeBase64(payload) : new TextEncoder().encode(decodeURIComponent(payload))
    const nativeMime = detectImageMime(bytes, mime)
    if (nativeMime) {
      const dims = nativeMime === 'image/png' ? parsePngDimensions(bytes) : parseJpegDimensions(bytes)
      return {
        kind: 'raster',
        image: { bytes, mime: nativeMime, naturalWidth: dims?.width || 100, naturalHeight: dims?.height || 100 },
      }
    }
    const transcoded = await decodeImageBytesInBrowser(bytes, mime || 'image/webp')
    return transcoded ? { kind: 'raster', image: transcoded } : null
  }

  if (src.startsWith('data:')) {
    return remember(await fromDataUrl(src))
  }

  if (options.skipRemoteImages && /^https?:\/\//i.test(src)) {
    return remember(null)
  }

  const timeoutMs = options.timeoutMs ?? 15000
  const fetchBytes = async (url: string): Promise<{ bytes: Uint8Array; mime: string } | null> => {
    if (url.startsWith('data:')) {
      const media = await fromDataUrl(url)
      if (!media) return null
      if (media.kind === 'svg') return { bytes: new TextEncoder().encode(media.svg), mime: 'image/svg+xml' }
      return { bytes: media.image.bytes, mime: media.image.mime }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, { signal: controller.signal })
      if (!res.ok) return null
      const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
      return { bytes: new Uint8Array(await res.arrayBuffer()), mime }
    }
    catch {
      return null
    }
    finally {
      clearTimeout(timer)
    }
  }

  let fetched = await fetchBytes(src)
  if (!fetched) {
    const resolver = options.mediaResolver === undefined ? getFikaExportMediaResolver() : options.mediaResolver
    if (resolver) {
      const resolved = await resolver(src).catch(() => null)
      if (resolved) fetched = await fetchBytes(resolved)
    }
  }
  if (!fetched) {
    if (options.strictResources) {
      throw new Error(`An image could not be loaded for export: ${src}`)
    }
    return remember(null)
  }

  if (fetched.mime === 'image/svg+xml' || src.toLowerCase().endsWith('.svg')) {
    const svg = new TextDecoder().decode(fetched.bytes)
    if (svg.includes('<svg')) {
      const dims = parseSvgDimensions(svg)
      return remember({ kind: 'svg', svg, naturalWidth: dims.width, naturalHeight: dims.height })
    }
  }

  const nativeMime = detectImageMime(fetched.bytes, fetched.mime)
  if (nativeMime) {
    const dims = nativeMime === 'image/png' ? parsePngDimensions(fetched.bytes) : parseJpegDimensions(fetched.bytes)
    return remember({
      kind: 'raster',
      image: { bytes: fetched.bytes, mime: nativeMime, naturalWidth: dims?.width || 100, naturalHeight: dims?.height || 100 },
    })
  }

  const transcoded = await decodeImageBytesInBrowser(fetched.bytes, fetched.mime || 'image/webp')
  return remember(transcoded ? { kind: 'raster', image: transcoded } : null)
}

function hasNonOpacityImageFilters(element: PPTImageElement): boolean {
  if (!element.filters) return false
  for (const [key, value] of Object.entries(element.filters)) {
    if (key === 'opacity' || !value) continue
    const num = parseFloat(value)
    if (!Number.isFinite(num)) continue
    const neutral = ['brightness', 'contrast', 'saturate'].includes(key) ? (value.includes('%') ? 100 : 1) : 0
    if (Math.abs(num - neutral) > 0.001) return true
  }
  return false
}

function buildImageClip(element: PPTImageElement, width: number, height: number): SlideSceneClip {
  const w = finiteNonNeg(width)
  const h = finiteNonNeg(height)
  const configured = CLIPPATHS[element.clip?.shape || 'rect'] || CLIPPATHS.rect
  if (configured.type === ClipPathTypes.ELLIPSE) {
    return { kind: 'ellipse', x: 0, y: 0, width: w, height: h }
  }
  if (configured.type === ClipPathTypes.POLYGON && configured.createPath) {
    return { kind: 'path', d: configured.createPath(w, h) }
  }
  const radius = finiteNonNeg(imageCornerRadius({ ...element, width: w, height: h }))
  if (radius > 0) {
    return { kind: 'roundRect', x: 0, y: 0, width: w, height: h, radius }
  }
  return { kind: 'rect', x: 0, y: 0, width: w, height: h }
}

function lineAdjacentPoints(element: PPTLineElement) {
  if (element.broken) return [element.broken, element.broken] as const
  if (element.broken2) {
    if ((element.broken2Direction || 'horizontal') === 'horizontal') {
      return [
        [element.broken2[0], element.start[1]] as [number, number],
        [element.broken2[0], element.end[1]] as [number, number],
      ] as const
    }
    return [
      [element.start[0], element.broken2[1]] as [number, number],
      [element.end[0], element.broken2[1]] as [number, number],
    ] as const
  }
  if (element.curve) return [element.curve, element.curve] as const
  if (element.cubic) return [element.cubic[0], element.cubic[1]] as const
  return [element.end, element.start] as const
}

function buildLineMarkerPath(
  type: '' | 'arrow' | 'dot',
  point: [number, number],
  toward: [number, number],
  width: number,
): string | null {
  if (!type) return null
  const size = Math.max(2, width)
  const [px, py] = point
  if (type === 'dot') {
    const r = size * 1.5
    return `M ${px - r} ${py} A ${r} ${r} 0 1 0 ${px + r} ${py} A ${r} ${r} 0 1 0 ${px - r} ${py} Z`
  }
  const angle = Math.atan2(py - toward[1], px - toward[0])
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const lx1 = -size * 3
  const ly1 = -size * 1.5
  const lx2 = -size * 3
  const ly2 = size * 1.5
  const p1x = px + lx1 * cos - ly1 * sin
  const p1y = py + lx1 * sin + ly1 * cos
  const p2x = px + lx2 * cos - ly2 * sin
  const p2y = py + lx2 * sin + ly2 * cos
  return `M ${px} ${py} L ${p1x} ${p1y} L ${p2x} ${p2y} Z`
}

async function resolveInlineMathLayer(
  item: RichTextPositionedMath,
  transform: SlideSceneTransform | undefined,
  opacity: number | undefined,
  frameClip: SlideScenePoint[] | undefined,
  timeoutMs: number,
): Promise<SlideSceneMathLayer> {
  const fallbackText = latexFallbackText(item.latex) || item.latex
  let raster: SlideSceneRasterImage | undefined

  if (typeof document !== 'undefined') {
    try {
      await ensureMathliveReady()
      await ensureMathFontsLoaded().catch(() => undefined)
      // Always query getInlineMathRaster inside collectRasterJobs so `isExport`
      // is consistently true and the exact quantized-size cache key is shared
      // across both the job launch and the post-await cache read.
      let source: ReturnType<typeof getInlineMathRaster>
      const jobs = collectRasterJobs(() => {
        source = getInlineMathRaster(item.latex, item.fontSize, item.color, item.display, () => {})
      })
      if (!source && jobs.size) {
        await Promise.race([
          Promise.allSettled(jobs.values()),
          new Promise<void>(resolve => setTimeout(resolve, Math.min(timeoutMs, 8000))),
        ])
        collectRasterJobs(() => {
          source = getInlineMathRaster(item.latex, item.fontSize, item.color, item.display, () => {})
        })
      }
      if (source) {
        const png = await rasterToPngBytes(source)
        if (png) raster = png
      }
    }
    catch {
      // Fall back cleanly to vector hfmath / readable text below.
    }
  }

  let path: string | undefined
  let viewBox: [number, number] | undefined
  if (!raster && canRenderWithHfmath(item.latex)) {
    try {
      const Hfmath = await ensureHfmath()
      const eq = new Hfmath(normalizeForHfmath(item.latex))
      const d = eq.pathd({})
      const box = eq.box({})
      const bounds = measureSvgPathBounds(d)
      const vbW = Math.max(box.x + box.w + 16, bounds ? bounds.maxX + 8 : 0)
      const vbH = Math.max(box.y + box.h + 16, bounds ? bounds.maxY + 8 : 0)
      if (d && Number.isFinite(vbW) && Number.isFinite(vbH) && box.w > 0 && box.h > 0 && vbW > 0 && vbH > 0) {
        path = d
        viewBox = [vbW, vbH]
      }
    }
    catch {
      // Keep fallbackText.
    }
  }

  return {
    kind: 'math',
    latex: item.latex,
    path,
    viewBox,
    color: item.color,
    strokeWidth: path ? 1.6 : undefined,
    raster,
    x: finiteOrZero(item.x),
    y: finiteOrZero(item.y),
    width: finiteNonNeg(item.width),
    height: finiteNonNeg(item.height),
    fallbackText,
    fontSize: finitePositive(item.fontSize, DEFAULT_TEXT_FONT_SIZE),
    opacity,
    transform,
    frameClip,
  }
}

function collectLayoutRunsAndMath(
  layout: RichTextLayoutResult,
  usedFonts: Set<string>,
): { runs: SlideSceneTextRun[]; mathItems: RichTextPositionedMath[] } {
  const runs: SlideSceneTextRun[] = []
  const mathItems: RichTextPositionedMath[] = []
  for (const line of layout.lines) {
    for (const item of line.items) {
      if (item.kind === 'marker') {
        usedFonts.add(item.fontFamily)
        runs.push({
          text: item.text,
          x: item.rightX,
          baseline: item.baseline,
          width: item.fontSize,
          fontFamily: item.fontFamily,
          fontSize: item.fontSize,
          bold: false,
          fontWeight: 400,
          italic: false,
          color: item.color,
          align: 'right',
          lineTop: item.lineTop,
          lineHeight: item.lineHeight,
        })
      }
      else if (item.kind === 'math') {
        usedFonts.add(item.fontFamily)
        mathItems.push(item)
      }
      else {
        usedFonts.add(item.fontFamily)
        runs.push({
          text: item.text,
          x: item.x,
          baseline: item.baseline,
          width: item.width,
          decorationWidth: item.decorationWidth,
          fontFamily: item.fontFamily,
          fontSize: item.fontSize,
          bold: item.bold,
          fontWeight: item.fontWeight,
          italic: item.italic,
          color: item.color,
          underline: item.underline || undefined,
          strikethrough: item.strikethrough || undefined,
          highlight: item.highlight,
          link: item.link,
          isCode: item.isCode,
          superscript: item.superscript,
          subscript: item.subscript,
          letterSpacing: item.letterSpacing || undefined,
          lineTop: item.lineTop,
          lineHeight: item.lineHeight,
        })
      }
    }
  }
  return { runs, mathItems }
}

async function emitLatexElement(
  element: PPTLatexElement,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  timeoutMs: number,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const h = finiteNonNeg(element.height)
  const transform = toElementTransform({ ...element, width: w, height: h })
  const fallbackText = latexFallbackText(element.latex) || element.latex
  const rawFontSize = Math.max(10, Math.min(36, (h > 0 ? h : 24) * 0.55))
  const maxWidthFontSize = w > 0 && fallbackText.length > 0
    ? (w * 0.94) / Math.max(1, fallbackText.length * 0.48)
    : rawFontSize
  const fontSize = Math.max(8, Math.min(rawFontSize, maxWidthFontSize))

  if (typeof document !== 'undefined' && element.latex && w > 0 && h > 0) {
    try {
      await ensureMathliveReady()
      let source = getLatexRaster(element, () => {})
      if (!source) {
        const jobs = collectRasterJobs(() => { getLatexRaster(element, () => {}) })
        if (jobs.size) {
          await Promise.race([
            Promise.allSettled(jobs.values()),
            new Promise<void>(resolve => setTimeout(resolve, Math.min(timeoutMs, 10000))),
          ])
          source = getLatexRaster(element, () => {})
        }
      }
      if (source) {
        const png = await rasterToPngBytes(source)
        if (png) {
          const cssW = 'style' in source && source.style.width ? parseFloat(source.style.width) : png.naturalWidth
          const cssH = 'style' in source && source.style.height ? parseFloat(source.style.height) : png.naturalHeight
          const rw = finitePositive(cssW, finitePositive(png.naturalWidth, 1))
          const rh = finitePositive(cssH, finitePositive(png.naturalHeight, 1))
          const scale = Math.min(w / rw, h / rh, 1)
          const dw = rw * scale
          const dh = rh * scale
          layers.push({
            kind: 'math',
            latex: element.latex,
            color: element.color,
            raster: png,
            x: (w - dw) / 2,
            y: (h - dh) / 2,
            width: dw,
            height: dh,
            fallbackText,
            fontSize,
            transform,
            frameClip,
          })
          return
        }
      }
    }
    catch {
      // Fall through to vector hfmath path.
    }
  }

  const hfmathAllowed = !element.latex || canRenderWithHfmath(element.latex)
  let path = hfmathAllowed ? (element.path || '') : ''
  const rawVb = Array.isArray(element.viewBox) ? element.viewBox : undefined
  let viewBox: [number, number] | undefined = rawVb && Number.isFinite(rawVb[0]) && rawVb[0] > 0 && Number.isFinite(rawVb[1]) && rawVb[1] > 0
    ? [rawVb[0], rawVb[1]]
    : undefined
  let strokeWidth = finiteNonNeg(element.strokeWidth)

  // Saved legacy hfmath paths can have stale/undersized viewBox (e.g. literal `\qquad` baked into
  // `path` extending far past `viewBox[0]`). Re-generate cleanly when `element.latex` is present
  // and supported, and always expand `viewBox` to enclose actual path bounds so the rendered formula
  // scales by `Math.min(el.width / vbW, el.height / vbH)` without ever overflowing `el.width`.
  if (path) {
    const savedBounds = measureSvgPathBounds(path)
    if (
      savedBounds
      && element.latex
      && hfmathAllowed
      && (!viewBox || savedBounds.maxX > viewBox[0] * 1.05 || savedBounds.maxY > viewBox[1] * 1.05)
    ) {
      path = ''
    }
  }

  if (!path && element.latex && hfmathAllowed) {
    try {
      const Hfmath = await ensureHfmath()
      const eq = new Hfmath(normalizeForHfmath(element.latex))
      const d = eq.pathd({})
      const box = eq.box({})
      const vbW = box.x + box.w + 16
      const vbH = box.y + box.h + 16
      if (d && Number.isFinite(vbW) && Number.isFinite(vbH) && box.w > 0 && box.h > 0 && vbW > 0 && vbH > 0) {
        path = d
        viewBox = [vbW, vbH]
        strokeWidth = finitePositive(element.strokeWidth, 2)
      }
    }
    catch {
      // Keep fallbackText only.
    }
  }

  if (path) {
    const bounds = measureSvgPathBounds(path)
    if (bounds && bounds.maxX > 0 && bounds.maxY > 0) {
      const minVbW = bounds.maxX + Math.max(0, bounds.minX > 0 ? Math.min(16, bounds.minX) : 8)
      const minVbH = bounds.maxY + Math.max(0, bounds.minY > 0 ? Math.min(16, bounds.minY) : 8)
      viewBox = [
        Math.max(viewBox?.[0] ?? 0, minVbW),
        Math.max(viewBox?.[1] ?? 0, minVbH),
      ]
    }
  }

  layers.push({
    kind: 'math',
    latex: element.latex,
    path: path || undefined,
    viewBox: path ? viewBox : undefined,
    color: element.color,
    strokeWidth: path ? strokeWidth : undefined,
    x: 0,
    y: 0,
    width: w,
    height: h,
    fallbackText,
    fontSize,
    transform,
    frameClip,
  })
}

async function emitCodeElement(
  element: PPTCodeElement,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  usedFonts: Set<string>,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const h = finiteNonNeg(element.height)
  usedFonts.add('JetBrainsMono')
  let lines: Array<Array<{ content: string; color?: string }>>
  let bgHex: string
  let fgHex: string
  try {
    const highlighted = await highlightCodeTokens(element.code, element.language, element.theme)
    lines = highlighted.lines
    bgHex = hexForPptx(highlighted.bg)
    fgHex = hexForPptx(highlighted.fg)
  }
  catch {
    bgHex = isLightCodeTheme(element.theme) ? '#FFFFFF' : '#0D1117'
    fgHex = isLightCodeTheme(element.theme) ? '#24292F' : '#E6EDF3'
    lines = (element.code || '').split('\n').map(line => [{ content: line, color: fgHex }])
  }

  const gutterHex = mixHex(fgHex, bgHex, 0.4)
  const fontSize = Math.max(6, finitePositive(element.fontSize, 14))
  const lineH = fontSize * CODE_LINE_HEIGHT
  const charW = fontSize * 0.6
  const gutterDigits = String(Math.max(1, lines.length)).length
  const runs: SlideSceneTextRun[] = []

  for (let i = 0; i < lines.length; i++) {
    const lineTop = CODE_PAD_Y + i * lineH
    if (h > 0 && lineTop > h) break
    const baseline = lineTop + fontSize * 0.8 + (lineH - fontSize) / 2
    let x = CODE_PAD_X
    if (element.showLineNumbers) {
      const numText = `${String(i + 1).padStart(gutterDigits, ' ')}  `
      const nw = numText.length * charW
      runs.push({
        text: numText,
        x,
        baseline,
        width: nw,
        fontFamily: 'JetBrainsMono',
        fontSize,
        bold: false,
        fontWeight: 400,
        italic: false,
        color: gutterHex,
        isCode: true,
        lineTop,
        lineHeight: lineH,
      })
      x += nw
    }
    for (const token of lines[i]) {
      const content = token.content
      if (!content) continue
      const tw = content.length * charW
      runs.push({
        text: content,
        x,
        baseline,
        width: tw,
        fontFamily: 'JetBrainsMono',
        fontSize,
        bold: false,
        fontWeight: 400,
        italic: false,
        color: hexForPptx(token.color || fgHex),
        isCode: true,
        lineTop,
        lineHeight: lineH,
      })
      x += tw
    }
  }

  layers.push({
    kind: 'code',
    width: w,
    height: h,
    radius: Math.min(CODE_CORNER_PX, w / 2, h / 2),
    bgColor: bgHex,
    runs,
    transform: toElementTransform({ ...element, width: w, height: h }),
    frameClip,
  })
}

async function emitChartElement(
  element: PPTChartElement,
  slide: Slide,
  theme: SlideTheme,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  usedFonts: Set<string>,
  timeoutMs: number,
  locale?: string,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const h = finiteNonNeg(element.height)
  const transform = toElementTransform({ ...element, width: w, height: h })
  const radius = resolveOutlineRadiusPx(element.outline?.radius, w, h)
  const boxPath = roundedRectOutlinePath(w, h, radius)
  if (element.fill && w > 0 && h > 0) {
    layers.push({
      kind: 'path',
      d: boxPath,
      fill: element.fill,
      transform,
      frameClip,
    })
  }

  const colors = resolveChartElementSeriesColors(element, {
    background: slide.background,
    fallbackSurface: theme.backgroundColor,
  })
  const textColor = resolveChartLabelColor(element, {
    background: slide.background,
    fallbackSurface: theme.backgroundColor,
    fontColor: theme.fontColor,
  })
  const lineColor = element.lineColor || DEFAULT_CHART_LINE_COLOR
  usedFonts.add(theme.fontName || 'Inter')

  let emitted = false
  if (w > 0 && h > 0) {
    try {
      const echarts = await ensureSvgEcharts()
      const chart = echarts.init(null, null, {
        renderer: 'svg',
        ssr: true,
        width: Math.max(1, Math.round(w)),
        height: Math.max(1, Math.round(h)),
      })
      try {
        const option = getChartOption({
          type: element.chartType,
          data: element.data,
          themeColors: expandChartThemeColors(colors),
          textColor,
          lineColor,
          lineSmooth: element.options?.lineSmooth || false,
          stack: element.options?.stack || false,
          fontSize: element.options?.fontSize,
          width: w,
          locale,
        })
        if (option) {
          const safeFonts = (value: unknown): unknown => Array.isArray(value)
            ? value.map(safeFonts)
            : value && typeof value === 'object'
              ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, k === 'fontFamily' && typeof v === 'string' ? v.replace(/"/g, "'") : safeFonts(v)]))
              : value
          chart.setOption({ ...(safeFonts(option) as Record<string, unknown>), animation: false })
          const svg = chart.renderToSVGString()
          if (svg && svg.includes('<svg')) {
            layers.push({
              kind: 'svg',
              svg,
              width: w,
              height: h,
              transform,
              clip: radius > 0
                ? { kind: 'roundRect', x: 0, y: 0, width: w, height: h, radius }
                : { kind: 'rect', x: 0, y: 0, width: w, height: h },
              frameClip,
            })
            emitted = true
          }
        }
      }
      finally {
        chart.dispose()
      }
    }
    catch {
      // Fall back to raster chart below.
    }
  }

  if (!emitted && w > 0 && h > 0 && typeof document !== 'undefined') {
    let source = getChartRaster(element, colors, textColor, lineColor, () => {})
    if (!source) {
      const jobs = collectRasterJobs(() => { getChartRaster(element, colors, textColor, lineColor, () => {}) })
      if (jobs.size) {
        await Promise.race([
          Promise.allSettled(jobs.values()),
          new Promise<void>(resolve => setTimeout(resolve, Math.min(timeoutMs, 10000))),
        ])
        source = getChartRaster(element, colors, textColor, lineColor, () => {})
      }
    }
    if (source) {
      const png = await rasterToPngBytes(source)
      if (png) {
        layers.push({
          kind: 'image',
          bytes: png.bytes,
          mime: png.mime,
          x: 0,
          y: 0,
          width: w,
          height: h,
          clip: radius > 0
            ? { kind: 'roundRect', x: 0, y: 0, width: w, height: h, radius }
            : { kind: 'rect', x: 0, y: 0, width: w, height: h },
          transform,
          frameClip,
        })
      }
    }
  }

  const stroke = toSceneStroke(element.outline)
  if (stroke && w > 0 && h > 0) {
    layers.push({
      kind: 'path',
      d: boxPath,
      stroke,
      transform,
      frameClip,
    })
  }
}

async function emitMermaidElement(
  element: PPTMermaidElement,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  usedFonts: Set<string>,
  timeoutMs: number,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const h = finiteNonNeg(element.height)
  const transform = toElementTransform({ ...element, width: w, height: h })
  usedFonts.add('Inter')
  if (typeof document !== 'undefined' && w > 0 && h > 0) {
    try {
      const { renderMermaid } = await import('@/utils/mermaid')
      const svg = await renderMermaid(element.code, `pdf-${element.id}`)
      let fallbackRaster: { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' } | undefined
      if (svg.includes('<foreignObject')) {
        let source = getMermaidRaster(element, () => {})
        if (!source) {
          const jobs = collectRasterJobs(() => { getMermaidRaster(element, () => {}) })
          if (jobs.size) {
            await Promise.race([
              Promise.allSettled(jobs.values()),
              new Promise<void>(resolve => setTimeout(resolve, Math.min(timeoutMs, 10000))),
            ])
            source = getMermaidRaster(element, () => {})
          }
        }
        if (source) {
          const png = await rasterToPngBytes(source)
          if (png) fallbackRaster = { bytes: png.bytes, mime: png.mime }
        }
      }
      layers.push({
        kind: 'svg',
        svg,
        width: w,
        height: h,
        transform,
        clip: { kind: 'rect', x: 0, y: 0, width: w, height: h },
        frameClip,
        fallbackRaster,
      })
      return
    }
    catch {
      // Fall through to raster fallback.
    }
  }
}

function scaleHtmlFontSizes(html: string, scale: number): string {
  if (!(scale > 0 && scale < 0.999) || !html) return html
  return html.replace(
    /(font-size\s*:\s*)([0-9]+(?:\.[0-9]+)?)(px|pt)\b/gi,
    (_m, prefix: string, num: string, unit: string) => {
      const parsed = parseFloat(num)
      if (!Number.isFinite(parsed) || parsed <= 0) return _m
      const scaled = Math.max(5, Math.round(parsed * scale * 100) / 100)
      return `${prefix}${scaled}${unit}`
    },
  )
}

async function emitTableElement(
  element: PPTTableElement,
  theme: SlideTheme,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  usedFonts: Set<string>,
  timeoutMs: number,
  pageHeight?: number,
): Promise<void> {
  const rows = Array.isArray(element.data) ? element.data.length : 0
  if (!rows) return
  const tableTop = finiteOrZero(element.top)
  const tableW = finiteNonNeg(element.width)
  const tableH = finiteNonNeg(element.height)
  const cellMinHeight = finiteNonNeg(element.cellMinHeight)
  const rawColWidths = Array.isArray(element.colWidths) ? element.colWidths : []
  const cols = Math.max(rawColWidths.length, ...element.data.map(row => (Array.isArray(row) ? row.length : 0)))
  if (!cols) return
  const sanitizedFractions = rawColWidths.length
    ? rawColWidths.map(v => finiteNonNeg(v))
    : Array.from({ length: cols }, () => 1 / cols)
  const rawTotal = sanitizedFractions.reduce((sum, v) => sum + v, 0)
  const fractions = rawTotal > 0 ? sanitizedFractions : Array.from({ length: cols }, () => 1 / cols)
  const total = fractions.reduce((sum, v) => sum + v, 0) || 1
  const widths = fractions.map(v => (tableW * v) / total)
  const baseRowH = Math.max(cellMinHeight, tableH / rows)
  const rawMinTableH = Math.max(tableH, rows * cellMinHeight)
  const cellInset: [number, number, number, number] = [10, 14, 10, 14]

  interface PreparedTableCell {
    row: number
    col: number
    rowSpan: number
    colSpan: number
    x: number
    width: number
    fill: string | null
    html: string
    fontFamily: string
    color: string
    defaultSize: number
    vAlign: 'top' | 'middle' | 'bottom'
    align: 'left' | 'center' | 'right' | 'justify'
    cell: PPTTableElement['data'][number][number]
  }

  const occupied = new Set<string>()
  const prepared: PreparedTableCell[] = []

  // Pass 1: resolve fills, contrast-safe colors, and cell metadata.
  for (let row = 0; row < rows; row++) {
    let x = 0
    for (let col = 0; col < cols; col++) {
      const cellWidth = widths[col] ?? tableW / cols
      if (occupied.has(`${row}:${col}`)) {
        x += cellWidth
        continue
      }
      const cell = element.data[row]?.[col]
      if (!cell) {
        x += cellWidth
        continue
      }
      const colSpan = Math.max(1, Math.floor(finitePositive(cell.colspan, 1)))
      const rowSpan = Math.max(1, Math.min(rows - row, Math.floor(finitePositive(cell.rowspan, 1))))
      const width = widths.slice(col, col + colSpan).reduce((sum, v) => sum + v, 0)
      for (let rr = row; rr < row + rowSpan; rr++) {
        for (let cc = col; cc < col + colSpan; cc++) {
          if (rr !== row || cc !== col) occupied.add(`${rr}:${cc}`)
        }
      }

      let fill = resolveTableCellFill(element, row, col)
      if (!fill && element.theme) {
        const colors = getTableThemeColors(element.theme.color)
        fill = row % 2 ? colors.stripe : colors.stripeAlt
      }

      const color = resolveTableCellTextColor(element, row, col, theme.fontColor, fill)
      const effectiveStyle = cell.style ? { ...cell.style, color } : { color }
      let html = (cell.textFormat === 'html' && typeof document === 'undefined')
        ? (cell.text || '')
        : tableTextHtml(cell.text || '', effectiveStyle, color, cell.textFormat)
      if (cell.textFormat === 'html' && fill && html) {
        html = rewriteHtmlTextColors(html, c => fixColorForBackgrounds(c, [fill]))
      }

      const fontFamily = resolvePaintFontFamily(cell.style?.fontname || theme.fontName)
      const defaultSize = finitePositive(parseFloat(cell.style?.fontsize || '14'), 14)
      const vAlign = cell.style?.vAlign || 'middle'
      const align = cell.style?.align || 'left'

      prepared.push({
        row,
        col,
        rowSpan,
        colSpan,
        x,
        width,
        fill,
        html,
        fontFamily,
        color,
        defaultSize,
        vAlign,
        align,
        cell,
      })
      x += width
      col += colSpan - 1
    }
  }

  const maxAllowedTableH = pageHeight !== undefined && pageHeight > 0 && tableTop < pageHeight
    ? Math.max(1, pageHeight - 4 - tableTop)
    : Infinity

  const measureRowsAtScale = (scale: number) => {
    const isScaled = scale < 0.999
    const insetY = isScaled ? Math.max(2, Math.round(cellInset[0] * scale)) : cellInset[0]
    const insetX = isScaled ? Math.max(4, Math.round(cellInset[1] * scale)) : cellInset[1]
    const scaledInset: [number, number, number, number] = [insetY, insetX, insetY, insetX]
    const scaledPadY = insetY * 2
    const scaledLineHeight = isScaled ? Math.max(1.2, 1.45 - (1 - scale) * 0.4) : 1.45
    const scaledBaseRowH = isScaled ? Math.min(baseRowH * scale, maxAllowedTableH / rows) : baseRowH
    const heights = Array.from({ length: rows }, () => scaledBaseRowH)
    const reqHeights: number[] = []

    for (const item of prepared) {
      const scaledHtml = isScaled ? scaleHtmlFontSizes(item.html, scale) : item.html
      const scaledSize = isScaled ? Math.max(5, item.defaultSize * scale) : item.defaultSize
      const measured = layoutRichText({
        html: scaledHtml,
        x: 0,
        y: 0,
        width: item.width,
        height: 0,
        defaultFontFamily: item.fontFamily,
        defaultColor: item.color,
        defaultSize: scaledSize,
        lineHeight: scaledLineHeight,
        paragraphSpace: 0,
        inset: scaledInset,
        vAlign: 'top',
        align: item.align,
        fit: false,
      })
      const reqH = measured.totalHeight > 0 ? Math.ceil(measured.totalHeight + scaledPadY) : 0
      reqHeights.push(reqH)
      if (item.rowSpan === 1 && reqH > heights[item.row]) {
        heights[item.row] = reqH
      }
    }

    // Distribute any remaining height deficit for multi-row spanned cells across their spanned rows.
    for (let idx = 0; idx < prepared.length; idx++) {
      const item = prepared[idx]
      const reqH = reqHeights[idx]
      if (item.rowSpan <= 1 || !(reqH > 0)) continue
      let spanSum = 0
      for (let rr = item.row; rr < item.row + item.rowSpan; rr++) spanSum += heights[rr]
      if (reqH > spanSum) {
        const extra = (reqH - spanSum) / item.rowSpan
        for (let rr = item.row; rr < item.row + item.rowSpan; rr++) heights[rr] += extra
      }
    }

    const totalH = heights.reduce((sum, h) => sum + h, 0)
    return { scale, heights, totalH, inset: scaledInset, lineHeight: scaledLineHeight }
  }

  let chosen = measureRowsAtScale(1)

  // Bottom-edge shrink-to-fit cap: if row expansion pushed an on-slide table
  // beyond the bottom of the slide, gracefully scale down cell font sizes and
  // vertical padding (0.95 -> 0.55) so all rows fit inside the slide without clipping.
  if (
    pageHeight !== undefined
    && pageHeight > 0
    && tableTop < pageHeight
    && tableTop + chosen.totalH > pageHeight - 4
    && chosen.totalH > rawMinTableH + 0.5
  ) {
    const candidateScales = [0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55]
    for (const s of candidateScales) {
      const candidate = measureRowsAtScale(s)
      chosen = candidate
      if (tableTop + candidate.totalH <= pageHeight - 4) break
    }
  }

  const rowHeights = chosen.heights
  const rowOffsets: number[] = []
  let accY = 0
  for (let r = 0; r < rows; r++) {
    rowOffsets.push(accY)
    accY += rowHeights[r]
  }
  const totalTableH = chosen.scale < 0.999 ? accY : Math.max(tableH, accY)

  // Pass 2: position every cell using its final row offset, height, and scale.
  const cells: SlideSceneTableCell[] = []
  for (const item of prepared) {
    const { row, rowSpan, x, width, fill, html, fontFamily, color, defaultSize, vAlign, align, cell } = item
    const y = rowOffsets[row]
    let height = 0
    for (let rr = row; rr < row + rowSpan; rr++) height += rowHeights[rr]

    const borders: SlideSceneTableCell['borders'] = []
    const border = element.outline
    if (border) {
      const edges: Array<[number, number, number, number, number]> = [
        [finiteNonNeg(cell.style?.borderTopWidth ?? border.width ?? 0), x, y, x + width, y],
        [finiteNonNeg(cell.style?.borderRightWidth ?? border.width ?? 0), x + width, y, x + width, y + height],
        [finiteNonNeg(cell.style?.borderBottomWidth ?? border.width ?? 0), x, y + height, x + width, y + height],
        [finiteNonNeg(cell.style?.borderLeftWidth ?? border.width ?? 0), x, y, x, y + height],
      ]
      for (const [edgeWidth, x1, y1, x2, y2] of edges) {
        if (!(edgeWidth > 0)) continue
        borders.push({
          x1,
          y1,
          x2,
          y2,
          stroke: {
            color: border.color || '#18181b',
            width: edgeWidth,
            dash: outlineDashArray(border.style, edgeWidth),
            lineCap: 'butt',
            lineJoin: 'miter',
          },
        })
      }
    }

    const finalHtml = chosen.scale < 0.999 ? scaleHtmlFontSizes(html, chosen.scale) : html
    const finalDefaultSize = chosen.scale < 0.999 ? Math.max(5, defaultSize * chosen.scale) : defaultSize
    const layout = layoutRichText({
      html: finalHtml,
      x,
      y,
      width,
      height,
      defaultFontFamily: fontFamily,
      defaultColor: color,
      defaultSize: finalDefaultSize,
      lineHeight: chosen.lineHeight,
      paragraphSpace: 0,
      inset: chosen.inset,
      vAlign,
      align,
      fit: false,
    })
    const { runs, mathItems: positionedMath } = collectLayoutRunsAndMath(layout, usedFonts)
    const mathItems: SlideSceneMathLayer[] = []
    for (const m of positionedMath) {
      mathItems.push(await resolveInlineMathLayer(m, undefined, undefined, undefined, timeoutMs))
    }

    cells.push({ x, y, width, height, fill, borders, runs, mathItems })
  }

  layers.push({
    kind: 'table',
    cells,
    transform: toElementTransform({ ...element, width: tableW, height: totalTableH }),
    frameClip,
  })
}

async function emitImageElement(
  element: PPTImageElement,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  links: SlideSceneLink[],
  options: BuildSlideSceneOptions,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const h = finiteNonNeg(element.height)
  const transform = toElementTransform({ ...element, width: w, height: h })
  const clip = buildImageClip(element, w, h)
  const stroke = toSceneStroke(element.outline)
  const opacity = sanitizeOpacity(imageOpacity(element.filters))
  const link = resolveElementLink(element.link, { x: transform.x, y: transform.y, width: w, height: h }, options.slideIndexById)
  if (link) links.push(link)

  const cornerRadius = finiteNonNeg(imageCornerRadius({ ...element, width: w, height: h }))
  const slotStatus = element.mediaState?.status
  if (slotStatus === 'pending' || slotStatus === 'error' || !element.src) {
    layers.push({
      kind: 'path',
      d: roundedRectOutlinePath(w, h, cornerRadius),
      fill: slotStatus === 'error' ? '#fdf2f4' : '#eef2f6',
      stroke: stroke ?? { color: slotStatus === 'error' ? 'rgba(225,29,72,0.28)' : 'rgba(100,116,139,0.24)', width: 1 },
      opacity,
      transform,
      frameClip,
    })
    return
  }

  const loaded = await loadMedia(element.src, options)
  if (!loaded) {
    layers.push({
      kind: 'path',
      d: roundedRectOutlinePath(w, h, cornerRadius),
      fill: '#eef2f6',
      stroke: stroke ?? { color: 'rgba(100,116,139,0.24)', width: 1 },
      opacity,
      transform,
      frameClip,
    })
    return
  }

  const [[sx, sy], [ex, ey]] = normalizeImageClipRange(element.clip?.range)
  const spanX = Math.max(0.001, ex - sx)
  const spanY = Math.max(0.001, ey - sy)
  const destW = (w * 100) / spanX
  const destH = (h * 100) / spanY
  const destX = (-destW * sx) / 100
  const destY = (-destH * sy) / 100

  if (loaded.kind === 'svg' && !hasNonOpacityImageFilters(element) && !element.colorMask && !element.clip) {
    layers.push({
      kind: 'svg',
      svg: loaded.svg,
      width: w,
      height: h,
      opacity,
      transform,
      clip,
      frameClip,
      link,
    })
    if (stroke) {
      const outlinePath = clip.kind === 'path' && clip.d
        ? clip.d
        : clip.kind === 'ellipse'
          ? `M ${w / 2} 0 A ${w / 2} ${h / 2} 0 1 0 ${w / 2} ${h} A ${w / 2} ${h / 2} 0 1 0 ${w / 2} 0 Z`
          : roundedRectOutlinePath(w, h, clip.radius || 0)
      layers.push({ kind: 'path', d: outlinePath, stroke, opacity, transform, frameClip })
    }
    return
  }

  let raster: SlideSceneRasterImage | null = loaded.kind === 'raster' ? loaded.image : null
  if (loaded.kind === 'svg' && typeof document !== 'undefined') {
    const svgBytes = new TextEncoder().encode(loaded.svg)
    raster = await decodeImageBytesInBrowser(svgBytes, 'image/svg+xml')
  }
  else if (raster && hasNonOpacityImageFilters(element) && typeof document !== 'undefined') {
    const filterCss = Object.entries(element.filters || {})
      .filter(([k, v]) => k !== 'opacity' && v)
      .map(([k, v]) => `${k}(${v})`)
      .join(' ')
    const filtered = await decodeImageBytesInBrowser(raster.bytes, raster.mime, filterCss)
    if (filtered) raster = filtered
  }

  if (!raster) return

  layers.push({
    kind: 'image',
    bytes: raster.bytes.slice(),
    mime: raster.mime,
    x: destX,
    y: destY,
    width: destW,
    height: destH,
    clip,
    outline: stroke,
    colorMask: element.colorMask,
    opacity,
    transform,
    frameClip,
    link,
  })
}

async function emitMediaElement(
  element: PPTVideoElement | PPTAudioElement,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  options: BuildSlideSceneOptions,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const h = finiteNonNeg(element.height)
  const transform = toElementTransform({ ...element, width: w, height: h })
  const loaded = element.poster ? await loadMedia(element.poster, options) : null
  if (loaded?.kind === 'raster') {
    const iw = Math.max(1, finitePositive(loaded.image.naturalWidth, 1))
    const ih = Math.max(1, finitePositive(loaded.image.naturalHeight, 1))
    const scale = Math.max(w / iw, h / ih)
    const dw = iw * scale
    const dh = ih * scale
    layers.push({
      kind: 'image',
      bytes: loaded.image.bytes.slice(),
      mime: loaded.image.mime,
      x: (w - dw) / 2,
      y: (h - dh) / 2,
      width: dw,
      height: dh,
      clip: { kind: 'rect', x: 0, y: 0, width: w, height: h },
      transform,
      frameClip,
    })
  }
  else {
    layers.push({
      kind: 'path',
      d: roundedRectOutlinePath(w, h, 0),
      fill: element.type === 'audio' ? element.color || '#71717a' : '#18181b',
      transform,
      frameClip,
    })
  }
  const r = Math.max(8, Math.min(w, h) * 0.11)
  const cx = w / 2
  const cy = h / 2
  layers.push({
    kind: 'path',
    d: `M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z`,
    fill: 'rgba(0,0,0,0.58)',
    transform,
    frameClip,
  })
  layers.push({
    kind: 'path',
    d: `M ${cx - r * 0.25} ${cy - r * 0.48} L ${cx + r * 0.55} ${cy} L ${cx - r * 0.25} ${cy + r * 0.48} Z`,
    fill: '#ffffff',
    transform,
    frameClip,
  })
}

async function emitTextElement(
  element: PPTTextElement,
  slide: Slide,
  theme: SlideTheme,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  links: SlideSceneLink[],
  usedFonts: Set<string>,
  options: BuildSlideSceneOptions,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const rawHeight = finiteNonNeg(element.height)
  const opacity = sanitizeOpacity(element.opacity)
  const inset = normalizeTextInset(element.inset)
  const stroke = toSceneStroke(element.outline)

  const showPrompt = !!options.showPlaceholders && isUnfilledPlaceholder(element)
  const painted = showPrompt
    ? undefined
    : resolveLiveTextPaint(element.defaultColor || theme.fontColor, element.content, {
        element,
        elements: slide.elements,
        fill: element.fill,
        background: slide.background,
        fallbackSurface: theme.backgroundColor,
        themeFontColor: theme.fontColor,
      })
  const html = showPrompt
    ? placeholderPromptHtml(element, resolvePlaceholderColor({
        author: element.placeholderColor,
        surfaces: resolveElementSurfaces({
          fill: element.fill,
          background: slide.background,
          fallbackSurface: theme.backgroundColor,
        }),
      }))
    : painted!.html

  const layoutSpec = resolveTextBoxLayout(element, slide.type)
  const effectiveVAlign = layoutSpec.flexCenterInLayoutBox
    ? 'middle'
    : (layoutSpec.fixedHeight || layoutSpec.emptyPlaceholder)
      ? layoutSpec.vAlign
      : 'top'

  // Measure rich text BEFORE building background/border/transform so auto-height
  // elements (`height <= 0`) inherit their real measured height for fills, outlines,
  // links, and rotation pivots.
  const rich = layoutRichText({
    html,
    x: 0,
    y: 0,
    width: w,
    height: rawHeight,
    defaultFontFamily: resolvePaintFontFamily(element.defaultFontName || theme.fontName),
    defaultColor: showPrompt ? (element.defaultColor || theme.fontColor) : painted!.ink,
    defaultSize: showPrompt
      ? placeholderPromptSizeOf(element)
      : element.placeholder ? placeholderTypedSizeOf(element) : undefined,
    defaultWeight: element.placeholder && !showPrompt ? placeholderWeightOf(element, false) : undefined,
    defaultItalic: element.placeholder && !showPrompt ? !!element.placeholderItalic : undefined,
    lineHeight: element.lineHeight,
    letterSpacing: element.wordSpace,
    paragraphSpace: element.paragraphSpace,
    inset,
    vAlign: effectiveVAlign,
    align: element.placeholder ? placeholderAlignOf(element) : undefined,
    fit: elementLocksTextBox(element),
    minFontSize: element.minFontSize,
    vertical: element.vertical,
  })

  const effectiveHeight = rawHeight > 0
    ? rawHeight
    : (rich.totalHeight > 0 ? rich.totalHeight + inset[0] + inset[2] : 0)
  const transform = toElementTransform({ ...element, width: w, height: effectiveHeight })
  const radius = resolveOutlineRadiusPx(element.outline?.radius, w, effectiveHeight)
  const boxPath = roundedRectOutlinePath(w, effectiveHeight, radius)

  if (element.fill || stroke) {
    layers.push({
      kind: 'path',
      d: boxPath,
      fill: element.fill || undefined,
      stroke,
      opacity,
      transform,
      frameClip,
    })
  }

  const link = resolveElementLink(element.link, { x: transform.x, y: transform.y, width: w, height: effectiveHeight }, options.slideIndexById)
  if (link) links.push(link)

  const degenerateFixedBox = elementLocksTextBox(element)
    && rawHeight > 0
    && (w - inset[1] - inset[3] <= 2 || rawHeight - inset[0] - inset[2] <= 2)
  const textClip: SlideSceneClip | undefined = degenerateFixedBox
    ? { kind: 'rect', x: 0, y: 0, width: w, height: effectiveHeight }
    : undefined

  const { runs, mathItems } = collectLayoutRunsAndMath(rich, usedFonts)
  if (runs.length) {
    layers.push({
      kind: 'text',
      runs,
      opacity,
      transform,
      vertical: rich.vertical || undefined,
      verticalOrigin: rich.verticalOrigin,
      clip: textClip,
      frameClip,
    })
  }
  for (const m of mathItems) {
    layers.push(await resolveInlineMathLayer(m, transform, opacity, frameClip, options.timeoutMs ?? 15000))
  }
}

async function emitShapeElement(
  element: PPTShapeElement,
  slide: Slide,
  theme: SlideTheme,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  links: SlideSceneLink[],
  usedFonts: Set<string>,
  options: BuildSlideSceneOptions,
): Promise<void> {
  const w = finiteNonNeg(element.width)
  const h = finiteNonNeg(element.height)
  const transform = toElementTransform({ ...element, width: w, height: h })
  const opacity = sanitizeOpacity(element.opacity)
  const rawVb = Array.isArray(element.viewBox) ? element.viewBox : undefined
  const vw = rawVb && typeof rawVb[0] === 'number' && Number.isFinite(rawVb[0]) && rawVb[0] > 0 ? rawVb[0] : w
  const vh = rawVb && typeof rawVb[1] === 'number' && Number.isFinite(rawVb[1]) && rawVb[1] > 0 ? rawVb[1] : h
  const scaleX = vw > 0 ? w / vw : 1
  const scaleY = vh > 0 ? h / vh : 1
  const pathData = resolveShapePaintPath({ ...element, width: w, height: h, viewBox: [vw, vh] })
  const stroke = toSceneStroke(element.outline)

  let patternImage: (SlideSceneRasterImage & { width: number; height: number }) | undefined
  if (element.pattern) {
    const loaded = await loadMedia(element.pattern, options)
    if (loaded?.kind === 'raster') {
      patternImage = {
        ...loaded.image,
        bytes: loaded.image.bytes.slice(),
        width: w,
        height: h,
      }
    }
  }

  layers.push({
    kind: 'path',
    d: pathData,
    scaleX,
    scaleY,
    fill: !element.gradient && !patternImage && element.fill && element.fill !== 'transparent' ? element.fill : undefined,
    fillRule: 'evenodd',
    gradient: element.gradient ? toSceneGradient(element.gradient, w, h) : undefined,
    patternImage,
    stroke,
    opacity,
    transform,
    frameClip,
  })

  const link = resolveElementLink(element.link, { x: transform.x, y: transform.y, width: w, height: h }, options.slideIndexById)
  if (link) links.push(link)

  if (element.text?.content) {
    const painted = resolveLiveTextPaint(element.text.defaultColor || theme.fontColor, element.text.content, {
      element,
      elements: slide.elements,
      fill: element.fill,
      background: slide.background,
      fallbackSurface: theme.backgroundColor,
      themeFontColor: theme.fontColor,
    })
    const rich = layoutRichText({
      html: painted.html,
      x: 0,
      y: 0,
      width: w,
      height: h,
      defaultFontFamily: resolvePaintFontFamily(element.text.defaultFontName || theme.fontName),
      defaultColor: painted.ink,
      lineHeight: element.text.lineHeight,
      letterSpacing: element.text.wordSpace,
      paragraphSpace: element.text.paragraphSpace,
      inset: normalizeTextInset(element.text.inset),
      vAlign: element.text.align,
      fit: element.text.fixedHeight !== false,
      minFontSize: element.text.minFontSize,
    })
    const { runs, mathItems } = collectLayoutRunsAndMath(rich, usedFonts)
    if (runs.length) {
      layers.push({
        kind: 'text',
        runs,
        opacity,
        transform,
        frameClip,
      })
    }
    for (const m of mathItems) {
      layers.push(await resolveInlineMathLayer(m, transform, opacity, frameClip, options.timeoutMs ?? 15000))
    }
  }
}

function sanitizeLinePoint(pt: unknown): [number, number] {
  if (Array.isArray(pt) && pt.length >= 2) {
    return [finiteOrZero(pt[0]), finiteOrZero(pt[1])]
  }
  return [0, 0]
}

function emitLineElement(
  element: PPTLineElement,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
): void {
  const transform: SlideSceneTransform = {
    x: finiteOrZero(element.left),
    y: finiteOrZero(element.top),
    width: 0,
    height: 0,
  }
  const strokeWidth = Math.max(0.5, finitePositive(element.width, 1))
  const safeStart = sanitizeLinePoint(element.start)
  const safeEnd = sanitizeLinePoint(element.end)
  const safeElement: PPTLineElement = {
    ...element,
    start: safeStart,
    end: safeEnd,
    broken: element.broken ? sanitizeLinePoint(element.broken) : undefined,
    broken2: element.broken2 ? sanitizeLinePoint(element.broken2) : undefined,
    curve: element.curve ? sanitizeLinePoint(element.curve) : undefined,
    cubic: element.cubic ? [sanitizeLinePoint(element.cubic[0]), sanitizeLinePoint(element.cubic[1])] : undefined,
  }
  layers.push({
    kind: 'path',
    d: getLineElementRenderPath(safeElement),
    stroke: {
      color: element.color || '#18181b',
      width: strokeWidth,
      dash: lineDashArray(element.style || 'solid', strokeWidth),
      lineCap: 'butt',
      lineJoin: 'miter',
    },
    transform,
    frameClip,
  })
  const [afterStart, beforeEnd] = lineAdjacentPoints(safeElement)
  const points = Array.isArray(element.points) ? element.points : ['', ''] as const
  const startCap = buildLineMarkerPath(points[0] || '', safeStart, afterStart, strokeWidth)
  if (startCap) {
    layers.push({ kind: 'path', d: startCap, fill: element.color || '#18181b', transform, frameClip })
  }
  const endCap = buildLineMarkerPath(points[1] || '', safeEnd, beforeEnd, strokeWidth)
  if (endCap) {
    layers.push({ kind: 'path', d: endCap, fill: element.color || '#18181b', transform, frameClip })
  }
}

/** Build a single structured-cloneable `SlideScenePage` for one slide. */
export async function buildSlideScenePage(
  deck: SlideSceneDeckInput,
  slideIndex: number,
  options: BuildSlideSceneOptions = {},
): Promise<{ page: SlideScenePage; usedFonts: string[] }> {
  const slide = deck.slides[slideIndex]
  if (!slide) throw new Error(`Slide index ${slideIndex} out of range`)
  const viewportSize = finitePositive(deck.viewportSize, 1000)
  const viewportRatio = finitePositive(deck.viewportRatio, 0.5625)
  const widthPx = Math.max(1, viewportSize)
  const heightPx = Math.max(1, viewportSize * viewportRatio)
  const widthPt = finitePositive(deck.viewportWidthInches, 10) * 72
  const heightPt = widthPt * viewportRatio
  const timeoutMs = options.timeoutMs ?? 15000

  if (typeof document !== 'undefined' && deckHasMath([slide])) {
    await ensureMathliveReady().catch(() => undefined)
    await ensureMathFontsLoaded().catch(() => undefined)
  }

  const usedFonts = new Set<string>()
  if (deck.theme.fontName) usedFonts.add(deck.theme.fontName)
  if (deck.theme.headingFontName) usedFonts.add(deck.theme.headingFontName)

  const layers: SlideSceneLayer[] = []
  const links: SlideSceneLink[] = []
  const darkSurface = preferredInk(resolveSlideSurfaceColors(slide.background, deck.theme.backgroundColor)) === '#ffffff'

  if (!options.transparentBackground) {
    const bg = slide.background
    if (!bg) {
      layers.push({ kind: 'background', color: deck.theme.backgroundColor || '#ffffff' })
    }
    else if (bg.type === 'gradient' && bg.gradient) {
      layers.push({
        kind: 'background',
        color: bg.color || deck.theme.backgroundColor || '#ffffff',
        gradient: toSceneGradient(bg.gradient, widthPx, heightPx),
      })
    }
    else if (bg.type === 'image' && bg.image?.src) {
      const loaded = await loadMedia(bg.image.src, options)
      layers.push({
        kind: 'background',
        color: bg.color || deck.theme.backgroundColor || '#ffffff',
        image: loaded?.kind === 'raster'
          ? { ...loaded.image, bytes: loaded.image.bytes.slice(), size: bg.image.size || 'cover' }
          : undefined,
      })
    }
    else {
      layers.push({ kind: 'background', color: bg.color || deck.theme.backgroundColor || '#ffffff' })
    }
  }

  const slideIndexById = options.slideIndexById ?? new Map(deck.slides.map((s, idx) => [s.id, idx]))
  const optsWithIndex: BuildSlideSceneOptions = { ...options, slideIndexById }

  for (const element of slide.elements) {
    const clipPoly = frameClipPolygon(element, slide.elements)
    if (clipPoly && !clipPoly.length) continue
    const frameClip = clipPoly?.length && clipPoly.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))
      ? clipPoly.map(p => ({ x: p.x, y: p.y }))
      : undefined

    switch (element.type) {
      case 'text':
        await emitTextElement(element, slide, deck.theme, frameClip, layers, links, usedFonts, optsWithIndex)
        break
      case 'shape':
        await emitShapeElement(element, slide, deck.theme, frameClip, layers, links, usedFonts, optsWithIndex)
        break
      case 'line':
        emitLineElement(element, frameClip, layers)
        break
      case 'table':
        await emitTableElement(element, deck.theme, frameClip, layers, usedFonts, timeoutMs, heightPx)
        break
      case 'code':
        await emitCodeElement(element, frameClip, layers, usedFonts)
        break
      case 'image':
        await emitImageElement(element, frameClip, layers, links, optsWithIndex)
        break
      case 'chart':
        await emitChartElement(element, slide, deck.theme, frameClip, layers, usedFonts, timeoutMs, options.locale)
        break
      case 'mermaid':
        await emitMermaidElement(element, frameClip, layers, usedFonts, timeoutMs)
        break
      case 'latex':
        await emitLatexElement(element, frameClip, layers, timeoutMs)
        break
      case 'video':
      case 'audio':
        await emitMediaElement(element, frameClip, layers, optsWithIndex)
        break
    }
  }

  // Ensure Carlito/default font is always registered for fallback glyphs (e.g. bullets/math symbols).
  usedFonts.add('Carlito')

  return {
    page: {
      slideId: slide.id,
      slideIndex,
      widthPx,
      heightPx,
      widthPt,
      heightPt,
      darkSurface,
      layers,
      links,
    },
    usedFonts: [...usedFonts],
  }
}

/** Build the full `SlideSceneDocument` for a deck. */
export async function buildSlideScene(
  deck: SlideSceneDeckInput,
  options: BuildSlideSceneOptions = {},
): Promise<SlideSceneDocument> {
  const imageCache = options.imageCache ?? new Map<string, LoadedMedia | null>()
  const slideIndexById = new Map(deck.slides.map((s, idx) => [s.id, idx]))
  const pages: SlideScenePage[] = []
  const allFonts = new Set<string>(['Carlito'])
  for (let i = 0; i < deck.slides.length; i++) {
    const { page, usedFonts } = await buildSlideScenePage(deck, i, { ...options, imageCache, slideIndexById })
    pages.push(page)
    for (const f of usedFonts) allFonts.add(f)
  }
  return {
    title: deck.title || 'Presentation',
    pages,
    usedFonts: [...allFonts],
  }
}

/** Collect unique underlying ArrayBuffers from a SlideScenePage for postMessage transfer. */
export function collectSceneTransferables(page: SlideScenePage): Transferable[] {
  const buffers = new Set<ArrayBuffer>()
  const add = (bytes?: Uint8Array) => {
    if (bytes && bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
      buffers.add(bytes.buffer)
    }
  }
  for (const layer of page.layers) {
    if (layer.kind === 'background') add(layer.image?.bytes)
    else if (layer.kind === 'path') add(layer.patternImage?.bytes)
    else if (layer.kind === 'image') add(layer.bytes)
    else if (layer.kind === 'svg') add(layer.fallbackRaster?.bytes)
    else if (layer.kind === 'math') add(layer.raster?.bytes)
    else if (layer.kind === 'table') {
      for (const cell of layer.cells) {
        for (const m of cell.mathItems) add(m.raster?.bytes)
      }
    }
  }
  return [...buffers]
}

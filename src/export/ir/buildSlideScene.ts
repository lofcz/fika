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
import { elementLocksTextBox, resolveTextBoxLayout } from '@/utils/placeholderLayout'
import { isUnfilledPlaceholder, placeholderAlignOf, placeholderPromptHtml } from '@/utils/placeholderPaint'
import { DEFAULT_TEXT_FONT_SIZE, resolvePaintFontFamily } from '@/utils/textFit'
import {
  preferredInk,
  resolveChartElementSeriesColors,
  resolveChartLabelColor,
  resolveElementSurfaces,
  resolveLiveTextPaint,
  resolvePlaceholderColor,
  resolveSlideSurfaceColors,
  resolveTableCellFill,
} from '@/utils/textContrast'
import { latexFallbackText } from '@/utils/inlineMathBox'
import { deckHasMath, ensureMathliveReady } from '@/utils/math'
import { ensureHfmath } from '@/utils/hfmathLazy'
import { highlightCodeTokens } from '@/utils/codeHighlight'
import { hexForPptx, mixHex } from '@/utils/codePptxExport'
import { layoutRichText, type RichTextLayoutResult, type RichTextPositionedMath } from '@/paint/textPainter'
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

function toSceneGradient(gradient: Gradient, width: number, height: number): SlideSceneGradient {
  return {
    type: gradient.type,
    rotate: gradient.rotate || 0,
    stops: gradient.colors.length ? gradient.colors.map(s => ({ pos: s.pos, color: s.color })) : [{ pos: 0, color: '#ffffff' }],
    width,
    height,
  }
}

function toSceneStroke(outline?: PPTElementOutline): SlideSceneStroke | undefined {
  if (!outline?.width || outline.width <= 0) return undefined
  return {
    color: outline.color || '#18181b',
    width: outline.width,
    dash: outlineDashArray(outline.style, outline.width),
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 8,
  }
}

function toElementTransform(
  el: { left: number; top: number; width: number; height: number; rotate?: number; flipH?: boolean; flipV?: boolean },
): SlideSceneTransform {
  return {
    x: el.left,
    y: el.top,
    width: el.width,
    height: el.height,
    ...(el.rotate ? { rotate: el.rotate } : {}),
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
  if (link.type === 'slide') {
    const idx = slideIndexById?.get(link.target)
    return { type: 'slide', target: link.target, slideIndex: idx, ...rect }
  }
  return { type: 'web', target: link.target, ...rect }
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

function buildImageClip(element: PPTImageElement): SlideSceneClip {
  const configured = CLIPPATHS[element.clip?.shape || 'rect'] || CLIPPATHS.rect
  if (configured.type === ClipPathTypes.ELLIPSE) {
    return { kind: 'ellipse', x: 0, y: 0, width: element.width, height: element.height }
  }
  if (configured.type === ClipPathTypes.POLYGON && configured.createPath) {
    return { kind: 'path', d: configured.createPath(element.width, element.height) }
  }
  const radius = imageCornerRadius(element)
  if (radius > 0) {
    return { kind: 'roundRect', x: 0, y: 0, width: element.width, height: element.height, radius }
  }
  return { kind: 'rect', x: 0, y: 0, width: element.width, height: element.height }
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
  if (!raster) {
    try {
      const Hfmath = await ensureHfmath()
      const eq = new Hfmath(item.latex)
      const d = eq.pathd({})
      const box = eq.box({})
      if (d && box.w > 0 && box.h > 0) {
        path = d
        viewBox = [box.x + box.w + 16, box.y + box.h + 16]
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
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    fallbackText,
    fontSize: item.fontSize,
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
  const transform = toElementTransform(element)
  const fallbackText = latexFallbackText(element.latex) || element.latex
  const fontSize = Math.max(10, Math.min(36, element.height * 0.55))

  if (typeof document !== 'undefined' && element.latex) {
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
          const rw = cssW > 0 ? cssW : png.naturalWidth
          const rh = cssH > 0 ? cssH : png.naturalHeight
          const scale = Math.min(element.width / rw, element.height / rh, 1)
          const dw = rw * scale
          const dh = rh * scale
          layers.push({
            kind: 'math',
            latex: element.latex,
            color: element.color,
            raster: png,
            x: (element.width - dw) / 2,
            y: (element.height - dh) / 2,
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

  let path = element.path || ''
  let viewBox = element.viewBox
  let strokeWidth = element.strokeWidth || 0
  if (!path && element.latex) {
    try {
      const Hfmath = await ensureHfmath()
      const eq = new Hfmath(element.latex)
      const d = eq.pathd({})
      const box = eq.box({})
      if (d && box.w > 0 && box.h > 0) {
        path = d
        viewBox = [box.x + box.w + 16, box.y + box.h + 16]
        strokeWidth = element.strokeWidth || 2
      }
    }
    catch {
      // Keep fallbackText only.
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
    width: element.width,
    height: element.height,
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
  const fontSize = Math.max(6, element.fontSize || 14)
  const lineH = fontSize * CODE_LINE_HEIGHT
  const charW = fontSize * 0.6
  const gutterDigits = String(Math.max(1, lines.length)).length
  const runs: SlideSceneTextRun[] = []

  for (let i = 0; i < lines.length; i++) {
    const lineTop = CODE_PAD_Y + i * lineH
    if (lineTop > element.height) break
    const baseline = lineTop + fontSize * 0.8 + (lineH - fontSize) / 2
    let x = CODE_PAD_X
    if (element.showLineNumbers) {
      const numText = `${String(i + 1).padStart(gutterDigits, ' ')}  `
      const w = numText.length * charW
      runs.push({
        text: numText,
        x,
        baseline,
        width: w,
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
      x += w
    }
    for (const token of lines[i]) {
      const content = token.content
      if (!content) continue
      const w = content.length * charW
      runs.push({
        text: content,
        x,
        baseline,
        width: w,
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
      x += w
    }
  }

  layers.push({
    kind: 'code',
    width: element.width,
    height: element.height,
    radius: Math.min(CODE_CORNER_PX, element.width / 2, element.height / 2),
    bgColor: bgHex,
    runs,
    transform: toElementTransform(element),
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
  const transform = toElementTransform(element)
  const radius = resolveOutlineRadiusPx(element.outline?.radius, element.width, element.height)
  const boxPath = roundedRectOutlinePath(element.width, element.height, radius)
  if (element.fill) {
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
  try {
    const echarts = await ensureSvgEcharts()
    const chart = echarts.init(null, null, {
      renderer: 'svg',
      ssr: true,
      width: Math.max(1, Math.round(element.width)),
      height: Math.max(1, Math.round(element.height)),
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
        width: element.width,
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
            width: element.width,
            height: element.height,
            transform,
            clip: radius > 0
              ? { kind: 'roundRect', x: 0, y: 0, width: element.width, height: element.height, radius }
              : { kind: 'rect', x: 0, y: 0, width: element.width, height: element.height },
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

  if (!emitted && typeof document !== 'undefined') {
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
          width: element.width,
          height: element.height,
          clip: radius > 0
            ? { kind: 'roundRect', x: 0, y: 0, width: element.width, height: element.height, radius }
            : { kind: 'rect', x: 0, y: 0, width: element.width, height: element.height },
          transform,
          frameClip,
        })
      }
    }
  }

  const stroke = toSceneStroke(element.outline)
  if (stroke) {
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
  const transform = toElementTransform(element)
  usedFonts.add('Inter')
  if (typeof document !== 'undefined') {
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
        width: element.width,
        height: element.height,
        transform,
        clip: { kind: 'rect', x: 0, y: 0, width: element.width, height: element.height },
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

async function emitTableElement(
  element: PPTTableElement,
  theme: SlideTheme,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
  usedFonts: Set<string>,
  timeoutMs: number,
): Promise<void> {
  const rows = element.data.length
  if (!rows) return
  const cols = Math.max(element.colWidths.length, ...element.data.map(row => row.length))
  const fractions = element.colWidths.length
    ? element.colWidths
    : Array.from({ length: cols }, () => 1 / Math.max(1, cols))
  const total = fractions.reduce((sum, v) => sum + v, 0) || 1
  const widths = fractions.map(v => (element.width * v) / total)
  const rowHeight = Math.max(element.cellMinHeight, element.height / rows)
  const occupied = new Set<string>()
  const cells: SlideSceneTableCell[] = []

  for (let row = 0; row < rows; row++) {
    let x = 0
    for (let col = 0; col < cols; col++) {
      const cellWidth = widths[col] || element.width / cols
      if (occupied.has(`${row}:${col}`)) {
        x += cellWidth
        continue
      }
      const cell = element.data[row]?.[col]
      if (!cell) {
        x += cellWidth
        continue
      }
      const colSpan = Math.max(1, cell.colspan || 1)
      const rowSpan = Math.max(1, cell.rowspan || 1)
      const width = widths.slice(col, col + colSpan).reduce((sum, v) => sum + v, 0)
      const height = rowHeight * rowSpan
      const y = row * rowHeight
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

      const borders: SlideSceneTableCell['borders'] = []
      const border = element.outline
      if (border) {
        const edges: Array<[number, number, number, number, number]> = [
          [cell.style?.borderTopWidth ?? border.width ?? 0, x, y, x + width, y],
          [cell.style?.borderRightWidth ?? border.width ?? 0, x + width, y, x + width, y + height],
          [cell.style?.borderBottomWidth ?? border.width ?? 0, x, y + height, x + width, y + height],
          [cell.style?.borderLeftWidth ?? border.width ?? 0, x, y, x, y + height],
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

      const html = (cell.textFormat === 'html' && typeof document === 'undefined')
        ? (cell.text || '')
        : tableTextHtml(cell.text || '', cell.style, theme.fontColor, cell.textFormat)
      const layout = layoutRichText({
        html,
        x,
        y,
        width,
        height,
        defaultFontFamily: resolvePaintFontFamily(cell.style?.fontname || theme.fontName),
        defaultColor: cell.style?.color || theme.fontColor,
        defaultSize: parseFloat(cell.style?.fontsize || '14') || 14,
        lineHeight: 1.45,
        paragraphSpace: 0,
        inset: [10, 14, 10, 14],
        vAlign: cell.style?.vAlign || 'middle',
        align: cell.style?.align || 'left',
        fit: false,
      })
      const { runs, mathItems: positionedMath } = collectLayoutRunsAndMath(layout, usedFonts)
      const mathItems: SlideSceneMathLayer[] = []
      for (const m of positionedMath) {
        mathItems.push(await resolveInlineMathLayer(m, undefined, undefined, undefined, timeoutMs))
      }

      cells.push({ x, y, width, height, fill, borders, runs, mathItems })
      x += width
      col += colSpan - 1
    }
  }

  layers.push({
    kind: 'table',
    cells,
    transform: toElementTransform(element),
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
  const transform = toElementTransform(element)
  const clip = buildImageClip(element)
  const stroke = toSceneStroke(element.outline)
  const opacity = imageOpacity(element.filters)
  const link = resolveElementLink(element.link, { x: element.left, y: element.top, width: element.width, height: element.height }, options.slideIndexById)
  if (link) links.push(link)

  const slotStatus = element.mediaState?.status
  if (slotStatus === 'pending' || slotStatus === 'error' || !element.src) {
    layers.push({
      kind: 'path',
      d: roundedRectOutlinePath(element.width, element.height, imageCornerRadius(element)),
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
      d: roundedRectOutlinePath(element.width, element.height, imageCornerRadius(element)),
      fill: '#eef2f6',
      stroke: stroke ?? { color: 'rgba(100,116,139,0.24)', width: 1 },
      opacity,
      transform,
      frameClip,
    })
    return
  }

  const [[sx, sy], [ex, ey]] = element.clip?.range || [[0, 0], [100, 100]]
  const spanX = Math.max(0.001, ex - sx)
  const spanY = Math.max(0.001, ey - sy)
  const destW = (element.width * 100) / spanX
  const destH = (element.height * 100) / spanY
  const destX = (-destW * sx) / 100
  const destY = (-destH * sy) / 100

  if (loaded.kind === 'svg' && !hasNonOpacityImageFilters(element) && !element.colorMask && !element.clip) {
    layers.push({
      kind: 'svg',
      svg: loaded.svg,
      width: element.width,
      height: element.height,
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
          ? `M ${element.width / 2} 0 A ${element.width / 2} ${element.height / 2} 0 1 0 ${element.width / 2} ${element.height} A ${element.width / 2} ${element.height / 2} 0 1 0 ${element.width / 2} 0 Z`
          : roundedRectOutlinePath(element.width, element.height, clip.radius || 0)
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
  const transform = toElementTransform(element)
  const loaded = element.poster ? await loadMedia(element.poster, options) : null
  if (loaded?.kind === 'raster') {
    const iw = Math.max(1, loaded.image.naturalWidth)
    const ih = Math.max(1, loaded.image.naturalHeight)
    const scale = Math.max(element.width / iw, element.height / ih)
    const dw = iw * scale
    const dh = ih * scale
    layers.push({
      kind: 'image',
      bytes: loaded.image.bytes.slice(),
      mime: loaded.image.mime,
      x: (element.width - dw) / 2,
      y: (element.height - dh) / 2,
      width: dw,
      height: dh,
      clip: { kind: 'rect', x: 0, y: 0, width: element.width, height: element.height },
      transform,
      frameClip,
    })
  }
  else {
    layers.push({
      kind: 'path',
      d: roundedRectOutlinePath(element.width, element.height, 0),
      fill: element.type === 'audio' ? element.color || '#71717a' : '#18181b',
      transform,
      frameClip,
    })
  }
  const r = Math.max(8, Math.min(element.width, element.height) * 0.11)
  const cx = element.width / 2
  const cy = element.height / 2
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
  const transform = toElementTransform(element)
  const opacity = element.opacity ?? 1
  const radius = resolveOutlineRadiusPx(element.outline?.radius, element.width, element.height)
  const boxPath = roundedRectOutlinePath(element.width, element.height, radius)
  const stroke = toSceneStroke(element.outline)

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

  const link = resolveElementLink(element.link, { x: element.left, y: element.top, width: element.width, height: element.height }, options.slideIndexById)
  if (link) links.push(link)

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

  const rich = layoutRichText({
    html,
    x: 0,
    y: 0,
    width: element.width,
    height: element.height,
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
    inset: element.inset,
    vAlign: effectiveVAlign,
    align: element.placeholder ? placeholderAlignOf(element) : undefined,
    fit: elementLocksTextBox(element),
    minFontSize: element.minFontSize,
    vertical: element.vertical,
  })

  const { runs, mathItems } = collectLayoutRunsAndMath(rich, usedFonts)
  if (runs.length) {
    layers.push({
      kind: 'text',
      runs,
      opacity,
      transform,
      vertical: rich.vertical || undefined,
      verticalOrigin: rich.verticalOrigin,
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
  const transform = toElementTransform(element)
  const opacity = element.opacity ?? 1
  const pathData = resolveShapePaintPath(element)
  const [vw, vh] = element.viewBox || [element.width, element.height]
  const scaleX = vw ? element.width / vw : 1
  const scaleY = vh ? element.height / vh : 1
  const stroke = toSceneStroke(element.outline)

  let patternImage: (SlideSceneRasterImage & { width: number; height: number }) | undefined
  if (element.pattern) {
    const loaded = await loadMedia(element.pattern, options)
    if (loaded?.kind === 'raster') {
      patternImage = {
        ...loaded.image,
        bytes: loaded.image.bytes.slice(),
        width: element.width,
        height: element.height,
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
    gradient: element.gradient ? toSceneGradient(element.gradient, element.width, element.height) : undefined,
    patternImage,
    stroke,
    opacity,
    transform,
    frameClip,
  })

  const link = resolveElementLink(element.link, { x: element.left, y: element.top, width: element.width, height: element.height }, options.slideIndexById)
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
      width: element.width,
      height: element.height,
      defaultFontFamily: resolvePaintFontFamily(element.text.defaultFontName || theme.fontName),
      defaultColor: painted.ink,
      lineHeight: element.text.lineHeight,
      letterSpacing: element.text.wordSpace,
      paragraphSpace: element.text.paragraphSpace,
      inset: element.text.inset,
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

function emitLineElement(
  element: PPTLineElement,
  frameClip: SlideScenePoint[] | undefined,
  layers: SlideSceneLayer[],
): void {
  const transform: SlideSceneTransform = { x: element.left, y: element.top, width: 0, height: 0 }
  const strokeWidth = Math.max(0.5, element.width || 1)
  layers.push({
    kind: 'path',
    d: getLineElementRenderPath(element),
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
  const [afterStart, beforeEnd] = lineAdjacentPoints(element)
  const startCap = buildLineMarkerPath(element.points[0], element.start, afterStart, strokeWidth)
  if (startCap) {
    layers.push({ kind: 'path', d: startCap, fill: element.color || '#18181b', transform, frameClip })
  }
  const endCap = buildLineMarkerPath(element.points[1], element.end, beforeEnd, strokeWidth)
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
  const widthPx = Math.max(1, deck.viewportSize)
  const heightPx = Math.max(1, deck.viewportSize * deck.viewportRatio)
  const widthPt = (deck.viewportWidthInches ?? 10) * 72
  const heightPt = widthPt * deck.viewportRatio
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
    const frameClip = clipPoly?.length ? clipPoly.map(p => ({ x: p.x, y: p.y })) : undefined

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
        await emitTableElement(element, deck.theme, frameClip, layers, usedFonts, timeoutMs)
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

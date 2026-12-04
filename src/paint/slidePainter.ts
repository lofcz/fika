import type {
  Gradient,
  PPTChartElement,
  PPTCodeElement,
  PPTElement,
  PPTElementOutline,
  PPTImageElement,
  PPTLatexElement,
  PPTLineElement,
  PPTMermaidElement,
  PPTShapeElement,
  PPTTableElement,
  PPTTextElement,
  Slide,
  SlideTheme,
  TableCellStyle,
} from '@/types/slides'
import { frameClipPolygon } from '@/utils/nestedFrames'
import { CLIPPATHS, ClipPathTypes } from '@/configs/imageClip'
import { normalizeImageClipRange } from '@/utils/imageClip'
import { DEFAULT_CHART_LINE_COLOR } from '@/configs/chart'
import { getLineElementRenderPath, getTableThemeColors } from '@/utils/element'
import { resolveOutlineRadiusPx, resolveShapePaintPath } from '@/utils/elementOutline'
import {
  getCachedPreviewImageBitmap,
  loadPreviewImageBitmap,
} from '@/utils/imageBitmapCache'
import { elementLocksTextBox, resolveTextBoxLayout } from '@/utils/placeholderLayout'
import { resolvePaintFontFamily } from '@/utils/textFit'
import {
  resolveChartElementSeriesColors,
  resolveChartLabelColor,
  resolveElementSurfaces,
  resolveLiveTextPaint,
  resolvePlaceholderColor,
  resolveTableCellFill,
  resolveTableCellTextColor,
} from '@/utils/textContrast'
import { isUnfilledPlaceholder, placeholderAlignOf, placeholderPromptHtml } from '@/utils/placeholderPaint'
import { placeholderPromptSizeOf, placeholderTypedSizeOf, placeholderWeightOf } from '@/configs/textPresets'
import { latexFallbackText, MATH_CLASS } from '@/utils/inlineMathBox'
import { containsMath, tokenizeMath } from '@/utils/markdown'
import { escapeLatexAttr, getMathReadyVersion } from '@/utils/math'
import { SLIDE_SKELETON_BLOCKS, SLIDE_SKELETON_FILL, SLIDE_SKELETON_RADIUS } from '@/configs/slideSkeleton'
import { paintRichText } from './textPainter'
import { parseTableText, serializeTableText } from '@/utils/prosemirror/table'
import { getChartRaster, getCodeRaster, getLatexRaster, getMermaidRaster } from './rasterResources'

export type PaintSlideOptions = {
  /** Workspace-only projection. Exports and thumbnails retain page clipping. */
  workspaceBounds?: { x: number; y: number; width: number; height: number }
  slide: Slide
  theme: SlideTheme
  viewportSize: number
  viewportRatio: number
  cssWidth: number
  cssHeight?: number
  dpr?: number
  invalidate: () => void
  /** Paint unfilled placeholder prompts (layout picker cards). Slide thumbnails keep them hidden. */
  showPlaceholders?: boolean
  /** Export without the page background; element paint and contrast stay unchanged. */
  transparentBackground?: boolean
  /** Export-owned full-resolution images; thumbnails keep their lightweight cache. */
  imageBitmaps?: ReadonlyMap<string, ImageBitmap>
}

const PATH_CACHE_MAX = 1800
const basePaths = new Map<string, Path2D>()
const scaledPaths = new Map<string, Path2D>()

const rememberPath = (cache: Map<string, Path2D>, key: string, path: Path2D) => {
  cache.set(key, path)
  if (cache.size > PATH_CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest) cache.delete(oldest)
  }
  return path
}

const pathFrom = (d: string) => {
  const hit = basePaths.get(d)
  if (hit) return hit
  return rememberPath(basePaths, d, new Path2D(d))
}

const scaledPath = (d: string, width: number, height: number, viewBox: [number, number]) => {
  const key = `${width}\0${height}\0${viewBox[0]}\0${viewBox[1]}\0${d}`
  const hit = scaledPaths.get(key)
  if (hit) return hit
  const path = new Path2D()
  path.addPath(pathFrom(d), new DOMMatrix().scale(
    viewBox[0] ? width / viewBox[0] : 1,
    viewBox[1] ? height / viewBox[1] : 1,
  ))
  return rememberPath(scaledPaths, key, path)
}

const outlineDash = (outline?: PPTElementOutline) => {
  const width = outline?.width || 0
  if (outline?.style === 'dashed') return width <= 6 ? [width * 4.5, width * 2] : [width * 4, width * 1.5]
  if (outline?.style === 'dotted') return width <= 6 ? [width * 1.8, width * 1.6] : [width * 1.5, width * 1.2]
  return []
}

const roundRectPath = (width: number, height: number, radius = 0) => {
  const path = new Path2D()
  path.roundRect(0, 0, width, height, Math.max(0, Math.min(radius, width / 2, height / 2)))
  return path
}

const paintOutline = (
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  outline?: PPTElementOutline,
) => {
  if (!outline?.width) return
  ctx.save()
  ctx.strokeStyle = outline.color || '#18181b'
  ctx.lineWidth = outline.width
  ctx.setLineDash(outlineDash(outline))
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  ctx.miterLimit = 8
  ctx.stroke(path)
  ctx.restore()
}

const applyShadow = (
  ctx: CanvasRenderingContext2D,
  shadow?: { h: number; v: number; blur: number; color: string },
) => {
  if (!shadow) return
  ctx.shadowOffsetX = shadow.h
  ctx.shadowOffsetY = shadow.v
  ctx.shadowBlur = shadow.blur
  ctx.shadowColor = shadow.color
}

const withRectTransform = (
  ctx: CanvasRenderingContext2D,
  element: { left: number; top: number; width: number; height: number; rotate?: number; flipH?: boolean; flipV?: boolean },
  paint: () => void,
) => {
  ctx.save()
  ctx.translate(element.left + element.width / 2, element.top + element.height / 2)
  if (element.rotate) ctx.rotate(element.rotate * Math.PI / 180)
  ctx.scale(element.flipH ? -1 : 1, element.flipV ? -1 : 1)
  ctx.translate(-element.width / 2, -element.height / 2)
  paint()
  ctx.restore()
}

const gradientPaint = (
  ctx: CanvasRenderingContext2D,
  gradient: Gradient,
  width: number,
  height: number,
) => {
  let paint: CanvasGradient
  if (gradient.type === 'radial') {
    const cx = width * 0.28
    const cy = height * 0.22
    const radius = Math.max(
      Math.hypot(cx, cy),
      Math.hypot(width - cx, cy),
      Math.hypot(cx, height - cy),
      Math.hypot(width - cx, height - cy),
    )
    paint = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius)
  }
  else {
    const angle = (gradient.rotate || 0) * Math.PI / 180
    const dx = Math.cos(angle)
    const dy = Math.sin(angle)
    const span = Math.abs(width * dx) + Math.abs(height * dy)
    const cx = width / 2
    const cy = height / 2
    paint = ctx.createLinearGradient(
      cx - dx * span / 2,
      cy - dy * span / 2,
      cx + dx * span / 2,
      cy + dy * span / 2,
    )
  }
  const stops = gradient.colors.length ? gradient.colors : [{ pos: 0, color: '#ffffff' }]
  for (const stop of stops) paint.addColorStop(Math.max(0, Math.min(1, stop.pos / 100)), stop.color)
  return paint
}

const bitmapFor = (
  src: string,
  invalidate: () => void,
  imageBitmaps?: ReadonlyMap<string, ImageBitmap>,
  onIncomplete?: () => void,
) => {
  const full = imageBitmaps?.get(src)
  if (full) return full
  const cached = getCachedPreviewImageBitmap(src)
  if (cached) return cached
  onIncomplete?.()
  void loadPreviewImageBitmap(src).then(bitmap => {
    if (bitmap) invalidate()
  })
  return undefined
}

const drawCover = (
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource & { width: number; height: number },
  width: number,
  height: number,
  mode: 'cover' | 'contain' = 'cover',
  origin: 'center' | 'start' = 'center',
) => {
  const iw = Math.max(1, image.width)
  const ih = Math.max(1, image.height)
  const scale = mode === 'contain' ? Math.min(width / iw, height / ih) : Math.max(width / iw, height / ih)
  const dw = iw * scale
  const dh = ih * scale
  const x = origin === 'center' ? (width - dw) / 2 : 0
  const y = origin === 'center' ? (height - dh) / 2 : 0
  ctx.drawImage(image, x, y, dw, dh)
}

const paintBackground = (
  ctx: CanvasRenderingContext2D,
  slide: Slide,
  width: number,
  height: number,
  invalidate: () => void,
  imageBitmaps?: ReadonlyMap<string, ImageBitmap>,
  onIncomplete?: () => void,
) => {
  const background = slide.background
  if (!background) {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    return
  }
  if (background.type === 'solid') {
    ctx.fillStyle = background.color || '#ffffff'
    ctx.fillRect(0, 0, width, height)
    return
  }
  if (background.type === 'gradient' && background.gradient) {
    ctx.fillStyle = gradientPaint(ctx, background.gradient, width, height)
    ctx.fillRect(0, 0, width, height)
    return
  }
  ctx.fillStyle = background.color || '#ffffff'
  ctx.fillRect(0, 0, width, height)
  const source = background.image?.src
  if (!source) return
  const bitmap = bitmapFor(source, invalidate, imageBitmaps, onIncomplete)
  if (!bitmap) return
  if (background.image?.size === 'repeat') {
    const scale = Math.min(width / bitmap.width, height / bitmap.height)
    const tileW = Math.max(1, bitmap.width * scale)
    const tileH = Math.max(1, bitmap.height * scale)
    for (let y = 0; y < height; y += tileH) {
      for (let x = 0; x < width; x += tileW) ctx.drawImage(bitmap, x, y, tileW, tileH)
    }
    return
  }
  drawCover(ctx, bitmap, width, height, background.image?.size === 'contain' ? 'contain' : 'cover', 'start')
}

const clipPathForImage = (element: PPTImageElement) => {
  const configured = CLIPPATHS[element.clip?.shape || 'rect'] || CLIPPATHS.rect
  if (configured.type === ClipPathTypes.ELLIPSE) {
    const path = new Path2D()
    path.ellipse(element.width / 2, element.height / 2, element.width / 2, element.height / 2, 0, 0, Math.PI * 2)
    return path
  }
  if (configured.type === ClipPathTypes.POLYGON && configured.createPath) {
    return pathFrom(configured.createPath(element.width, element.height))
  }
  return roundRectPath(element.width, element.height, element.radius || parseFloat(configured.radius || '0'))
}

const imageFilter = (element: PPTImageElement) => {
  if (!element.filters) return 'none'
  return Object.entries(element.filters).map(([key, value]) => `${key}(${value})`).join(' ')
}

const paintImageSlotPlaceholder = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  status: 'pending' | 'error',
) => {
  const isError = status === 'error'
  ctx.fillStyle = isError ? '#fdf2f4' : '#eef2f6'
  ctx.fillRect(0, 0, width, height)

  if (!isError) {
    const sheen = ctx.createLinearGradient(0, 0, width, height)
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.42)')
    sheen.addColorStop(0.5, 'rgba(148, 163, 184, 0.08)')
    sheen.addColorStop(1, 'rgba(148, 163, 184, 0.16)')
    ctx.fillStyle = sheen
    ctx.fillRect(0, 0, width, height)
  }

  ctx.strokeStyle = isError ? 'rgba(225, 29, 72, 0.28)' : 'rgba(100, 116, 139, 0.24)'
  ctx.lineWidth = Math.max(1, Math.min(width, height) * 0.008)
  ctx.strokeRect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1))

  const minEdge = Math.min(width, height)
  if (minEdge < 20) return
  const badge = Math.max(14, Math.min(44, minEdge * 0.24))
  const cx = width / 2
  const cy = height / 2
  const half = badge / 2
  const radius = Math.max(3, badge * 0.2)

  ctx.save()
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)'
  ctx.strokeStyle = isError ? 'rgba(190, 18, 60, 0.55)' : 'rgba(71, 85, 105, 0.55)'
  ctx.lineWidth = Math.max(1.2, badge * 0.065)
  ctx.beginPath()
  ctx.roundRect(cx - half, cy - half, badge, badge, radius)
  ctx.fill()
  ctx.stroke()

  const inset = badge * 0.24
  const ix = cx - half + inset
  const iy = cy - half + inset
  const iw = badge - inset * 2
  const ih = badge - inset * 2

  ctx.beginPath()
  ctx.arc(ix + iw * 0.28, iy + ih * 0.3, Math.max(1.2, iw * 0.11), 0, Math.PI * 2)
  ctx.fillStyle = isError ? 'rgba(190, 18, 60, 0.55)' : 'rgba(71, 85, 105, 0.55)'
  ctx.fill()

  ctx.beginPath()
  ctx.moveTo(ix, iy + ih * 0.88)
  ctx.lineTo(ix + iw * 0.42, iy + ih * 0.48)
  ctx.lineTo(ix + iw * 0.66, iy + ih * 0.72)
  ctx.lineTo(ix + iw * 0.82, iy + ih * 0.56)
  ctx.lineTo(ix + iw, iy + ih * 0.88)
  ctx.stroke()

  if (isError) {
    ctx.beginPath()
    ctx.moveTo(cx - half + inset * 0.6, cy - half + inset * 0.6)
    ctx.lineTo(cx + half - inset * 0.6, cy + half - inset * 0.6)
    ctx.stroke()
  }
  ctx.restore()
}

const paintImage = (
  ctx: CanvasRenderingContext2D,
  element: PPTImageElement,
  invalidate: () => void,
  imageBitmaps?: ReadonlyMap<string, ImageBitmap>,
  onIncomplete?: () => void,
) => withRectTransform(ctx, element, () => {
  const clip = clipPathForImage(element)
  ctx.save()
  applyShadow(ctx, element.shadow)
  ctx.clip(clip)
  const slotStatus = element.mediaState?.status
  if (slotStatus === 'pending' || slotStatus === 'error' || !element.src) {
    paintImageSlotPlaceholder(ctx, element.width, element.height, slotStatus === 'error' ? 'error' : 'pending')
  }
  else {
    const bitmap = bitmapFor(element.src, invalidate, imageBitmaps, onIncomplete)
    if (bitmap) {
      ctx.filter = imageFilter(element)
      if (element.clip) {
        const [start, end] = normalizeImageClipRange(element.clip.range)
        const sx = bitmap.width * start[0] / 100
        const sy = bitmap.height * start[1] / 100
        const sw = bitmap.width * (end[0] - start[0]) / 100
        const sh = bitmap.height * (end[1] - start[1]) / 100
        ctx.drawImage(bitmap, sx, sy, Math.max(1, sw), Math.max(1, sh), 0, 0, element.width, element.height)
      }
      else ctx.drawImage(bitmap, 0, 0, element.width, element.height)
      ctx.filter = 'none'
    }
    else {
      paintImageSlotPlaceholder(ctx, element.width, element.height, 'pending')
    }
  }
  if (element.colorMask) {
    ctx.fillStyle = element.colorMask
    ctx.fillRect(0, 0, element.width, element.height)
  }
  ctx.restore()
  paintOutline(ctx, clip, element.outline)
})

const paintShape = (
  ctx: CanvasRenderingContext2D,
  element: PPTShapeElement,
  slide: Slide,
  theme: SlideTheme,
  invalidate: () => void,
  imageBitmaps?: ReadonlyMap<string, ImageBitmap>,
  onIncomplete?: () => void,
) => withRectTransform(ctx, element, () => {
  const path = scaledPath(resolveShapePaintPath(element), element.width, element.height, element.viewBox)
  ctx.save()
  ctx.globalAlpha *= element.opacity ?? 1
  applyShadow(ctx, element.shadow)
  if (element.pattern) {
    ctx.save()
    ctx.clip(path, 'evenodd')
    const bitmap = bitmapFor(element.pattern, invalidate, imageBitmaps, onIncomplete)
    if (bitmap) drawCover(ctx, bitmap, element.width, element.height)
    ctx.restore()
  }
  else {
    ctx.fillStyle = element.gradient
      ? gradientPaint(ctx, element.gradient, element.width, element.height)
      : element.fill || 'transparent'
    ctx.fill(path, 'evenodd')
  }
  paintOutline(ctx, path, element.outline)
  if (element.text?.content) {
    const painted = resolveLiveTextPaint(element.text.defaultColor || theme.fontColor, element.text.content, {
      element,
      elements: slide.elements,
      fill: element.fill,
      background: slide.background,
      fallbackSurface: theme.backgroundColor,
      themeFontColor: theme.fontColor,
    })
    paintRichText(ctx, {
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
      invalidate,
      onIncomplete,
    })
  }
  ctx.restore()
})

const paintTextElement = (
  ctx: CanvasRenderingContext2D,
  element: PPTTextElement,
  slide: Slide,
  theme: SlideTheme,
  showPlaceholders: boolean,
  invalidate: () => void,
  onIncomplete?: () => void,
) => withRectTransform(ctx, element, () => {
  const box = roundRectPath(element.width, element.height, resolveOutlineRadiusPx(element.outline?.radius, element.width, element.height))
  ctx.save()
  ctx.globalAlpha *= element.opacity ?? 1
  if (element.fill) {
    ctx.fillStyle = element.fill
    ctx.fill(box)
  }
  paintOutline(ctx, box, element.outline)
  const showPrompt = showPlaceholders && isUnfilledPlaceholder(element)
  const painted = showPrompt ? undefined : resolveLiveTextPaint(element.defaultColor || theme.fontColor, element.content, {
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
  const layout = resolveTextBoxLayout(element, slide.type)
  // Match TextElement's `textBoxJustify(layout)`: non-fixed-height boxes without
  // flex centering or an empty slot render auto-height top-aligned in the DOM.
  const effectiveVAlign = layout.flexCenterInLayoutBox
    ? 'middle'
    : (layout.fixedHeight || layout.emptyPlaceholder)
      ? layout.vAlign
      : 'top'
  paintRichText(ctx, {
    html,
    x: 0,
    y: 0,
    width: element.width,
    height: element.height,
    defaultFontFamily: resolvePaintFontFamily(element.defaultFontName || theme.fontName),
    defaultColor: showPrompt
      ? element.defaultColor || theme.fontColor
      : painted!.ink,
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
    shadow: element.shadow,
    invalidate,
    onIncomplete,
  })
  ctx.restore()
})

const lineAdjacentPoints = (element: PPTLineElement) => {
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

const paintLineMarker = (
  ctx: CanvasRenderingContext2D,
  type: '' | 'arrow' | 'dot',
  point: [number, number],
  toward: [number, number],
  width: number,
  color: string,
) => {
  if (!type) return
  const size = Math.max(2, width)
  ctx.save()
  ctx.translate(point[0], point[1])
  ctx.fillStyle = color
  if (type === 'dot') {
    ctx.beginPath()
    ctx.arc(0, 0, size * 1.5, 0, Math.PI * 2)
    ctx.fill()
  }
  else {
    const angle = Math.atan2(point[1] - toward[1], point[0] - toward[0])
    ctx.rotate(angle)
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(-size * 3, -size * 1.5)
    ctx.lineTo(-size * 3, size * 1.5)
    ctx.closePath()
    ctx.fill()
  }
  ctx.restore()
}

const paintLine = (ctx: CanvasRenderingContext2D, element: PPTLineElement) => {
  ctx.save()
  ctx.translate(element.left, element.top)
  applyShadow(ctx, element.shadow)
  const path = pathFrom(getLineElementRenderPath(element))
  ctx.strokeStyle = element.color
  ctx.lineWidth = element.width
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  const width = element.width
  ctx.setLineDash(element.style === 'dashed'
    ? (width <= 8 ? [width * 5, width * 2.5] : [width * 5, width * 1.5])
    : element.style === 'dotted'
      ? (width <= 8 ? [width * 1.8, width * 1.6] : [width * 1.5, width * 1.2])
      : [])
  ctx.stroke(path)
  const [afterStart, beforeEnd] = lineAdjacentPoints(element)
  paintLineMarker(ctx, element.points[0], element.start, afterStart, width, element.color)
  paintLineMarker(ctx, element.points[1], element.end, beforeEnd, width, element.color)
  ctx.restore()
}

const paintLatex = (
  ctx: CanvasRenderingContext2D,
  element: PPTLatexElement,
  invalidate: () => void,
  onIncomplete?: () => void,
) => {
  withRectTransform(ctx, element, () => {
    // The main canvas typesets with MathLive and the editor saves `path: ''`,
    // so the MathLive raster is the source of truth. The legacy hfmath path
    // (imports, agentic creates) doubles as the interim while the raster bakes.
    const raster = getLatexRaster(element, invalidate)
    if (raster) {
      const srcW = 'style' in raster && raster.style.width ? parseFloat(raster.style.width) : raster.width
      const srcH = 'style' in raster && raster.style.height ? parseFloat(raster.style.height) : raster.height
      const rw = srcW > 0 ? srcW : raster.width
      const rh = srcH > 0 ? srcH : raster.height
      const scale = Math.min(element.width / rw, element.height / rh, 1)
      const dw = rw * scale
      const dh = rh * scale
      ctx.drawImage(raster, (element.width - dw) / 2, (element.height - dh) / 2, dw, dh)
      return
    }
    onIncomplete?.()
    if (element.path) {
      const path = scaledPath(element.path, element.width, element.height, element.viewBox)
      ctx.fillStyle = element.color
      ctx.strokeStyle = element.color
      ctx.lineWidth = element.strokeWidth || 0
      ctx.fill(path, 'evenodd')
      if (element.strokeWidth) ctx.stroke(path)
      return
    }
    // Readable interim stand-in while the MathLive raster bakes (never cached).
    const fallback = latexFallbackText(element.latex)
    if (!fallback) return
    const fontSize = Math.max(10, Math.min(36, element.height * 0.55))
    ctx.fillStyle = element.color
    ctx.font = `${fontSize}px ui-sans-serif, system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(fallback, element.width / 2, element.height / 2, Math.max(1, element.width - 8))
  })
}

const escapeCellHtml = (text: string) => text
  .replace(/&nbsp;/gi, '\u00A0')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/\n/g, '<br/>')

/**
 * Cell text as the rich-text HTML the painter reads. Math delimiters become
 * `span.fika-math[data-latex]` runs — the same wrapper the table's DOM view
 * renders — so a `$\frac{1}{4}$` cell paints a typeset chip, not raw TeX.
 */
const tableCellInnerHtml = (text: string) => {
  if (!containsMath(text)) return escapeCellHtml(text)
  return tokenizeMath(text)
    .map(segment => (
      segment.type === 'math'
        ? `<span class="${MATH_CLASS}" data-latex="${escapeLatexAttr(segment.value)}"${segment.display ? ' data-display="true"' : ''}>${escapeCellHtml(segment.raw)}</span>`
        : escapeCellHtml(segment.value)
    ))
    .join('')
}

const TABLE_HTML_CACHE_MAX = 400
const tableHtmlCache = new Map<string, string>()

export const tableTextHtml = (text: string, style: TableCellStyle | undefined, fallback: string, textFormat?: 'html') => {
  if (textFormat === 'html') {
    const key = `${getMathReadyVersion()}\0${text}`
    const cached = tableHtmlCache.get(key)
    if (cached !== undefined) {
      tableHtmlCache.delete(key)
      tableHtmlCache.set(key, cached)
      return cached
    }
    const serialized = serializeTableText(parseTableText({ text, textFormat }))
    if (tableHtmlCache.size >= TABLE_HTML_CACHE_MAX) {
      const oldest = tableHtmlCache.keys().next().value
      if (oldest !== undefined) tableHtmlCache.delete(oldest)
    }
    tableHtmlCache.set(key, serialized)
    return serialized
  }
  const decorations = [style?.underline ? 'underline' : '', style?.strikethrough ? 'line-through' : ''].filter(Boolean).join(' ')
  const css = [
    `font-size:${style?.fontsize || '14px'}`,
    style?.fontname ? `font-family:${style.fontname}` : '',
    style?.color ? `color:${style.color}` : `color:${fallback}`,
    style?.bold ? 'font-weight:700' : '',
    style?.em ? 'font-style:italic' : '',
    decorations ? `text-decoration:${decorations}` : '',
    style?.align ? `text-align:${style.align}` : '',
  ].filter(Boolean).join(';')
  let inner = tableCellInnerHtml(text)
  // Single-run blocks preserve semantic emphasis in the rich-text painter.
  if (style?.bold) inner = `<strong>${inner}</strong>`
  if (style?.em) inner = `<em>${inner}</em>`
  return `<p style="${css}">${inner}</p>`
}

const paintTable = (
  ctx: CanvasRenderingContext2D,
  element: PPTTableElement,
  theme: SlideTheme,
  invalidate: () => void,
  onIncomplete?: () => void,
) => withRectTransform(ctx, element, () => {
  const rows = element.data.length
  if (!rows) return
  const cols = Math.max(element.colWidths.length, ...element.data.map(row => row.length))
  const fractions = element.colWidths.length
    ? element.colWidths
    : Array.from({ length: cols }, () => 1 / Math.max(1, cols))
  const total = fractions.reduce((sum, value) => sum + value, 0) || 1
  const widths = fractions.map(value => element.width * value / total)
  const rowHeight = Math.max(element.cellMinHeight, element.height / rows)
  const occupied = new Set<string>()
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
      const width = widths.slice(col, col + colSpan).reduce((sum, value) => sum + value, 0)
      const height = rowHeight * rowSpan
      for (let rr = row; rr < row + rowSpan; rr++) {
        for (let cc = col; cc < col + colSpan; cc++) {
          if (rr !== row || cc !== col) occupied.add(`${rr}:${cc}`)
        }
      }
      const ownFill = resolveTableCellFill(element, row, col)
      let cellFill: string | null = ownFill
      if (ownFill) {
        ctx.fillStyle = ownFill
        ctx.fillRect(x, row * rowHeight, width, height)
      }
      else if (element.theme) {
        const colors = getTableThemeColors(element.theme.color)
        cellFill = row % 2 ? colors.stripe : colors.stripeAlt
        ctx.fillStyle = cellFill
        ctx.fillRect(x, row * rowHeight, width, height)
      }
      const border = element.outline
      if (border) {
        const y = row * rowHeight
        const edges = [
          [cell.style?.borderTopWidth ?? border.width, x, y, x + width, y],
          [cell.style?.borderRightWidth ?? border.width, x + width, y, x + width, y + height],
          [cell.style?.borderBottomWidth ?? border.width, x, y + height, x + width, y + height],
          [cell.style?.borderLeftWidth ?? border.width, x, y, x, y + height],
        ]
        ctx.save()
        ctx.strokeStyle = border.color || '#18181b'
        ctx.setLineDash(outlineDash(border))
        for (const [edgeWidth, x1, y1, x2, y2] of edges) {
          if (!(edgeWidth > 0)) continue
          ctx.lineWidth = edgeWidth
          ctx.beginPath()
          ctx.moveTo(x1, y1)
          ctx.lineTo(x2, y2)
          ctx.stroke()
        }
        ctx.restore()
      }
      // Engine rows are already sized to the tallest cell. `fit` shrinks a
      // collapsed MathLive box into a sliver and paints it as a vertical bar;
      // clip so a tall chip cannot leak under the next row.
      ctx.save()
      ctx.beginPath()
      ctx.rect(x, row * rowHeight, width, height)
      ctx.clip()
      const cellColor = resolveTableCellTextColor(element, row, col, theme.fontColor, cellFill)
      const cellStyle = cell.style ? { ...cell.style, color: cellColor } : { color: cellColor }
      paintRichText(ctx, {
        html: tableTextHtml(cell.text || '', cellStyle, cellColor, cell.textFormat),
        x,
        y: row * rowHeight,
        width,
        height,
        defaultFontFamily: resolvePaintFontFamily(cell.style?.fontname || theme.fontName),
        defaultColor: cellColor,
        defaultSize: parseFloat(cell.style?.fontsize || '14') || 14,
        lineHeight: 1.45,
        paragraphSpace: 0,
        inset: [10, 14, 10, 14],
        vAlign: cell.style?.vAlign || 'middle',
        align: cell.style?.align || 'left',
        fit: false,
        invalidate,
        onIncomplete,
      })
      ctx.restore()
      x += width
      col += colSpan - 1
    }
  }
})

const paintRasterElement = (
  ctx: CanvasRenderingContext2D,
  element: PPTChartElement | PPTMermaidElement | PPTCodeElement,
  slide: Slide,
  theme: SlideTheme,
  invalidate: () => void,
  onIncomplete?: () => void,
) => withRectTransform(ctx, element, () => {
  const outline = element.type === 'chart' ? element.outline : undefined
  const box = roundRectPath(element.width, element.height, resolveOutlineRadiusPx(outline?.radius, element.width, element.height))
  if (element.type === 'chart' && element.fill) {
    ctx.fillStyle = element.fill
    ctx.fill(box)
  }
  const raster = element.type === 'chart'
    ? getChartRaster(
        element,
        resolveChartElementSeriesColors(element, {
          background: slide.background,
          fallbackSurface: theme.backgroundColor,
        }),
        resolveChartLabelColor(element, {
          background: slide.background,
          fallbackSurface: theme.backgroundColor,
          fontColor: theme.fontColor,
        }),
        element.lineColor || DEFAULT_CHART_LINE_COLOR,
        invalidate,
      )
    : element.type === 'mermaid'
      ? getMermaidRaster(element, invalidate)
      : getCodeRaster(element, invalidate)
  ctx.save()
  ctx.clip(box)
  if (raster) ctx.drawImage(raster, 0, 0, element.width, element.height)
  else {
    onIncomplete?.()
    ctx.globalAlpha *= 0.2
    ctx.fillStyle = theme.fontColor || '#71717a'
    ctx.fillRect(0, 0, element.width, element.height)
  }
  ctx.restore()
  paintOutline(ctx, box, outline)
})

const paintMedia = (
  ctx: CanvasRenderingContext2D,
  element: Extract<PPTElement, { type: 'video' | 'audio' }>,
  invalidate: () => void,
  imageBitmaps?: ReadonlyMap<string, ImageBitmap>,
  onIncomplete?: () => void,
) => withRectTransform(ctx, element, () => {
  const bitmap = element.poster ? bitmapFor(element.poster, invalidate, imageBitmaps, onIncomplete) : undefined
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, element.width, element.height)
  ctx.clip()
  if (bitmap) drawCover(ctx, bitmap, element.width, element.height)
  else {
    ctx.fillStyle = element.type === 'audio' ? element.color || '#71717a' : '#18181b'
    ctx.fillRect(0, 0, element.width, element.height)
  }
  const radius = Math.max(8, Math.min(element.width, element.height) * 0.11)
  ctx.fillStyle = 'rgba(0,0,0,.58)'
  ctx.beginPath()
  ctx.arc(element.width / 2, element.height / 2, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.moveTo(element.width / 2 - radius * 0.25, element.height / 2 - radius * 0.48)
  ctx.lineTo(element.width / 2 + radius * 0.55, element.height / 2)
  ctx.lineTo(element.width / 2 - radius * 0.25, element.height / 2 + radius * 0.48)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
})

const paintElement = (
  ctx: CanvasRenderingContext2D,
  element: PPTElement,
  slide: Slide,
  theme: SlideTheme,
  invalidate: () => void,
  showPlaceholders: boolean,
  slideW: number,
  slideH: number,
  imageBitmaps?: ReadonlyMap<string, ImageBitmap>,
  onIncomplete?: () => void,
) => {
  switch (element.type) {
    case 'shape': paintShape(ctx, element, slide, theme, invalidate, imageBitmaps, onIncomplete); break
    case 'line': paintLine(ctx, element); break
    case 'image': paintImage(ctx, element, invalidate, imageBitmaps, onIncomplete); break
    case 'text': paintTextElement(ctx, element, slide, theme, showPlaceholders, invalidate, onIncomplete); break
    case 'table': paintTable(ctx, element, theme, invalidate, onIncomplete); break
    case 'latex': paintLatex(ctx, element, invalidate, onIncomplete); break
    case 'chart':
    case 'mermaid':
    case 'code': paintRasterElement(ctx, element, slide, theme, invalidate, onIncomplete); break
    case 'video':
    case 'audio': paintMedia(ctx, element, invalidate, imageBitmaps, onIncomplete); break
  }
}

/** Static counterpart of the shimmering `SlideSkeleton` overlay (same geometry). */
const paintSkeleton = (ctx: CanvasRenderingContext2D, width: number, height: number) => {
  ctx.save()
  ctx.fillStyle = SLIDE_SKELETON_FILL
  const radius = width * SLIDE_SKELETON_RADIUS
  for (const block of SLIDE_SKELETON_BLOCKS) {
    ctx.beginPath()
    ctx.roundRect(block.x * width, block.y * height, block.w * width, block.h * height, radius)
    ctx.fill()
  }
  ctx.restore()
}

export type PaintSlideResult = {
  /** False when any async image/math/chart/code raster was still pending or fell back. */
  complete: boolean
}

/**
 * Direct Slide JSON -> final-DPR canvas paint. No DOM tree, foreignObject
 * capture, intermediate PNG, or CSS-scale resampling is involved.
 */
export const paintSlideToCanvas = (canvas: HTMLCanvasElement, options: PaintSlideOptions): PaintSlideResult => {
  const logicalWidth = Math.max(1, options.viewportSize)
  const logicalHeight = Math.max(1, options.viewportSize * options.viewportRatio)
  const cssWidth = Math.max(1, options.cssWidth)
  const cssHeight = Math.max(1, options.cssHeight ?? cssWidth * options.viewportRatio)
  const dpr = Math.max(1, options.dpr || window.devicePixelRatio || 1)
  const pixelWidth = Math.max(1, Math.round(cssWidth * dpr))
  const pixelHeight = Math.max(1, Math.round(cssHeight * dpr))
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight
  const ctx = canvas.getContext('2d', { alpha: options.transparentBackground === true })
  if (!ctx) return { complete: false }
  let complete = true
  const markIncomplete = () => { complete = false }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, pixelWidth, pixelHeight)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  const bounds = options.workspaceBounds
  const sx = pixelWidth / (bounds?.width || logicalWidth), sy = pixelHeight / (bounds?.height || logicalHeight)
  ctx.setTransform(sx, 0, 0, sy, -(bounds?.x || 0) * sx, -(bounds?.y || 0) * sy)
  ctx.save()
  ctx.beginPath()
  if (bounds) {
    ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height)
    ctx.rect(0, 0, logicalWidth, logicalHeight)
    ctx.clip('evenodd')
  } else {
    ctx.rect(0, 0, logicalWidth, logicalHeight)
    ctx.clip()
  }
  if (!options.transparentBackground) paintBackground(ctx, options.slide, logicalWidth, logicalHeight, options.invalidate, options.imageBitmaps, markIncomplete)
  if (options.slide.skeleton) paintSkeleton(ctx, logicalWidth, logicalHeight)
  for (const element of options.slide.elements) {
    ctx.save()
    try {
      const clip = frameClipPolygon(element, options.slide.elements)
      if (clip) {
        if (!clip.length) continue
        ctx.beginPath()
        ctx.moveTo(clip[0].x, clip[0].y)
        for (const point of clip.slice(1)) ctx.lineTo(point.x, point.y)
        ctx.closePath()
        ctx.clip()
      }
      paintElement(ctx, element, options.slide, options.theme, options.invalidate, !!options.showPlaceholders, logicalWidth, logicalHeight, options.imageBitmaps, markIncomplete)
    }
    catch (error) {
      complete = false
      if (import.meta.env.MODE === 'development') {
        console.warn('[slidePainter] element paint failed', element.id, element.type, error)
      }
    }
    finally { ctx.restore() }
  }
  ctx.restore()
  return { complete }
}

export const clearSlidePathCache = () => {
  basePaths.clear()
  scaledPaths.clear()
}

import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  type PDFImage,
  type PDFPage,
} from '@cantoo/pdf-lib'
import type { FikaExportMetadata } from '@/configs/exportMetadata'
import type { FikaExportWatermark } from '@/configs/exportWatermark'
import { applyPdfExportMetadata } from '@/utils/pdfExportMetadata'
import type {
  SlideSceneBackgroundLayer,
  SlideSceneClip,
  SlideSceneCodeLayer,
  SlideSceneDocument,
  SlideSceneGradient,
  SlideSceneImageLayer,
  SlideSceneLayer,
  SlideSceneLink,
  SlideSceneMathLayer,
  SlideScenePage,
  SlideScenePathLayer,
  SlideScenePoint,
  SlideSceneStroke,
  SlideSceneSvgLayer,
  SlideSceneTableLayer,
  SlideSceneTextLayer,
  SlideSceneTextRun,
  SlideSceneTransform,
} from '@/export/ir/types'
import { fmtPdfNum, parseCssColor, type RgbaColor } from './color'
import { PdfFontManager, type BundledFontKey, type PdfFontManagerOptions, type ShapedGlyphSegment } from './pdfFonts'
import { ellipsePdfOps, emitSvgToPdf, roundRectPdfOps, svgPathToPdfOps } from './svgToPdf'

export interface WatermarkImageBytes {
  bytes: Uint8Array | ArrayBuffer
  mime: 'image/png' | 'image/jpeg' | string
  width?: number
  height?: number
}

export interface VectorPdfSessionOptions extends PdfFontManagerOptions {
  title?: string
  metadata?: FikaExportMetadata | null
  watermark?: FikaExportWatermark | null
  watermarkLight?: WatermarkImageBytes | null
  watermarkDark?: WatermarkImageBytes | null
}

interface PendingSlideLink {
  page: PDFPage
  rect: [number, number, number, number]
  targetSlideIndex: number
}

interface PreparedTextRun {
  run: SlideSceneTextRun
  effectiveSize: number
  baseline: number
  letterSpacing: number
  segments: ShapedGlyphSegment[]
  actualWidth: number
  hasSyntheticBold: boolean
  syntheticBoldStroke: number
}

function resolveSegmentMetrics(
  seg: ShapedGlyphSegment,
  baseSize: number,
  baseBaseline: number,
): { size: number; baseline: number } {
  if (!seg.syntheticScript) return { size: baseSize, baseline: baseBaseline }
  const size = Math.max(0.5, baseSize * 0.68)
  // PageStreamBuilder uses Y-down coordinates (`sx 0 0 -sy 0 heightPt cm`),
  // so subscripts shift downward (+Y) and superscripts shift upward (-Y).
  const baseline = seg.syntheticScript === 'sub'
    ? baseBaseline + baseSize * 0.22
    : baseBaseline - baseSize * 0.34
  return { size, baseline }
}

function areContiguousInlineRuns(a: SlideSceneTextRun, b: SlideSceneTextRun): boolean {
  if (a.align === 'right' || b.align === 'right') return false
  if (a.invisible || b.invisible) return false
  const lineDiff = a.lineTop !== undefined && b.lineTop !== undefined
    ? Math.abs(b.lineTop - a.lineTop)
    : Math.abs(b.baseline - a.baseline)
  const minSize = Math.min(a.fontSize, b.fontSize)
  if (lineDiff > Math.max(1.5, minSize * 0.12)) return false
  const aEstEnd = a.x + Math.max(0, a.width)
  const maxSize = Math.max(a.fontSize, b.fontSize)
  return Math.abs(b.x - aEstEnd) <= Math.max(2.5, maxSize * 0.15)
}

function hashImageBytes(bytes: Uint8Array, mime: string): string {
  let h = 2166136261
  const step = Math.max(1, Math.floor(bytes.length / 256))
  for (let i = 0; i < bytes.length; i += step) {
    h ^= bytes[i]
    h = Math.imul(h, 16777619)
  }
  return `${mime}:${bytes.length}:${h >>> 0}:${bytes[0] ?? 0}:${bytes[bytes.length - 1] ?? 0}`
}

function toUint8(data: Uint8Array | ArrayBuffer): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data)
}

function sanitizeHref(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) return trimmed
  if (trimmed.startsWith('www.')) return `https://${trimmed}`
  return null
}

function ensureResourceSubDict(doc: PDFDocument, page: PDFPage, name: string): PDFDict {
  const resources = page.node.Resources()
  const key = PDFName.of(name)
  const existing = resources.get(key)
  if (existing instanceof PDFDict) return existing
  if (existing instanceof PDFRef) {
    const looked = doc.context.lookup(existing)
    if (looked instanceof PDFDict) return looked
  }
  const dict = doc.context.obj({})
  resources.set(key, dict)
  return dict
}

function buildGradientFunction(doc: PDFDocument, stops: Array<{ pos: number; color: RgbaColor }>): PDFRef {
  const sorted = [...stops]
    .map(s => ({ t: Math.max(0, Math.min(1, s.pos / 100)), color: s.color }))
    .sort((a, b) => a.t - b.t)

  if (!sorted.length) {
    sorted.push({ t: 0, color: { r: 1, g: 1, b: 1, a: 1 } })
  }
  if (sorted.length === 1) {
    sorted.push({ t: 1, color: sorted[0].color })
  }
  if (sorted[0].t > 0.0001) {
    sorted.unshift({ t: 0, color: sorted[0].color })
  }
  if (sorted[sorted.length - 1].t < 0.9999) {
    sorted.push({ t: 1, color: sorted[sorted.length - 1].color })
  }

  // Deduplicate identical t values so PDF Type 3 Bounds stay strictly non-degenerate.
  const clean: Array<{ t: number; color: RgbaColor }> = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    const prev = clean[clean.length - 1]
    if (sorted[i].t <= prev.t + 0.0001) {
      clean[clean.length - 1] = sorted[i]
    }
    else {
      clean.push(sorted[i])
    }
  }
  if (clean.length === 1) clean.push({ t: 1, color: clean[0].color })

  const expFn = (c0: RgbaColor, c1: RgbaColor) => doc.context.register(doc.context.obj({
    FunctionType: 2,
    Domain: [0, 1],
    C0: [c0.r, c0.g, c0.b],
    C1: [c1.r, c1.g, c1.b],
    N: 1,
  }))

  if (clean.length === 2) {
    return expFn(clean[0].color, clean[1].color)
  }

  const fns: PDFRef[] = []
  const bounds: number[] = []
  const encode: number[] = []
  for (let i = 0; i < clean.length - 1; i++) {
    fns.push(expFn(clean[i].color, clean[i + 1].color))
    encode.push(0, 1)
    if (i > 0) bounds.push(clean[i].t)
  }
  return doc.context.register(doc.context.obj({
    FunctionType: 3,
    Domain: [0, 1],
    Functions: fns,
    Bounds: bounds,
    Encode: encode,
  }))
}

class PageStreamBuilder {
  readonly ops: string[] = []
  private readonly doc: PDFDocument
  private readonly page: PDFPage
  private readonly fontManager: PdfFontManager
  private readonly embedImage: (bytes: Uint8Array, mime: 'image/png' | 'image/jpeg') => Promise<PDFImage>
  private readonly pageFontNames = new Map<BundledFontKey, string>()
  private readonly pageAlphaStates = new Map<string, string>()
  private readonly pageImageNames = new Map<PDFImage, string>()
  private gsCounter = 0
  private shCounter = 0
  private fontCounter = 0
  private imgCounter = 0
  readonly inlineLinks: SlideSceneLink[] = []

  constructor(
    doc: PDFDocument,
    page: PDFPage,
    fontManager: PdfFontManager,
    embedImage: (bytes: Uint8Array, mime: 'image/png' | 'image/jpeg') => Promise<PDFImage>,
  ) {
    this.doc = doc
    this.page = page
    this.fontManager = fontManager
    this.embedImage = embedImage
  }

  push(op: string) {
    this.ops.push(op)
  }

  registerAlphaState(fillAlpha: number, strokeAlpha: number): string {
    const fa = Math.max(0, Math.min(1, fillAlpha))
    const sa = Math.max(0, Math.min(1, strokeAlpha))
    const key = `${fa.toFixed(3)}:${sa.toFixed(3)}`
    const existing = this.pageAlphaStates.get(key)
    if (existing) return existing
    const name = `GS${++this.gsCounter}`
    const extGStateDict = ensureResourceSubDict(this.doc, this.page, 'ExtGState')
    const ref = this.doc.context.register(this.doc.context.obj({
      Type: PDFName.of('ExtGState'),
      ca: PDFNumber.of(fa),
      CA: PDFNumber.of(sa),
    }))
    extGStateDict.set(PDFName.of(name), ref)
    this.pageAlphaStates.set(key, name)
    return name
  }

  registerGradientShading(
    gradient: SlideSceneGradient,
    bbox?: { x: number; y: number; width: number; height: number },
  ): string | null {
    const stops = gradient.stops
      .map(s => ({ pos: s.pos, color: parseCssColor(s.color) ?? { r: 1, g: 1, b: 1, a: 1 } }))
    if (!stops.length) return null

    const bx = bbox?.x ?? 0
    const by = bbox?.y ?? 0
    const bw = Math.max(1, bbox?.width ?? gradient.width)
    const bh = Math.max(1, bbox?.height ?? gradient.height)
    const fnRef = buildGradientFunction(this.doc, stops)

    let shadingDict: PDFDict
    if (gradient.type === 'radial') {
      const cx = bx + bw * 0.28
      const cy = by + bh * 0.22
      const radius = Math.max(
        1,
        Math.hypot(cx - bx, cy - by),
        Math.hypot(bx + bw - cx, cy - by),
        Math.hypot(cx - bx, by + bh - cy),
        Math.hypot(bx + bw - cx, by + bh - cy),
      )
      shadingDict = this.doc.context.obj({
        ShadingType: 3,
        ColorSpace: PDFName.of('DeviceRGB'),
        Coords: [cx, cy, 0, cx, cy, radius],
        Extend: [true, true],
        Function: fnRef,
      })
    }
    else {
      const angle = ((gradient.rotate || 0) * Math.PI) / 180
      const dx = Math.cos(angle)
      const dy = Math.sin(angle)
      const span = Math.max(1, Math.abs(bw * dx) + Math.abs(bh * dy))
      const cx = bx + bw / 2
      const cy = by + bh / 2
      shadingDict = this.doc.context.obj({
        ShadingType: 2,
        ColorSpace: PDFName.of('DeviceRGB'),
        Coords: [
          cx - (dx * span) / 2,
          cy - (dy * span) / 2,
          cx + (dx * span) / 2,
          cy + (dy * span) / 2,
        ],
        Extend: [true, true],
        Function: fnRef,
      })
    }

    const name = `SH${++this.shCounter}`
    const shadingRes = ensureResourceSubDict(this.doc, this.page, 'Shading')
    shadingRes.set(PDFName.of(name), this.doc.context.register(shadingDict))
    return name
  }

  private getPageFontName(key: BundledFontKey, fontRef: PDFRef): string {
    const existing = this.pageFontNames.get(key)
    if (existing) return existing
    const tag = `F${++this.fontCounter}`
    const pdfName = this.page.node.newFontDictionary(tag, fontRef)
    const decoded = pdfName.decodeText()
    this.pageFontNames.set(key, decoded)
    return decoded
  }

  async registerImageXObject(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg'): Promise<string> {
    const img = await this.embedImage(bytes, mime)
    const existing = this.pageImageNames.get(img)
    if (existing) return existing
    const tag = `Im${++this.imgCounter}`
    const pdfName = this.page.node.newXObject(tag, img.ref)
    const decoded = pdfName.decodeText()
    this.pageImageNames.set(img, decoded)
    return decoded
  }

  applyFrameClip(points?: SlideScenePoint[]) {
    if (!points?.length) return
    this.push(`${fmtPdfNum(points[0].x)} ${fmtPdfNum(points[0].y)} m`)
    for (let i = 1; i < points.length; i++) {
      this.push(`${fmtPdfNum(points[i].x)} ${fmtPdfNum(points[i].y)} l`)
    }
    this.push('h W n')
  }

  applyTransform(t?: SlideSceneTransform) {
    if (!t) return
    const cx = t.x + t.width / 2
    const cy = t.y + t.height / 2
    const hasRotateOrFlip = !!(t.rotate || t.flipH || t.flipV)
    if (!hasRotateOrFlip) {
      if (t.x !== 0 || t.y !== 0) {
        this.push(`1 0 0 1 ${fmtPdfNum(t.x)} ${fmtPdfNum(t.y)} cm`)
      }
      return
    }
    this.push(`1 0 0 1 ${fmtPdfNum(cx)} ${fmtPdfNum(cy)} cm`)
    if (t.rotate) {
      const rad = (t.rotate * Math.PI) / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      this.push(`${fmtPdfNum(cos)} ${fmtPdfNum(sin)} ${fmtPdfNum(-sin)} ${fmtPdfNum(cos)} 0 0 cm`)
    }
    if (t.flipH || t.flipV) {
      this.push(`${t.flipH ? -1 : 1} 0 0 ${t.flipV ? -1 : 1} 0 0 cm`)
    }
    this.push(`1 0 0 1 ${fmtPdfNum(-t.width / 2)} ${fmtPdfNum(-t.height / 2)} cm`)
  }

  applyClip(clip?: SlideSceneClip) {
    if (!clip) return
    let ops: string[] = []
    if (clip.kind === 'rect') {
      ops = [`${fmtPdfNum(clip.x ?? 0)} ${fmtPdfNum(clip.y ?? 0)} ${fmtPdfNum(clip.width ?? 0)} ${fmtPdfNum(clip.height ?? 0)} re`]
    }
    else if (clip.kind === 'roundRect') {
      ops = roundRectPdfOps(clip.x ?? 0, clip.y ?? 0, clip.width ?? 0, clip.height ?? 0, clip.radius ?? 0)
    }
    else if (clip.kind === 'ellipse') {
      const x = clip.x ?? 0
      const y = clip.y ?? 0
      const w = clip.width ?? 0
      const h = clip.height ?? 0
      ops = ellipsePdfOps(x + w / 2, y + h / 2, w / 2, h / 2)
    }
    else if (clip.kind === 'path' && clip.d) {
      ops = svgPathToPdfOps(clip.d)
    }
    else if (clip.kind === 'polygon' && clip.points?.length) {
      ops = [
        `${fmtPdfNum(clip.points[0].x)} ${fmtPdfNum(clip.points[0].y)} m`,
        ...clip.points.slice(1).map(p => `${fmtPdfNum(p.x)} ${fmtPdfNum(p.y)} l`),
        'h',
      ]
    }
    if (!ops.length) return
    for (const op of ops) this.push(op)
    this.push(clip.fillRule === 'evenodd' ? 'W* n' : 'W n')
  }

  applyStrokeStyle(stroke: SlideSceneStroke, strokeCol: RgbaColor) {
    this.push(`${fmtPdfNum(strokeCol.r)} ${fmtPdfNum(strokeCol.g)} ${fmtPdfNum(strokeCol.b)} RG`)
    this.push(`${fmtPdfNum(stroke.width)} w`)
    this.push(`${stroke.lineCap === 'round' ? 1 : stroke.lineCap === 'square' ? 2 : 0} J`)
    this.push(`${stroke.lineJoin === 'round' ? 1 : stroke.lineJoin === 'bevel' ? 2 : 0} j`)
    if (stroke.miterLimit) this.push(`${fmtPdfNum(stroke.miterLimit)} M`)
    if (stroke.dash?.length) {
      this.push(`[${stroke.dash.map(fmtPdfNum).join(' ')}] 0 d`)
    }
  }

  drawImageRect(imName: string, x: number, y: number, w: number, h: number) {
    this.push('q')
    this.push(`${fmtPdfNum(w)} 0 0 ${fmtPdfNum(-h)} ${fmtPdfNum(x)} ${fmtPdfNum(y + h)} cm`)
    this.push(`/${imName} Do`)
    this.push('Q')
  }

  private async prepareTextRun(run: SlideSceneTextRun): Promise<PreparedTextRun | null> {
    if (!run.text) return null
    const isSup = !!run.superscript
    const isSub = !!run.subscript
    const effectiveSize = Math.max(0.5, run.fontSize * (isSup || isSub ? 0.72 : 1))
    const baseline = run.baseline + (isSup ? -run.fontSize * 0.35 : isSub ? run.fontSize * 0.18 : 0)
    const family = run.isCode ? 'JetBrainsMono' : run.fontFamily

    const segments = await this.fontManager.resolveTextSegments(run.text, family, run.bold, run.italic)
    if (!segments.length) return null

    const letterSpacing = run.letterSpacing || 0
    const syntheticBoldStroke = effectiveSize * 0.028
    let actualWidth = 0
    let hasSyntheticBold = false
    for (const seg of segments) {
      const { size: segSize } = resolveSegmentMetrics(seg, effectiveSize, baseline)
      actualWidth += seg.entry.font.widthOfTextAtSize(seg.text, segSize)
      if (letterSpacing && seg.text.length > 0) {
        actualWidth += seg.text.length * letterSpacing
      }
      if (seg.syntheticBold) hasSyntheticBold = true
    }
    if (hasSyntheticBold && !run.invisible && run.text.trim().length > 0) {
      actualWidth += syntheticBoldStroke
    }
    return {
      run,
      effectiveSize,
      baseline,
      letterSpacing,
      segments,
      actualWidth,
      hasSyntheticBold,
      syntheticBoldStroke,
    }
  }

  private emitPreparedTextRun(
    prepared: PreparedTextRun,
    placedX: number,
    layerOpacity: number,
    transform?: SlideSceneTransform,
  ) {
    const {
      run,
      effectiveSize,
      baseline,
      letterSpacing,
      segments,
      actualWidth,
      hasSyntheticBold,
      syntheticBoldStroke,
    } = prepared
    const color = parseCssColor(run.color) ?? { r: 0.2, g: 0.2, b: 0.2, a: 1 }
    const totalAlpha = layerOpacity * color.a

    // Compute exact left edge (right-aligned list markers subtract exact measured glyph width).
    let actualStartX = placedX
    if (run.align === 'right') {
      let measured = 0
      for (const seg of segments) {
        const { size: segSize } = resolveSegmentMetrics(seg, effectiveSize, baseline)
        measured += seg.entry.font.widthOfTextAtSize(seg.text, segSize)
        if (letterSpacing && seg.text.length > 1) measured += (seg.text.length - 1) * letterSpacing
      }
      if (hasSyntheticBold && !run.invisible && run.text.trim().length > 0) {
        measured += syntheticBoldStroke
      }
      actualStartX = placedX - measured
    }

    // Highlight background rectangle behind text, aligned to exact TrueType bounds.
    if (run.highlight && !run.invisible) {
      const hl = parseCssColor(run.highlight)
      if (hl) {
        const hlAlpha = layerOpacity * hl.a
        this.push('q')
        if (hlAlpha < 0.999) {
          this.push(`/${this.registerAlphaState(hlAlpha, hlAlpha)} gs`)
        }
        const hlTop = run.lineTop ?? (baseline - effectiveSize * 0.85)
        const hlH = run.lineHeight ?? (effectiveSize * 1.2)
        const hlW = Math.max(0, actualWidth)
        this.push(`${fmtPdfNum(hl.r)} ${fmtPdfNum(hl.g)} ${fmtPdfNum(hl.b)} rg`)
        this.push(`${fmtPdfNum(actualStartX)} ${fmtPdfNum(hlTop)} ${fmtPdfNum(hlW)} ${fmtPdfNum(hlH)} re f`)
        this.push('Q')
      }
    }

    let cursorX = actualStartX
    if (hasSyntheticBold && !run.invisible && run.text.trim().length > 0) {
      cursorX += syntheticBoldStroke / 2
    }

    this.push('q')
    if (!run.invisible && totalAlpha < 0.999) {
      this.push(`/${this.registerAlphaState(totalAlpha, totalAlpha)} gs`)
    }
    this.push(`${fmtPdfNum(color.r)} ${fmtPdfNum(color.g)} ${fmtPdfNum(color.b)} rg`)

    for (const seg of segments) {
      const { size: segSize, baseline: segBaseline } = resolveSegmentMetrics(seg, effectiveSize, baseline)
      const fontName = this.getPageFontName(seg.entry.key, seg.entry.font.ref)
      const encoded = seg.entry.font.encodeText(seg.text)
      const skew = seg.syntheticItalic ? 0.2126 : 0

      this.push('BT')
      this.push(`/${fontName} ${fmtPdfNum(segSize)} Tf`)
      if (letterSpacing) this.push(`${fmtPdfNum(letterSpacing)} Tc`)
      if (run.invisible) {
        this.push('3 Tr')
      }
      else if (seg.syntheticBold) {
        this.push(`${fmtPdfNum(color.r)} ${fmtPdfNum(color.g)} ${fmtPdfNum(color.b)} RG`)
        this.push(`${fmtPdfNum(segSize * 0.028)} w`)
        this.push('2 Tr')
      }
      else {
        this.push('0 Tr')
      }
      this.push(`1 0 ${fmtPdfNum(skew)} -1 ${fmtPdfNum(cursorX)} ${fmtPdfNum(segBaseline)} Tm`)
      this.push(`${encoded.toString()} Tj`)
      if (letterSpacing) this.push('0 Tc')
      if (run.invisible || seg.syntheticBold) this.push('0 Tr')
      this.push('ET')

      const segWidth = seg.entry.font.widthOfTextAtSize(seg.text, segSize)
        + (letterSpacing && seg.text.length > 0 ? seg.text.length * letterSpacing : 0)
      cursorX += segWidth
    }

    if (!run.invisible && (run.underline || run.strikethrough)) {
      let decoW = actualWidth
      if (letterSpacing > 0) decoW = Math.max(0, decoW - letterSpacing)
      if (run.decorationWidth !== undefined && run.width > 0 && run.decorationWidth < run.width - 0.5) {
        const trailing = /\s+$/.exec(run.text)?.[0]
        if (trailing) {
          const lastSeg = segments[segments.length - 1]
          const { size: lastSegSize } = resolveSegmentMetrics(lastSeg, effectiveSize, baseline)
          const trailingW = lastSeg.entry.font.widthOfTextAtSize(trailing, lastSegSize)
            + (letterSpacing ? trailing.length * letterSpacing : 0)
          decoW = Math.max(0, decoW - trailingW)
        }
      }
      const lw = Math.max(0.75, effectiveSize * 0.055)
      this.push(`${fmtPdfNum(color.r)} ${fmtPdfNum(color.g)} ${fmtPdfNum(color.b)} RG`)
      this.push(`${fmtPdfNum(lw)} w`)
      if (run.underline) {
        const uy = baseline + Math.max(1, effectiveSize * 0.08)
        this.push(`${fmtPdfNum(actualStartX)} ${fmtPdfNum(uy)} m ${fmtPdfNum(actualStartX + decoW)} ${fmtPdfNum(uy)} l S`)
      }
      if (run.strikethrough) {
        const sy = baseline - effectiveSize * 0.3
        this.push(`${fmtPdfNum(actualStartX)} ${fmtPdfNum(sy)} m ${fmtPdfNum(actualStartX + decoW)} ${fmtPdfNum(sy)} l S`)
      }
    }
    this.push('Q')

    // Record clickable inline `<a href>` annotation (for non-rotated runs).
    if (run.link && !run.invisible && (!transform || !transform.rotate)) {
      const href = sanitizeHref(run.link)
      if (href) {
        const ox = transform?.x ?? 0
        const oy = transform?.y ?? 0
        this.inlineLinks.push({
          type: 'web',
          target: href,
          x: ox + actualStartX,
          y: oy + (run.lineTop ?? (baseline - effectiveSize * 0.85)),
          width: Math.max(1, actualWidth),
          height: Math.max(1, run.lineHeight ?? (effectiveSize * 1.2)),
        })
      }
    }
  }

  async emitTextRun(run: SlideSceneTextRun, layerOpacity: number, transform?: SlideSceneTransform) {
    const prepared = await this.prepareTextRun(run)
    if (!prepared) return
    this.emitPreparedTextRun(prepared, run.x, layerOpacity, transform)
  }

  async emitTextRuns(
    runs: SlideSceneTextRun[],
    layerOpacity: number,
    transform?: SlideSceneTransform,
    containerBox?: { left: number; width: number },
    preserveAlignment = true,
  ) {
    if (!runs.length) return
    const prepared: PreparedTextRun[] = []
    for (const run of runs) {
      const p = await this.prepareTextRun(run)
      if (p) prepared.push(p)
    }
    if (!prepared.length) return

    // Group contiguous inline text runs on the same visual line so adjacent runs
    // (e.g. regular + bold) advance by exact TrueType glyph widths rather than
    // heuristic headless estimates.
    const groups: PreparedTextRun[][] = []
    for (const item of prepared) {
      const prevGroup = groups[groups.length - 1]
      const prev = prevGroup?.[prevGroup.length - 1]
      if (!prev || !areContiguousInlineRuns(prev.run, item.run)) {
        groups.push([item])
      }
      else {
        prevGroup.push(item)
      }
    }

    const metrics = groups.map(group => {
      const first = group[0].run
      const last = group[group.length - 1].run
      const estStart = first.x
      const estEnd = last.x + Math.max(0, last.width)
      let actualWidth = 0
      for (const item of group) actualWidth += item.actualWidth
      return {
        group,
        isStandalone: first.align === 'right' || !!first.invisible,
        lineY: first.lineTop ?? first.baseline,
        estStart,
        estEnd,
        estWidth: Math.max(0, estEnd - estStart),
        actualWidth,
      }
    })

    const hasBox = preserveAlignment && !!containerBox && containerBox.width > 0
    const boxLeft = containerBox?.left ?? 0
    const boxW = containerBox?.width ?? 0
    const boxRight = boxLeft + boxW

    for (let i = 0; i < metrics.length; i++) {
      const g = metrics[i]
      if (g.isStandalone) {
        for (const item of g.group) {
          this.emitPreparedTextRun(item, item.run.x, layerOpacity, transform)
        }
        continue
      }

      let startX = g.estStart
      if (hasBox) {
        let sameLineCount = 0
        for (const other of metrics) {
          if (!other.isStandalone && Math.abs(other.lineY - g.lineY) <= 2) {
            sameLineCount++
          }
        }
        if (sameLineCount === 1) {
          const leftMargin = g.estStart - boxLeft
          const rightMargin = boxRight - g.estEnd
          let sharesLeftEdge = false
          for (let j = 0; j < metrics.length; j++) {
            if (j === i || metrics[j].isStandalone) continue
            const otherRightMargin = boxRight - metrics[j].estEnd
            if (Math.abs(metrics[j].estStart - g.estStart) <= 1.5 && Math.abs(otherRightMargin - rightMargin) > 8) {
              sharesLeftEdge = true
              break
            }
          }
          if (!sharesLeftEdge) {
            const isCentered = leftMargin >= 4
              && rightMargin >= 4
              && Math.abs(leftMargin - rightMargin) <= Math.max(6, boxW * 0.03)
              && (leftMargin > 14 || boxW < 160)
            const isRightAligned = !isCentered
              && rightMargin >= -4
              && rightMargin <= Math.max(28, boxW * 0.08)
              && leftMargin > rightMargin + Math.max(20, boxW * 0.06)

            if (isCentered) {
              const adjusted = g.estStart + (g.estWidth - g.actualWidth) / 2
              startX = Math.max(boxLeft, Math.min(adjusted, Math.max(boxLeft, boxRight - g.actualWidth)))
            }
            else if (isRightAligned) {
              startX = Math.max(boxLeft, g.estEnd - g.actualWidth)
            }
          }
        }
      }

      let cursorX = startX
      for (const item of g.group) {
        this.emitPreparedTextRun(item, cursorX, layerOpacity, transform)
        cursorX += item.actualWidth
      }
    }
  }

  async emitBackground(layer: SlideSceneBackgroundLayer, widthPx: number, heightPx: number) {
    const bgCol = parseCssColor(layer.color) ?? { r: 1, g: 1, b: 1, a: 1 }
    if (layer.gradient) {
      const sh = this.registerGradientShading(layer.gradient, { x: 0, y: 0, width: widthPx, height: heightPx })
      if (sh) {
        this.push('q')
        this.push(`0 0 ${fmtPdfNum(widthPx)} ${fmtPdfNum(heightPx)} re W n`)
        this.push(`/${sh} sh`)
        this.push('Q')
        return
      }
    }
    this.push('q')
    this.push(`${fmtPdfNum(bgCol.r)} ${fmtPdfNum(bgCol.g)} ${fmtPdfNum(bgCol.b)} rg`)
    this.push(`0 0 ${fmtPdfNum(widthPx)} ${fmtPdfNum(heightPx)} re f`)
    this.push('Q')

    if (layer.image) {
      const imName = await this.registerImageXObject(layer.image.bytes, layer.image.mime)
      const iw = Math.max(1, layer.image.naturalWidth)
      const ih = Math.max(1, layer.image.naturalHeight)
      this.push('q')
      this.push(`0 0 ${fmtPdfNum(widthPx)} ${fmtPdfNum(heightPx)} re W n`)
      if (layer.image.size === 'repeat') {
        const scale = Math.min(widthPx / iw, heightPx / ih)
        const tileW = Math.max(1, iw * scale)
        const tileH = Math.max(1, ih * scale)
        for (let y = 0; y < heightPx; y += tileH) {
          for (let x = 0; x < widthPx; x += tileW) {
            this.drawImageRect(imName, x, y, tileW, tileH)
          }
        }
      }
      else {
        const scale = layer.image.size === 'contain'
          ? Math.min(widthPx / iw, heightPx / ih)
          : Math.max(widthPx / iw, heightPx / ih)
        this.drawImageRect(imName, 0, 0, iw * scale, ih * scale)
      }
      this.push('Q')
    }
  }

  async emitPath(layer: SlideScenePathLayer) {
    const pathOps = svgPathToPdfOps(layer.d, layer.scaleX ?? 1, layer.scaleY ?? 1)
    if (!pathOps.length) return
    const layerAlpha = layer.opacity ?? 1
    if (layerAlpha <= 0.001) return

    const fillCol = !layer.gradient && !layer.patternImage ? parseCssColor(layer.fill) : null
    const strokeCol = layer.stroke && layer.stroke.width > 0 ? parseCssColor(layer.stroke.color) : null
    const hasFill = !!fillCol || !!layer.gradient || !!layer.patternImage
    const hasStroke = !!strokeCol && !!layer.stroke && layer.stroke.width > 0
    if (!hasFill && !hasStroke) return

    this.push('q')
    this.applyFrameClip(layer.frameClip)
    this.applyTransform(layer.transform)
    this.applyClip(layer.clip)

    if (layer.patternImage) {
      const imName = await this.registerImageXObject(layer.patternImage.bytes, layer.patternImage.mime)
      const iw = Math.max(1, layer.patternImage.naturalWidth)
      const ih = Math.max(1, layer.patternImage.naturalHeight)
      const bw = layer.patternImage.width
      const bh = layer.patternImage.height
      const scale = Math.max(bw / iw, bh / ih)
      const dw = iw * scale
      const dh = ih * scale
      this.push('q')
      if (layerAlpha < 0.999) this.push(`/${this.registerAlphaState(layerAlpha, layerAlpha)} gs`)
      for (const op of pathOps) this.push(op)
      this.push(layer.fillRule === 'evenodd' ? 'W* n' : 'W n')
      this.drawImageRect(imName, (bw - dw) / 2, (bh - dh) / 2, dw, dh)
      this.push('Q')
    }
    else if (layer.gradient) {
      const sh = this.registerGradientShading(layer.gradient)
      if (sh) {
        this.push('q')
        if (layerAlpha < 0.999) this.push(`/${this.registerAlphaState(layerAlpha, layerAlpha)} gs`)
        for (const op of pathOps) this.push(op)
        this.push(layer.fillRule === 'evenodd' ? 'W* n' : 'W n')
        this.push(`/${sh} sh`)
        this.push('Q')
      }
    }

    if (fillCol || hasStroke) {
      this.push('q')
      const fa = layerAlpha * (fillCol?.a ?? 1)
      const sa = layerAlpha * (strokeCol?.a ?? 1)
      if (fa < 0.999 || sa < 0.999) {
        this.push(`/${this.registerAlphaState(fa, sa)} gs`)
      }
      if (fillCol) {
        this.push(`${fmtPdfNum(fillCol.r)} ${fmtPdfNum(fillCol.g)} ${fmtPdfNum(fillCol.b)} rg`)
      }
      if (hasStroke && layer.stroke && strokeCol) {
        this.applyStrokeStyle(layer.stroke, strokeCol)
      }
      for (const op of pathOps) this.push(op)
      if (fillCol && hasStroke) this.push(layer.fillRule === 'evenodd' ? 'B*' : 'B')
      else if (fillCol) this.push(layer.fillRule === 'evenodd' ? 'f*' : 'f')
      else this.push('S')
      this.push('Q')
    }

    this.push('Q')
  }

  async emitTextLayer(layer: SlideSceneTextLayer) {
    if (!layer.runs.length) return
    const layerAlpha = layer.opacity ?? 1
    if (layerAlpha <= 0.001) return

    this.push('q')
    this.applyFrameClip(layer.frameClip)
    this.applyTransform(layer.transform)
    this.applyClip(layer.clip)
    if (layer.vertical && layer.verticalOrigin) {
      this.push(`1 0 0 1 ${fmtPdfNum(layer.verticalOrigin.x)} ${fmtPdfNum(layer.verticalOrigin.y)} cm`)
      this.push('0 1 -1 0 0 0 cm')
    }
    const boxWidth = layer.vertical ? layer.transform?.height : layer.transform?.width
    const containerBox = boxWidth && boxWidth > 0 ? { left: 0, width: boxWidth } : undefined
    await this.emitTextRuns(
      layer.runs,
      layerAlpha,
      layer.vertical ? undefined : layer.transform,
      containerBox,
      true,
    )
    this.push('Q')
  }

  async emitImageLayer(layer: SlideSceneImageLayer) {
    const layerAlpha = layer.opacity ?? 1
    if (layerAlpha <= 0.001) return
    const imName = await this.registerImageXObject(layer.bytes, layer.mime)

    this.push('q')
    this.applyFrameClip(layer.frameClip)
    this.applyTransform(layer.transform)

    this.push('q')
    if (layerAlpha < 0.999) this.push(`/${this.registerAlphaState(layerAlpha, layerAlpha)} gs`)
    this.applyClip(layer.clip)
    this.drawImageRect(imName, layer.x, layer.y, layer.width, layer.height)
    if (layer.colorMask) {
      const maskCol = parseCssColor(layer.colorMask)
      if (maskCol) {
        const ma = layerAlpha * maskCol.a
        this.push('q')
        if (ma < 0.999) this.push(`/${this.registerAlphaState(ma, ma)} gs`)
        this.push(`${fmtPdfNum(maskCol.r)} ${fmtPdfNum(maskCol.g)} ${fmtPdfNum(maskCol.b)} rg`)
        const w = layer.clip?.width ?? layer.width
        const h = layer.clip?.height ?? layer.height
        this.push(`0 0 ${fmtPdfNum(w)} ${fmtPdfNum(h)} re f`)
        this.push('Q')
      }
    }
    this.push('Q')

    if (layer.outline && layer.outline.width > 0) {
      const strokeCol = parseCssColor(layer.outline.color)
      if (strokeCol) {
        const clip = layer.clip
        let ops: string[] = []
        if (clip?.kind === 'ellipse') {
          ops = ellipsePdfOps((clip.x ?? 0) + (clip.width ?? 0) / 2, (clip.y ?? 0) + (clip.height ?? 0) / 2, (clip.width ?? 0) / 2, (clip.height ?? 0) / 2)
        }
        else if (clip?.kind === 'path' && clip.d) {
          ops = svgPathToPdfOps(clip.d)
        }
        else {
          ops = roundRectPdfOps(clip?.x ?? 0, clip?.y ?? 0, clip?.width ?? layer.width, clip?.height ?? layer.height, clip?.radius ?? 0)
        }
        if (ops.length) {
          this.push('q')
          const sa = layerAlpha * strokeCol.a
          if (sa < 0.999) this.push(`/${this.registerAlphaState(sa, sa)} gs`)
          this.applyStrokeStyle(layer.outline, strokeCol)
          for (const op of ops) this.push(op)
          this.push('S')
          this.push('Q')
        }
      }
    }

    this.push('Q')
  }

  async emitSvgLayer(layer: SlideSceneSvgLayer) {
    const layerAlpha = layer.opacity ?? 1
    if (layerAlpha <= 0.001) return

    this.push('q')
    this.applyFrameClip(layer.frameClip)
    this.applyTransform(layer.transform)
    this.applyClip(layer.clip)
    if (layerAlpha < 0.999) this.push(`/${this.registerAlphaState(layerAlpha, layerAlpha)} gs`)

    const rendered = await emitSvgToPdf(layer.svg, layer.width, layer.height, {
      pushRaw: op => this.push(op),
      registerAlphaState: (fa, sa) => this.registerAlphaState(fa * layerAlpha, sa * layerAlpha),
      registerGradientShading: (g, bbox) => this.registerGradientShading(g, bbox),
      emitText: async params => {
        const segments = await this.fontManager.resolveTextSegments(params.text, params.fontFamily, params.bold, params.italic)
        if (!segments.length) return
        let totalW = 0
        if (params.anchor !== 'start') {
          for (const seg of segments) {
            const { size: segSize } = resolveSegmentMetrics(seg, params.fontSize, params.baseline)
            totalW += seg.entry.font.widthOfTextAtSize(seg.text, segSize)
          }
        }
        let cursorX = params.x
        if (params.anchor === 'middle') cursorX -= totalW / 2
        else if (params.anchor === 'end') cursorX -= totalW

        this.push('q')
        const a = params.opacity * layerAlpha
        if (a < 0.999) this.push(`/${this.registerAlphaState(a, a)} gs`)
        this.push(`${fmtPdfNum(params.color.r)} ${fmtPdfNum(params.color.g)} ${fmtPdfNum(params.color.b)} rg`)
        for (const seg of segments) {
          const { size: segSize, baseline: segBaseline } = resolveSegmentMetrics(seg, params.fontSize, params.baseline)
          const fontName = this.getPageFontName(seg.entry.key, seg.entry.font.ref)
          const encoded = seg.entry.font.encodeText(seg.text)
          const skew = seg.syntheticItalic ? 0.2126 : 0
          this.push('BT')
          this.push(`/${fontName} ${fmtPdfNum(segSize)} Tf`)
          if (seg.syntheticBold) {
            this.push(`${fmtPdfNum(params.color.r)} ${fmtPdfNum(params.color.g)} ${fmtPdfNum(params.color.b)} RG`)
            this.push(`${fmtPdfNum(segSize * 0.028)} w 2 Tr`)
          }
          this.push(`1 0 ${fmtPdfNum(skew)} -1 ${fmtPdfNum(cursorX)} ${fmtPdfNum(segBaseline)} Tm`)
          this.push(`${encoded.toString()} Tj`)
          if (seg.syntheticBold) this.push('0 Tr')
          this.push('ET')
          cursorX += seg.entry.font.widthOfTextAtSize(seg.text, segSize)
        }
        this.push('Q')
      },
    })

    if (!rendered && layer.fallbackRaster) {
      const imName = await this.registerImageXObject(layer.fallbackRaster.bytes, layer.fallbackRaster.mime)
      this.drawImageRect(imName, 0, 0, layer.width, layer.height)
    }

    if (layer.searchableText?.length) {
      for (const run of layer.searchableText) {
        await this.emitTextRun({ ...run, invisible: true }, 1)
      }
    }

    this.push('Q')
  }

  async emitMathLayer(layer: SlideSceneMathLayer) {
    const layerAlpha = layer.opacity ?? 1
    if (layerAlpha <= 0.001) return

    this.push('q')
    this.applyFrameClip(layer.frameClip)
    this.applyTransform(layer.transform)
    if (layerAlpha < 0.999) this.push(`/${this.registerAlphaState(layerAlpha, layerAlpha)} gs`)

    let drewVisual = false
    if (layer.raster) {
      const imName = await this.registerImageXObject(layer.raster.bytes, layer.raster.mime)
      const natW = Math.max(1, layer.raster.naturalWidth)
      const natH = Math.max(1, layer.raster.naturalHeight)
      const scale = Math.min(layer.width / natW, layer.height / natH)
      const dw = natW * scale
      const dh = natH * scale
      this.drawImageRect(imName, layer.x + (layer.width - dw) / 2, layer.y + (layer.height - dh) / 2, dw, dh)
      drewVisual = true
    }
    else if (layer.svg) {
      this.push('q')
      this.push(`1 0 0 1 ${fmtPdfNum(layer.x)} ${fmtPdfNum(layer.y)} cm`)
      drewVisual = await emitSvgToPdf(layer.svg, layer.width, layer.height, {
        pushRaw: op => this.push(op),
        registerAlphaState: (fa, sa) => this.registerAlphaState(fa * layerAlpha, sa * layerAlpha),
        registerGradientShading: (g, bbox) => this.registerGradientShading(g, bbox),
        emitText: async () => {},
      })
      this.push('Q')
    }
    else if (layer.path && layer.viewBox && layer.viewBox[0] > 0 && layer.viewBox[1] > 0) {
      const sx = layer.width / layer.viewBox[0]
      const sy = layer.height / layer.viewBox[1]
      const scale = Math.min(sx, sy)
      const dw = layer.viewBox[0] * scale
      const dh = layer.viewBox[1] * scale
      const ox = layer.x + (layer.width - dw) / 2
      const oy = layer.y + (layer.height - dh) / 2
      const ops = svgPathToPdfOps(layer.path, scale, scale)
      const col = parseCssColor(layer.color) ?? { r: 0.1, g: 0.1, b: 0.1, a: 1 }
      if (ops.length) {
        this.push('q')
        this.push(`1 0 0 1 ${fmtPdfNum(ox)} ${fmtPdfNum(oy)} cm`)
        // hfmath emits stroke-only Hershey vector polylines (`fill="none"`, M/L only).
        // Filling them (`B*`/`f*`) turns open symbols like `\in` into solid blobs and
        // hollows out double-stroked glyphs (`0`, `o`, `c`). Stroke-only (`S`) matches
        // `FormulaContent.tsx` and hfmath's own SVG output; only fill closed curves.
        const isClosedOutlineGlyph = !(layer.strokeWidth && layer.strokeWidth > 0) && /[ZzCcQqAa]/.test(layer.path)
        if (isClosedOutlineGlyph) {
          this.push(`${fmtPdfNum(col.r)} ${fmtPdfNum(col.g)} ${fmtPdfNum(col.b)} rg`)
          for (const op of ops) this.push(op)
          this.push('f*')
        }
        else {
          const sw = Math.max(0.45, (layer.strokeWidth && layer.strokeWidth > 0 ? layer.strokeWidth : 1.6) * scale)
          this.push(`${fmtPdfNum(col.r)} ${fmtPdfNum(col.g)} ${fmtPdfNum(col.b)} RG`)
          this.push(`${fmtPdfNum(sw)} w 1 J 1 j`)
          for (const op of ops) this.push(op)
          this.push('S')
        }
        this.push('Q')
        drewVisual = true
      }
    }

    // Emit searchable/copyable text layer: invisible `3 Tr` over visual math,
    // or visible readable fallback if no visual representation was available.
    const searchable = (layer.fallbackText || layer.latex || '').trim()
    if (searchable) {
      await this.emitTextRun({
        text: searchable,
        x: layer.x,
        baseline: layer.y + layer.height * 0.72,
        width: layer.width,
        fontFamily: 'Carlito',
        fontSize: Math.max(6, Math.min(layer.fontSize, layer.height * 0.7)),
        bold: false,
        fontWeight: 400,
        italic: false,
        color: layer.color,
        invisible: drewVisual,
      }, layerAlpha)
    }

    this.push('Q')
  }

  async emitTableLayer(layer: SlideSceneTableLayer) {
    const layerAlpha = layer.opacity ?? 1
    if (layerAlpha <= 0.001) return

    this.push('q')
    this.applyFrameClip(layer.frameClip)
    this.applyTransform(layer.transform)
    if (layerAlpha < 0.999) this.push(`/${this.registerAlphaState(layerAlpha, layerAlpha)} gs`)

    for (const cell of layer.cells) {
      if (cell.fill) {
        const fillCol = parseCssColor(cell.fill)
        if (fillCol) {
          this.push('q')
          const fa = layerAlpha * fillCol.a
          if (fa < 0.999) this.push(`/${this.registerAlphaState(fa, fa)} gs`)
          this.push(`${fmtPdfNum(fillCol.r)} ${fmtPdfNum(fillCol.g)} ${fmtPdfNum(fillCol.b)} rg`)
          this.push(`${fmtPdfNum(cell.x)} ${fmtPdfNum(cell.y)} ${fmtPdfNum(cell.width)} ${fmtPdfNum(cell.height)} re f`)
          this.push('Q')
        }
      }
      for (const edge of cell.borders) {
        const col = parseCssColor(edge.stroke.color)
        if (!col || !(edge.stroke.width > 0)) continue
        this.push('q')
        const sa = layerAlpha * col.a
        if (sa < 0.999) this.push(`/${this.registerAlphaState(sa, sa)} gs`)
        this.applyStrokeStyle(edge.stroke, col)
        this.push(`${fmtPdfNum(edge.x1)} ${fmtPdfNum(edge.y1)} m ${fmtPdfNum(edge.x2)} ${fmtPdfNum(edge.y2)} l S`)
        this.push('Q')
      }
      if (cell.runs.length || cell.mathItems.length) {
        this.push('q')
        this.push(`${fmtPdfNum(cell.x)} ${fmtPdfNum(cell.y)} ${fmtPdfNum(cell.width)} ${fmtPdfNum(cell.height)} re W n`)
        await this.emitTextRuns(
          cell.runs,
          layerAlpha,
          layer.transform,
          cell.width > 0 ? { left: cell.x, width: cell.width } : undefined,
          true,
        )
        for (const m of cell.mathItems) {
          await this.emitMathLayer(m)
        }
        this.push('Q')
      }
    }

    this.push('Q')
  }

  async emitCodeLayer(layer: SlideSceneCodeLayer) {
    const layerAlpha = layer.opacity ?? 1
    if (layerAlpha <= 0.001) return

    this.push('q')
    this.applyFrameClip(layer.frameClip)
    this.applyTransform(layer.transform)
    if (layerAlpha < 0.999) this.push(`/${this.registerAlphaState(layerAlpha, layerAlpha)} gs`)

    const bg = parseCssColor(layer.bgColor) ?? { r: 0.05, g: 0.07, b: 0.09, a: 1 }
    const boxOps = roundRectPdfOps(0, 0, layer.width, layer.height, layer.radius)

    this.push('q')
    this.push(`${fmtPdfNum(bg.r)} ${fmtPdfNum(bg.g)} ${fmtPdfNum(bg.b)} rg`)
    for (const op of boxOps) this.push(op)
    this.push('f')
    this.push('Q')

    this.push('q')
    for (const op of boxOps) this.push(op)
    this.push('W n')
    await this.emitTextRuns(
      layer.runs,
      layerAlpha,
      undefined,
      layer.width > 0 ? { left: 0, width: layer.width } : undefined,
      false,
    )
    this.push('Q')

    this.push('Q')
  }

  async emitLayer(layer: SlideSceneLayer, widthPx: number, heightPx: number) {
    switch (layer.kind) {
      case 'background':
        await this.emitBackground(layer, widthPx, heightPx)
        break
      case 'path':
        await this.emitPath(layer)
        break
      case 'text':
        await this.emitTextLayer(layer)
        break
      case 'image':
        await this.emitImageLayer(layer)
        break
      case 'svg':
        await this.emitSvgLayer(layer)
        break
      case 'math':
        await this.emitMathLayer(layer)
        break
      case 'table':
        await this.emitTableLayer(layer)
        break
      case 'code':
        await this.emitCodeLayer(layer)
        break
      case 'link':
        this.inlineLinks.push(layer.link)
        break
    }
  }
}

export interface VectorPdfSession {
  addPage: (scenePage: SlideScenePage) => Promise<void>
  addRasterFallbackPage: (params: {
    bytes: Uint8Array | ArrayBuffer
    format: 'image/jpeg' | 'image/png'
    widthPt: number
    heightPt: number
    darkSurface: boolean
  }) => Promise<void>
  save: () => Promise<Uint8Array>
}

function addPageAnnotation(doc: PDFDocument, page: PDFPage, annotRef: PDFRef) {
  const annotsKey = PDFName.of('Annots')
  const existing = page.node.get(annotsKey)
  if (existing instanceof PDFArray) {
    existing.push(annotRef)
    return
  }
  if (existing instanceof PDFRef) {
    const looked = doc.context.lookup(existing)
    if (looked instanceof PDFArray) {
      looked.push(annotRef)
      return
    }
  }
  const arr = doc.context.obj([annotRef])
  page.node.set(annotsKey, arr)
}

/**
 * Create a streaming vector PDF writer session.
 * Pages can be fed one-by-one from the main thread to `export.worker.ts` while
 * sharing deduplicated subsetted TrueType fonts and embedded images across the deck.
 */
export async function createVectorPdfSession(options: VectorPdfSessionOptions = {}): Promise<VectorPdfSession> {
  const doc = await PDFDocument.create()
  doc.setTitle(options.title || 'Presentation')
  doc.setCreator('Fika')

  if (options.metadata) {
    applyPdfExportMetadata(doc, options.metadata, { title: options.title || 'Presentation' })
  }

  const fontManager = new PdfFontManager(doc, options)
  const embeddedImages = new Map<string, Promise<PDFImage>>()

  const embedImage = (bytes: Uint8Array, mime: 'image/png' | 'image/jpeg'): Promise<PDFImage> => {
    const key = hashImageBytes(bytes, mime)
    let pending = embeddedImages.get(key)
    if (!pending) {
      pending = mime === 'image/jpeg' ? doc.embedJpg(bytes) : doc.embedPng(bytes)
      embeddedImages.set(key, pending)
    }
    return pending
  }

  let markLight: PDFImage | null = null
  let markDark: PDFImage | null = null
  const watermarkConfig = options.watermark ?? null
  if (watermarkConfig && options.watermarkLight) {
    const lightBytes = toUint8(options.watermarkLight.bytes)
    markLight = options.watermarkLight.mime === 'image/png'
      ? await doc.embedPng(lightBytes)
      : await doc.embedJpg(lightBytes)
    if (options.watermarkDark) {
      const darkBytes = toUint8(options.watermarkDark.bytes)
      markDark = options.watermarkDark.mime === 'image/png'
        ? await doc.embedPng(darkBytes)
        : await doc.embedJpg(darkBytes)
    }
  }

  const drawWatermark = (page: PDFPage, widthPt: number, heightPt: number, darkSurface: boolean) => {
    if (!watermarkConfig || !markLight) return
    const mark = darkSurface ? (markDark || markLight) : markLight
    const ratio = (val: number | undefined, fallback: number) => (Number.isFinite(val) && val! > 0 && val! <= 1 ? val! : fallback)
    const markWidth = widthPt * ratio(watermarkConfig.widthRatio, 0.12)
    const markHeight = (markWidth * mark.height) / Math.max(1, mark.width)
    const margin = widthPt * ratio(watermarkConfig.marginRatio, 0.02)
    const position = watermarkConfig.position ?? 'bottom-right'
    page.drawImage(mark, {
      x: position.endsWith('left') ? margin : widthPt - markWidth - margin,
      y: position.startsWith('top') ? heightPt - markHeight - margin : margin,
      width: markWidth,
      height: markHeight,
      opacity: ratio(watermarkConfig.opacity, 1),
    })
  }

  const createdPages: PDFPage[] = []
  const pendingSlideLinks: PendingSlideLink[] = []

  const attachLinks = (page: PDFPage, links: SlideSceneLink[], widthPx: number, heightPx: number, widthPt: number, heightPt: number) => {
    const sx = widthPt / Math.max(1, widthPx)
    const sy = heightPt / Math.max(1, heightPx)
    for (const link of links) {
      const x1 = link.x * sx
      const x2 = (link.x + link.width) * sx
      const yTop = heightPt - link.y * sy
      const yBottom = heightPt - (link.y + link.height) * sy
      const rect: [number, number, number, number] = [x1, Math.min(yBottom, yTop), x2, Math.max(yBottom, yTop)]

      if (link.type === 'web') {
        const href = sanitizeHref(link.target)
        if (!href) continue
        const annotRef = doc.context.register(doc.context.obj({
          Type: PDFName.of('Annot'),
          Subtype: PDFName.of('Link'),
          Rect: rect,
          Border: [0, 0, 0],
          A: doc.context.obj({
            Type: PDFName.of('Action'),
            S: PDFName.of('URI'),
            URI: PDFString.of(href),
          }),
        }))
        addPageAnnotation(doc, page, annotRef)
      }
      else if (link.type === 'slide' && typeof link.slideIndex === 'number' && link.slideIndex >= 0) {
        pendingSlideLinks.push({ page, rect, targetSlideIndex: link.slideIndex })
      }
    }
  }

  return {
    async addPage(scenePage: SlideScenePage) {
      const { widthPx, heightPx, widthPt, heightPt } = scenePage
      const page = doc.addPage([widthPt, heightPt])
      createdPages.push(page)

      const sx = widthPt / Math.max(1, widthPx)
      const sy = heightPt / Math.max(1, heightPx)
      const builder = new PageStreamBuilder(doc, page, fontManager, embedImage)

      builder.push('q')
      builder.push(`0 0 ${fmtPdfNum(widthPt)} ${fmtPdfNum(heightPt)} re W n`)
      builder.push(`${fmtPdfNum(sx)} 0 0 ${fmtPdfNum(-sy)} 0 ${fmtPdfNum(heightPt)} cm`)

      for (const layer of scenePage.layers) {
        await builder.emitLayer(layer, widthPx, heightPx)
      }

      builder.push('Q')

      const streamText = builder.ops.join('\n')
      const contentStream = doc.context.flateStream(streamText)
      page.node.addContentStream(doc.context.register(contentStream))

      attachLinks(page, [...scenePage.links, ...builder.inlineLinks], widthPx, heightPx, widthPt, heightPt)
      drawWatermark(page, widthPt, heightPt, scenePage.darkSurface)
    },

    async addRasterFallbackPage(params) {
      const rawBytes = toUint8(params.bytes)
      const image = params.format === 'image/jpeg'
        ? await doc.embedJpg(rawBytes)
        : await doc.embedPng(rawBytes)
      const page = doc.addPage([params.widthPt, params.heightPt])
      createdPages.push(page)
      page.drawImage(image, { x: 0, y: 0, width: params.widthPt, height: params.heightPt })
      drawWatermark(page, params.widthPt, params.heightPt, params.darkSurface)
    },

    async save() {
      // Resolve internal slide GoTo links once all pages exist.
      for (const item of pendingSlideLinks) {
        const targetPage = createdPages[item.targetSlideIndex]
        if (!targetPage) continue
        const annotRef = doc.context.register(doc.context.obj({
          Type: PDFName.of('Annot'),
          Subtype: PDFName.of('Link'),
          Rect: item.rect,
          Border: [0, 0, 0],
          Dest: [targetPage.ref, PDFName.of('Fit')],
        }))
        addPageAnnotation(doc, item.page, annotRef)
      }
      pendingSlideLinks.length = 0
      return new Uint8Array(await doc.save())
    },
  }
}

/** One-shot helper: write a full `SlideSceneDocument` to vector PDF bytes. */
export async function writeSlideScenePdf(
  scene: SlideSceneDocument,
  options: VectorPdfSessionOptions = {},
): Promise<Uint8Array> {
  const session = await createVectorPdfSession({
    ...options,
    title: options.title ?? scene.title,
  })
  for (const page of scene.pages) {
    await session.addPage(page)
  }
  return session.save()
}

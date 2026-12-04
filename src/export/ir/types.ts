/**
 * Shared, structured-cloneable Slide Scene Intermediate Representation (IR).
 *
 * Built on the main thread (where DOM/Canvas/Pretext/ECharts/Mermaid/MathLive
 * are available) and transferred to `export.worker.ts` (or consumed directly
 * in Node/tests) by the native vector PDF engine.
 *
 * Every coordinate is in logical slide pixels (top-left origin, `widthPx` × `heightPx`).
 * The PDF writer converts coordinates to PDF points (bottom-left origin, `widthPt` × `heightPt`).
 */

export interface SlideScenePoint {
  x: number
  y: number
}

export interface SlideSceneTransform {
  /** Element bounding box origin in slide px (top-left). */
  x: number
  y: number
  width: number
  height: number
  /** Clockwise rotation around center of `(x, y, width, height)` in degrees. */
  rotate?: number
  flipH?: boolean
  flipV?: boolean
}

export interface SlideSceneGradientStop {
  /** Stop position in 0..100. */
  pos: number
  /** Any valid CSS color string. */
  color: string
}

export interface SlideSceneGradient {
  type: 'linear' | 'radial'
  /** Linear gradient angle in degrees (matches Fika `Gradient.rotate`). */
  rotate: number
  stops: SlideSceneGradientStop[]
  /** Local bounding box width/height for gradient coordinate computation. */
  width: number
  height: number
}

export interface SlideSceneStroke {
  color: string
  width: number
  dash?: number[]
  lineCap?: 'butt' | 'round' | 'square'
  lineJoin?: 'miter' | 'round' | 'bevel'
  miterLimit?: number
}

export interface SlideSceneClip {
  kind: 'rect' | 'roundRect' | 'ellipse' | 'path' | 'polygon'
  x?: number
  y?: number
  width?: number
  height?: number
  radius?: number
  d?: string
  points?: SlideScenePoint[]
  fillRule?: 'nonzero' | 'evenodd'
}

export interface SlideSceneLink {
  type: 'web' | 'slide'
  target: string
  /** Resolved 0-based target slide index for internal `slide` links. */
  slideIndex?: number
  /** Clickable rect in slide px (top-left origin). */
  x: number
  y: number
  width: number
  height: number
}

export interface SlideSceneTextRun {
  text: string
  x: number
  baseline: number
  width: number
  decorationWidth?: number
  fontFamily: string
  fontSize: number
  bold: boolean
  fontWeight: number
  italic: boolean
  color: string
  underline?: boolean
  strikethrough?: boolean
  highlight?: string
  link?: string
  isCode?: boolean
  superscript?: boolean
  subscript?: boolean
  letterSpacing?: number
  /** `'right'` for list markers (x is the right edge); default `'left'`. */
  align?: 'left' | 'right'
  /** Emit invisible searchable text (PDF rendering mode `3 Tr`). */
  invisible?: boolean
  lineTop?: number
  lineHeight?: number
}

export interface SlideSceneRasterImage {
  bytes: Uint8Array
  mime: 'image/png' | 'image/jpeg'
  naturalWidth: number
  naturalHeight: number
}

export interface SlideSceneBackgroundLayer {
  kind: 'background'
  color?: string
  gradient?: SlideSceneGradient
  image?: SlideSceneRasterImage & {
    size: 'cover' | 'contain' | 'repeat'
  }
}

export interface SlideScenePathLayer {
  kind: 'path'
  /** SVG path data (`d`) in local space (scaled by optional `scaleX`/`scaleY`). */
  d: string
  scaleX?: number
  scaleY?: number
  fill?: string
  fillRule?: 'nonzero' | 'evenodd'
  gradient?: SlideSceneGradient
  patternImage?: SlideSceneRasterImage & {
    width: number
    height: number
  }
  stroke?: SlideSceneStroke
  opacity?: number
  transform?: SlideSceneTransform
  clip?: SlideSceneClip
  frameClip?: SlideScenePoint[]
  link?: SlideSceneLink
}

export interface SlideSceneTextLayer {
  kind: 'text'
  runs: SlideSceneTextRun[]
  opacity?: number
  transform?: SlideSceneTransform
  vertical?: boolean
  verticalOrigin?: SlideScenePoint
  clip?: SlideSceneClip
  frameClip?: SlideScenePoint[]
  link?: SlideSceneLink
}

export interface SlideSceneImageLayer {
  kind: 'image'
  bytes: Uint8Array
  mime: 'image/png' | 'image/jpeg'
  /** Destination rectangle in local element coordinates (may extend past clip when cropped). */
  x: number
  y: number
  width: number
  height: number
  clip?: SlideSceneClip
  outline?: SlideSceneStroke
  colorMask?: string
  opacity?: number
  transform?: SlideSceneTransform
  frameClip?: SlideScenePoint[]
  link?: SlideSceneLink
}

export interface SlideSceneSvgLayer {
  kind: 'svg'
  svg: string
  width: number
  height: number
  opacity?: number
  transform?: SlideSceneTransform
  clip?: SlideSceneClip
  frameClip?: SlideScenePoint[]
  /** Optional raster fallback when SVG uses unsupported features (e.g. foreignObject). */
  fallbackRaster?: {
    bytes: Uint8Array
    mime: 'image/png' | 'image/jpeg'
  }
  /** Optional invisible searchable text layer (PDF `3 Tr`). */
  searchableText?: SlideSceneTextRun[]
  link?: SlideSceneLink
}

export interface SlideSceneMathLayer {
  kind: 'math'
  latex: string
  /** Optional vector SVG markup (e.g. from MathJax/KaTeX SVG or hfmath). */
  svg?: string
  /** Optional vector path `d` + `viewBox` (e.g. hfmath path on `PPTLatexElement`). */
  path?: string
  viewBox?: [number, number]
  color: string
  strokeWidth?: number
  /** High-DPI PNG raster from MathLive when vector paths aren't available. */
  raster?: SlideSceneRasterImage
  /** Destination box in local element coordinates. */
  x: number
  y: number
  width: number
  height: number
  /** Readable fallback string (emitted as `3 Tr` invisible text over visual math, or visible if no visual). */
  fallbackText: string
  fontSize: number
  opacity?: number
  transform?: SlideSceneTransform
  frameClip?: SlideScenePoint[]
}

export interface SlideSceneTableCell {
  x: number
  y: number
  width: number
  height: number
  fill?: string
  borders: Array<{
    x1: number
    y1: number
    x2: number
    y2: number
    stroke: SlideSceneStroke
  }>
  runs: SlideSceneTextRun[]
  mathItems: SlideSceneMathLayer[]
}

export interface SlideSceneTableLayer {
  kind: 'table'
  cells: SlideSceneTableCell[]
  opacity?: number
  transform?: SlideSceneTransform
  frameClip?: SlideScenePoint[]
}

export interface SlideSceneCodeLayer {
  kind: 'code'
  width: number
  height: number
  radius: number
  bgColor: string
  runs: SlideSceneTextRun[]
  opacity?: number
  transform?: SlideSceneTransform
  frameClip?: SlideScenePoint[]
}

export interface SlideSceneLinkLayer {
  kind: 'link'
  link: SlideSceneLink
}

export type SlideSceneLayer =
  | SlideSceneBackgroundLayer
  | SlideScenePathLayer
  | SlideSceneTextLayer
  | SlideSceneImageLayer
  | SlideSceneSvgLayer
  | SlideSceneMathLayer
  | SlideSceneTableLayer
  | SlideSceneCodeLayer
  | SlideSceneLinkLayer

export interface SlideScenePage {
  slideId: string
  slideIndex: number
  widthPx: number
  heightPx: number
  widthPt: number
  heightPt: number
  darkSurface: boolean
  layers: SlideSceneLayer[]
  links: SlideSceneLink[]
}

export interface SlideSceneDocument {
  title: string
  pages: SlideScenePage[]
  /** Raw font family names referenced across all pages. */
  usedFonts: string[]
}

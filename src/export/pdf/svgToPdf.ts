import { SVGPathData } from 'svg-pathdata'
import { parse as parseXml, type tNode } from 'txml'
import { decodeXML } from 'entities'
import { fmtPdfNum, parseCssColor, type RgbaColor } from './color'
import type { SlideSceneGradient } from '@/export/ir/types'

/** Magic cubic Bézier approximation constant for quarter circles: 4*(sqrt(2)-1)/3. */
const KAPPA = 0.5522847498307936

export type Matrix2D = [number, number, number, number, number, number]

export function multiplyMatrices(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  const [a1, b1, c1, d1, e1, f1] = m1
  const [a2, b2, c2, d2, e2, f2] = m2
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ]
}

export function parseSvgTransform(raw?: string | null): Matrix2D | null {
  if (!raw || !raw.trim()) return null
  let m: Matrix2D = [1, 0, 0, 1, 0, 0]
  let matched = false
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(raw)) !== null) {
    matched = true
    const fn = match[1].toLowerCase()
    const args = match[2]
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number)
      .filter(Number.isFinite)
    let next: Matrix2D = [1, 0, 0, 1, 0, 0]
    if (fn === 'matrix' && args.length >= 6) {
      next = [args[0], args[1], args[2], args[3], args[4], args[5]]
    }
    else if (fn === 'translate' && args.length >= 1) {
      next = [1, 0, 0, 1, args[0], args[1] ?? 0]
    }
    else if (fn === 'scale' && args.length >= 1) {
      next = [args[0], 0, 0, args[1] ?? args[0], 0, 0]
    }
    else if (fn === 'rotate' && args.length >= 1) {
      const rad = (args[0] * Math.PI) / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      if (args.length >= 3) {
        const [, cx, cy] = args
        next = multiplyMatrices(
          [1, 0, 0, 1, cx, cy],
          multiplyMatrices([cos, sin, -sin, cos, 0, 0], [1, 0, 0, 1, -cx, -cy]),
        )
      }
      else {
        next = [cos, sin, -sin, cos, 0, 0]
      }
    }
    else if (fn === 'skewx' && args.length >= 1) {
      next = [1, 0, Math.tan((args[0] * Math.PI) / 180), 1, 0, 0]
    }
    else if (fn === 'skewy' && args.length >= 1) {
      next = [1, Math.tan((args[0] * Math.PI) / 180), 0, 1, 0, 0]
    }
    m = multiplyMatrices(m, next)
  }
  return matched ? m : null
}

/**
 * Translate any SVG path `d` string into PDF path construction operators (`m`, `l`, `c`, `h`).
 * Uses `svg-pathdata` to normalize relative commands, H/V, S/T, elliptical arcs (`A` -> cubic `c`),
 * and quadratics (`Q` -> cubic `c`), preserving `Z` (`h`) for clean stroke joins.
 */
export function svgPathToPdfOps(d: string, scaleX = 1, scaleY = 1): string[] {
  if (!d || !d.trim()) return []
  let commands: ReturnType<SVGPathData['toAbs']>['commands']
  try {
    commands = new SVGPathData(d)
      .toAbs()
      .normalizeHVZ(false, true, true)
      .normalizeST()
      .aToC()
      .qtToC()
      .commands
  }
  catch {
    return []
  }

  const ops: string[] = []
  const sx = Number.isFinite(scaleX) ? scaleX : 1
  const sy = Number.isFinite(scaleY) ? scaleY : 1

  for (const cmd of commands) {
    if (cmd.type === SVGPathData.MOVE_TO) {
      ops.push(`${fmtPdfNum(cmd.x * sx)} ${fmtPdfNum(cmd.y * sy)} m`)
    }
    else if (cmd.type === SVGPathData.LINE_TO) {
      ops.push(`${fmtPdfNum(cmd.x * sx)} ${fmtPdfNum(cmd.y * sy)} l`)
    }
    else if (cmd.type === SVGPathData.CURVE_TO) {
      ops.push(
        `${fmtPdfNum(cmd.x1 * sx)} ${fmtPdfNum(cmd.y1 * sy)} `
        + `${fmtPdfNum(cmd.x2 * sx)} ${fmtPdfNum(cmd.y2 * sy)} `
        + `${fmtPdfNum(cmd.x * sx)} ${fmtPdfNum(cmd.y * sy)} c`,
      )
    }
    else if (cmd.type === SVGPathData.CLOSE_PATH) {
      ops.push('h')
    }
  }
  return ops
}

export function roundRectPdfOps(x: number, y: number, w: number, h: number, rx = 0, ry = rx): string[] {
  const crx = Math.max(0, Math.min(rx, w / 2))
  const cry = Math.max(0, Math.min(ry, h / 2))
  if (crx <= 0.001 || cry <= 0.001) {
    return [`${fmtPdfNum(x)} ${fmtPdfNum(y)} ${fmtPdfNum(w)} ${fmtPdfNum(h)} re`]
  }
  const ox = crx * KAPPA
  const oy = cry * KAPPA
  const x0 = x
  const y0 = y
  const x1 = x + w
  const y1 = y + h
  return [
    `${fmtPdfNum(x0 + crx)} ${fmtPdfNum(y0)} m`,
    `${fmtPdfNum(x1 - crx)} ${fmtPdfNum(y0)} l`,
    `${fmtPdfNum(x1 - crx + ox)} ${fmtPdfNum(y0)} ${fmtPdfNum(x1)} ${fmtPdfNum(y0 + cry - oy)} ${fmtPdfNum(x1)} ${fmtPdfNum(y0 + cry)} c`,
    `${fmtPdfNum(x1)} ${fmtPdfNum(y1 - cry)} l`,
    `${fmtPdfNum(x1)} ${fmtPdfNum(y1 - cry + oy)} ${fmtPdfNum(x1 - crx + ox)} ${fmtPdfNum(y1)} ${fmtPdfNum(x1 - crx)} ${fmtPdfNum(y1)} c`,
    `${fmtPdfNum(x0 + crx)} ${fmtPdfNum(y1)} l`,
    `${fmtPdfNum(x0 + crx - ox)} ${fmtPdfNum(y1)} ${fmtPdfNum(x0)} ${fmtPdfNum(y1 - cry + oy)} ${fmtPdfNum(x0)} ${fmtPdfNum(y1 - cry)} c`,
    `${fmtPdfNum(x0)} ${fmtPdfNum(y0 + cry)} l`,
    `${fmtPdfNum(x0)} ${fmtPdfNum(y0 + cry - oy)} ${fmtPdfNum(x0 + crx - ox)} ${fmtPdfNum(y0)} ${fmtPdfNum(x0 + crx)} ${fmtPdfNum(y0)} c`,
    'h',
  ]
}

export function ellipsePdfOps(cx: number, cy: number, rx: number, ry: number): string[] {
  const ox = rx * KAPPA
  const oy = ry * KAPPA
  return [
    `${fmtPdfNum(cx + rx)} ${fmtPdfNum(cy)} m`,
    `${fmtPdfNum(cx + rx)} ${fmtPdfNum(cy + oy)} ${fmtPdfNum(cx + ox)} ${fmtPdfNum(cy + ry)} ${fmtPdfNum(cx)} ${fmtPdfNum(cy + ry)} c`,
    `${fmtPdfNum(cx - ox)} ${fmtPdfNum(cy + ry)} ${fmtPdfNum(cx - rx)} ${fmtPdfNum(cy + oy)} ${fmtPdfNum(cx - rx)} ${fmtPdfNum(cy)} c`,
    `${fmtPdfNum(cx - rx)} ${fmtPdfNum(cy - oy)} ${fmtPdfNum(cx - ox)} ${fmtPdfNum(cy - ry)} ${fmtPdfNum(cx)} ${fmtPdfNum(cy - ry)} c`,
    `${fmtPdfNum(cx + ox)} ${fmtPdfNum(cy - ry)} ${fmtPdfNum(cx + rx)} ${fmtPdfNum(cy - oy)} ${fmtPdfNum(cx + rx)} ${fmtPdfNum(cy)} c`,
    'h',
  ]
}

export function pointsToPdfOps(pointsAttr: string, close: boolean): string[] {
  const nums = pointsAttr.trim().split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite)
  if (nums.length < 4) return []
  const ops: string[] = [`${fmtPdfNum(nums[0])} ${fmtPdfNum(nums[1])} m`]
  for (let i = 2; i + 1 < nums.length; i += 2) {
    ops.push(`${fmtPdfNum(nums[i])} ${fmtPdfNum(nums[i + 1])} l`)
  }
  if (close) ops.push('h')
  return ops
}

export interface SvgPdfSink {
  pushRaw: (op: string) => void
  registerAlphaState: (fillAlpha: number, strokeAlpha: number) => string
  registerGradientShading: (gradient: SlideSceneGradient, bbox: { x: number; y: number; width: number; height: number }) => string | null
  emitText: (params: {
    text: string
    x: number
    baseline: number
    fontFamily: string
    fontSize: number
    bold: boolean
    italic: boolean
    color: RgbaColor
    anchor: 'start' | 'middle' | 'end'
    opacity: number
  }) => Promise<void>
}

interface SvgStyleState {
  color: string
  fill: string
  stroke: string
  strokeWidth: number
  strokeDasharray?: number[]
  strokeLinecap?: 'butt' | 'round' | 'square'
  strokeLinejoin?: 'miter' | 'round' | 'bevel'
  fillRule: 'nonzero' | 'evenodd'
  opacity: number
  fillOpacity: number
  strokeOpacity: number
  fontFamily: string
  fontSize: number
  bold: boolean
  italic: boolean
  textAnchor: 'start' | 'middle' | 'end'
  dominantBaseline: string
}

interface ParsedSvgGradient {
  type: 'linear' | 'radial'
  stops: Array<{ pos: number; color: string }>
  rotate: number
}

interface ParsedSvgMarker {
  node: tNode
  vbX: number
  vbY: number
  vbW: number
  vbH: number
  refX: number
  refY: number
  markerWidth: number
  markerHeight: number
  markerUnits: string
  orient: string
}

interface SimpleCssSelector {
  tag?: string
  id?: string
  classes: string[]
  attrs: Array<{ name: string; value?: string }>
  unsupported: boolean
}

interface ParsedCssRule {
  parts: Array<{ combinator: ' ' | '>'; sel: SimpleCssSelector }>
  specificity: number
  order: number
  decls: Record<string, string>
}

interface SvgDefs {
  gradients: Map<string, ParsedSvgGradient>
  clipPaths: Map<string, string[]>
  markers: Map<string, ParsedSvgMarker>
  cssRules: ParsedCssRule[]
}

function isElementNode(node: tNode | string): node is tNode {
  return typeof node === 'object' && node !== null && 'tagName' in node
}

function parseStyleString(raw?: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw) return out
  for (const part of raw.split(';')) {
    const colon = part.indexOf(':')
    if (colon <= 0) continue
    const k = part.slice(0, colon).trim().toLowerCase()
    const v = part.slice(colon + 1).replace(/\s*!important\s*$/i, '').trim()
    if (k && v) out[k] = v
  }
  return out
}

function stripCssAtRules(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    if (css[i] === '@') {
      while (i < css.length && css[i] !== '{' && css[i] !== ';') i++
      if (i < css.length && css[i] === ';') {
        i++
      }
      else if (i < css.length && css[i] === '{') {
        let depth = 0
        while (i < css.length) {
          if (css[i] === '{') depth++
          else if (css[i] === '}') {
            depth--
            if (depth <= 0) { i++; break }
          }
          i++
        }
      }
    }
    else {
      out += css[i++]
    }
  }
  return out
}

function parseSimpleSelector(raw: string): SimpleCssSelector {
  const sel: SimpleCssSelector = { classes: [], attrs: [], unsupported: false }
  let s = raw.trim()
  if (!s) {
    sel.unsupported = true
    return sel
  }
  // Handle pseudo-classes/elements: ignore rules targeting :hover/:root/::before etc.
  if (/:/.test(s)) {
    sel.unsupported = true
    return sel
  }
  // Extract [attr] or [attr="val"] tokens first
  s = s.replace(/\[\s*([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\s*\]/g, (_m, name: string, v1?: string, v2?: string, v3?: string) => {
    sel.attrs.push({ name: name.toLowerCase(), value: v1 ?? v2 ?? v3?.trim() })
    return ''
  })
  const tokenRe = /([#.]?)([a-zA-Z0-9_-]+|\*)/g
  let match: RegExpExecArray | null
  let consumed = 0
  while ((match = tokenRe.exec(s)) !== null) {
    consumed += match[0].length
    const prefix = match[1]
    const name = match[2]
    if (prefix === '#') sel.id = name
    else if (prefix === '.') sel.classes.push(name)
    else if (name !== '*') sel.tag = name.toLowerCase()
  }
  if (consumed !== s.length) sel.unsupported = true
  return sel
}

function parseCssSelector(raw: string): { parts: ParsedCssRule['parts']; specificity: number } | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('~') || trimmed.includes('+')) return null
  const normalized = trimmed.replace(/\s*>\s*/g, ' > ').replace(/\s+/g, ' ')
  const tokens = normalized.split(' ')
  const parts: ParsedCssRule['parts'] = []
  let combinator: ' ' | '>' = ' '
  let ids = 0
  let classes = 0
  let tags = 0
  for (const tok of tokens) {
    if (tok === '>') {
      combinator = '>'
      continue
    }
    const simple = parseSimpleSelector(tok)
    if (simple.unsupported) return null
    if (simple.id) ids++
    classes += simple.classes.length + simple.attrs.length
    if (simple.tag) tags++
    parts.push({ combinator, sel: simple })
    combinator = ' '
  }
  if (!parts.length) return null
  return { parts, specificity: ids * 10000 + classes * 100 + tags }
}

function parseSimpleCssBlock(css: string, target: ParsedCssRule[]) {
  const cleaned = stripCssAtRules(css.replace(/\/\*[\s\S]*?\*\//g, ''))
  const re = /([^{}]+)\{([^{}]+)\}/g
  let match: RegExpExecArray | null
  while ((match = re.exec(cleaned)) !== null) {
    const decls = parseStyleString(match[2])
    if (!Object.keys(decls).length) continue
    const selectors = match[1].split(',').map(s => s.trim()).filter(Boolean)
    for (const rawSel of selectors) {
      const parsed = parseCssSelector(rawSel)
      if (!parsed) continue
      target.push({
        parts: parsed.parts,
        specificity: parsed.specificity,
        order: target.length,
        decls,
      })
    }
  }
}

function matchesSimpleSelector(node: tNode, sel: SimpleCssSelector): boolean {
  if (sel.tag && node.tagName.toLowerCase() !== sel.tag) return false
  const attrs = node.attributes || {}
  if (sel.id && attrs.id !== sel.id) return false
  if (sel.classes.length) {
    const classList = (attrs.class || '').split(/\s+/).filter(Boolean)
    for (const cls of sel.classes) {
      if (!classList.includes(cls)) return false
    }
  }
  for (const a of sel.attrs) {
    const actual = attrs[a.name]
    if (actual === undefined) return false
    if (a.value !== undefined && actual !== a.value) return false
  }
  return true
}

function matchesCssRule(node: tNode, ancestors: tNode[], rule: ParsedCssRule): boolean {
  const parts = rule.parts
  if (!matchesSimpleSelector(node, parts[parts.length - 1].sel)) return false
  let ancIdx = ancestors.length - 1
  for (let p = parts.length - 2; p >= 0; p--) {
    const needDirectParent = parts[p + 1].combinator === '>'
    const targetSel = parts[p].sel
    if (needDirectParent) {
      if (ancIdx < 0 || !matchesSimpleSelector(ancestors[ancIdx], targetSel)) return false
      ancIdx--
    }
    else {
      let found = false
      while (ancIdx >= 0) {
        if (matchesSimpleSelector(ancestors[ancIdx], targetSel)) {
          found = true
          ancIdx--
          break
        }
        ancIdx--
      }
      if (!found) return false
    }
  }
  return true
}

function svgLengthAttr(attrs: Record<string, string> | undefined, name: string, fontSize: number, fallback = 0): number {
  const raw = attrs?.[name]
  if (raw == null || raw === '') return fallback
  const trimmed = raw.trim()
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(em|rem|px|pt|%)?$/i.exec(trimmed)
  if (!m) {
    const n = parseFloat(trimmed)
    return Number.isFinite(n) ? n : fallback
  }
  const val = parseFloat(m[1])
  if (!Number.isFinite(val)) return fallback
  const unit = (m[2] || '').toLowerCase()
  if (unit === 'em' || unit === 'rem') return val * fontSize
  if (unit === 'pt') return val * (4 / 3)
  return val
}

function extractTextContent(node: tNode): string {
  let out = ''
  for (const child of node.children || []) {
    if (typeof child === 'string') out += decodeXML(child)
    else if (isElementNode(child)) out += extractTextContent(child)
  }
  return out
}

function numAttr(attrs: Record<string, string> | undefined, name: string, fallback = 0): number {
  const raw = attrs?.[name]
  if (raw == null || raw === '') return fallback
  const n = parseFloat(raw)
  return Number.isFinite(n) ? n : fallback
}

function shapeOpsForNode(node: tNode): { ops: string[]; bbox: { x: number; y: number; width: number; height: number } } | null {
  const tag = node.tagName.toLowerCase()
  const attrs = node.attributes || {}
  if (tag === 'path') {
    const d = attrs.d || ''
    const ops = svgPathToPdfOps(d)
    return ops.length ? { ops, bbox: { x: 0, y: 0, width: 100, height: 100 } } : null
  }
  if (tag === 'rect') {
    const x = numAttr(attrs, 'x')
    const y = numAttr(attrs, 'y')
    const w = numAttr(attrs, 'width')
    const h = numAttr(attrs, 'height')
    if (!(w > 0) || !(h > 0)) return null
    const rx = numAttr(attrs, 'rx', numAttr(attrs, 'ry', 0))
    const ry = numAttr(attrs, 'ry', rx)
    return { ops: roundRectPdfOps(x, y, w, h, rx, ry), bbox: { x, y, width: w, height: h } }
  }
  if (tag === 'circle') {
    const cx = numAttr(attrs, 'cx')
    const cy = numAttr(attrs, 'cy')
    const r = numAttr(attrs, 'r')
    if (!(r > 0)) return null
    return { ops: ellipsePdfOps(cx, cy, r, r), bbox: { x: cx - r, y: cy - r, width: r * 2, height: r * 2 } }
  }
  if (tag === 'ellipse') {
    const cx = numAttr(attrs, 'cx')
    const cy = numAttr(attrs, 'cy')
    const rx = numAttr(attrs, 'rx')
    const ry = numAttr(attrs, 'ry')
    if (!(rx > 0) || !(ry > 0)) return null
    return { ops: ellipsePdfOps(cx, cy, rx, ry), bbox: { x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2 } }
  }
  if (tag === 'line') {
    const x1 = numAttr(attrs, 'x1')
    const y1 = numAttr(attrs, 'y1')
    const x2 = numAttr(attrs, 'x2')
    const y2 = numAttr(attrs, 'y2')
    return {
      ops: [`${fmtPdfNum(x1)} ${fmtPdfNum(y1)} m`, `${fmtPdfNum(x2)} ${fmtPdfNum(y2)} l`],
      bbox: { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) },
    }
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const ops = pointsToPdfOps(attrs.points || '', tag === 'polygon')
    return ops.length ? { ops, bbox: { x: 0, y: 0, width: 100, height: 100 } } : null
  }
  return null
}

function collectSvgDefs(node: tNode, defs: SvgDefs) {
  const tag = node.tagName.toLowerCase()
  const attrs = node.attributes || {}
  if (tag === 'style') {
    parseSimpleCssBlock(extractTextContent(node), defs.cssRules)
    return
  }
  if (tag === 'lineargradient' || tag === 'radialgradient') {
    const id = attrs.id
    if (id) {
      const stops: Array<{ pos: number; color: string }> = []
      for (const child of node.children || []) {
        if (!isElementNode(child) || child.tagName.toLowerCase() !== 'stop') continue
        const sa = child.attributes || {}
        const style = parseStyleString(sa.style)
        const offsetRaw = sa.offset || '0'
        const pos = offsetRaw.endsWith('%') ? parseFloat(offsetRaw) : parseFloat(offsetRaw) * 100
        const color = style['stop-color'] || sa['stop-color'] || '#000000'
        stops.push({ pos: Number.isFinite(pos) ? pos : 0, color })
      }
      const x1 = parseFloat(attrs.x1 || '0')
      const y1 = parseFloat(attrs.y1 || '0')
      const x2 = parseFloat(attrs.x2 || '1')
      const y2 = parseFloat(attrs.y2 || '0')
      const rotate = Math.atan2(y2 - y1, x2 - x1) * (180 / Math.PI)
      defs.gradients.set(id, {
        type: tag === 'radialgradient' ? 'radial' : 'linear',
        stops: stops.length ? stops : [{ pos: 0, color: '#000000' }],
        rotate: Number.isFinite(rotate) ? rotate : 0,
      })
    }
    return
  }
  if (tag === 'clippath') {
    const id = attrs.id
    if (id) {
      const ops: string[] = []
      for (const child of node.children || []) {
        if (!isElementNode(child)) continue
        const shape = shapeOpsForNode(child)
        if (shape) ops.push(...shape.ops)
      }
      if (ops.length) defs.clipPaths.set(id, ops)
    }
    return
  }
  if (tag === 'marker') {
    const id = attrs.id
    if (id) {
      let vbX = 0
      let vbY = 0
      let vbW = numAttr(attrs, 'markerWidth', 3)
      let vbH = numAttr(attrs, 'markerHeight', 3)
      if (attrs.viewBox) {
        const parts = attrs.viewBox.trim().split(/[\s,]+/).map(Number)
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
          ;[vbX, vbY, vbW, vbH] = parts
        }
      }
      defs.markers.set(id, {
        node,
        vbX,
        vbY,
        vbW: Math.max(0.001, vbW),
        vbH: Math.max(0.001, vbH),
        refX: numAttr(attrs, 'refX', 0),
        refY: numAttr(attrs, 'refY', 0),
        markerWidth: numAttr(attrs, 'markerWidth', 3),
        markerHeight: numAttr(attrs, 'markerHeight', 3),
        markerUnits: attrs.markerUnits || 'strokeWidth',
        orient: attrs.orient || '0',
      })
    }
    return
  }
  for (const child of node.children || []) {
    if (isElementNode(child)) collectSvgDefs(child, defs)
  }
}

function resolveNodeProps(node: tNode, ancestors: tNode[], defs: SvgDefs): Record<string, string> {
  const attrs = node.attributes || {}
  const props: Record<string, string> = {}
  // 1. Presentation attributes (lowest precedence in SVG/CSS cascade)
  for (const [k, v] of Object.entries(attrs)) {
    if (k !== 'style' && k !== 'class' && k !== 'id') props[k.toLowerCase()] = v
  }
  // 2. Matched stylesheet rules ordered by specificity then document order
  const matched: ParsedCssRule[] = []
  for (const rule of defs.cssRules) {
    if (matchesCssRule(node, ancestors, rule)) matched.push(rule)
  }
  if (matched.length > 1) {
    matched.sort((a, b) => (a.specificity - b.specificity) || (a.order - b.order))
  }
  for (const rule of matched) {
    Object.assign(props, rule.decls)
  }
  // 3. Inline `style="..."` (highest precedence)
  if (attrs.style) {
    Object.assign(props, parseStyleString(attrs.style))
  }
  return props
}

function deriveStyle(parent: SvgStyleState, props: Record<string, string>): SvgStyleState {
  const next: SvgStyleState = { ...parent }
  if (props.color !== undefined && props.color !== 'inherit') next.color = props.color
  if (props.fill !== undefined && props.fill !== 'inherit') {
    next.fill = props.fill.toLowerCase() === 'currentcolor' ? next.color : props.fill
  }
  if (props.stroke !== undefined && props.stroke !== 'inherit') {
    next.stroke = props.stroke.toLowerCase() === 'currentcolor' ? next.color : props.stroke
  }
  if (props['stroke-width'] !== undefined) {
    const sw = parseFloat(props['stroke-width'])
    if (Number.isFinite(sw)) next.strokeWidth = sw
  }
  if (props['stroke-dasharray'] !== undefined) {
    if (props['stroke-dasharray'] === 'none') next.strokeDasharray = undefined
    else {
      const dash = props['stroke-dasharray'].split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n) && n >= 0)
      if (!dash.length || dash.every(n => n === 0) || (dash.length === 2 && dash[1] === 0)) {
        next.strokeDasharray = undefined
      }
      else {
        next.strokeDasharray = dash
      }
    }
  }
  if (props['stroke-linecap'] === 'butt' || props['stroke-linecap'] === 'round' || props['stroke-linecap'] === 'square') {
    next.strokeLinecap = props['stroke-linecap']
  }
  if (props['stroke-linejoin'] === 'miter' || props['stroke-linejoin'] === 'round' || props['stroke-linejoin'] === 'bevel') {
    next.strokeLinejoin = props['stroke-linejoin']
  }
  if (props['fill-rule'] === 'evenodd' || props['fill-rule'] === 'nonzero') {
    next.fillRule = props['fill-rule']
  }
  if (props.opacity !== undefined) {
    const op = parseFloat(props.opacity)
    if (Number.isFinite(op)) next.opacity = parent.opacity * Math.max(0, Math.min(1, op))
  }
  if (props['fill-opacity'] !== undefined) {
    const op = parseFloat(props['fill-opacity'])
    if (Number.isFinite(op)) next.fillOpacity = Math.max(0, Math.min(1, op))
  }
  if (props['stroke-opacity'] !== undefined) {
    const op = parseFloat(props['stroke-opacity'])
    if (Number.isFinite(op)) next.strokeOpacity = Math.max(0, Math.min(1, op))
  }
  if (props['font-family']) next.fontFamily = props['font-family']
  if (props['font-size']) {
    const fs = parseFloat(props['font-size'])
    if (Number.isFinite(fs) && fs > 0) next.fontSize = fs
  }
  if (props['font-weight']) {
    const fw = props['font-weight']
    next.bold = fw === 'bold' || fw === 'bolder' || Number(fw) >= 600
  }
  if (props['font-style']) {
    next.italic = props['font-style'] === 'italic' || props['font-style'] === 'oblique'
  }
  if (props['text-anchor'] === 'start' || props['text-anchor'] === 'middle' || props['text-anchor'] === 'end') {
    next.textAnchor = props['text-anchor']
  }
  if (props['dominant-baseline']) {
    next.dominantBaseline = props['dominant-baseline']
  }
  return next
}

function urlRefId(value?: string): string | null {
  if (!value) return null
  const m = /url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/i.exec(value)
  return m ? m[1] : null
}

function extractPathEndpoints(node: tNode): {
  start?: { x: number; y: number; angle: number }
  end?: { x: number; y: number; angle: number }
} {
  const tag = node.tagName.toLowerCase()
  const attrs = node.attributes || {}
  if (tag === 'line') {
    const x1 = numAttr(attrs, 'x1')
    const y1 = numAttr(attrs, 'y1')
    const x2 = numAttr(attrs, 'x2')
    const y2 = numAttr(attrs, 'y2')
    const angle = Math.atan2(y2 - y1, x2 - x1)
    return { start: { x: x1, y: y1, angle }, end: { x: x2, y: y2, angle } }
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const nums = (attrs.points || '').trim().split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite)
    if (nums.length < 4) return {}
    const n = nums.length
    return {
      start: { x: nums[0], y: nums[1], angle: Math.atan2(nums[3] - nums[1], nums[2] - nums[0]) },
      end: { x: nums[n - 2], y: nums[n - 1], angle: Math.atan2(nums[n - 1] - nums[n - 3], nums[n - 2] - nums[n - 4]) },
    }
  }
  if (tag === 'path' && attrs.d) {
    try {
      const cmds = new SVGPathData(attrs.d).toAbs().normalizeHVZ(false, true, true).normalizeST().aToC().qtToC().commands
      let curX = 0
      let curY = 0
      let start: { x: number; y: number; angle: number } | undefined
      let end: { x: number; y: number; angle: number } | undefined
      for (const cmd of cmds) {
        if (cmd.type === SVGPathData.MOVE_TO) {
          curX = cmd.x
          curY = cmd.y
        }
        else if (cmd.type === SVGPathData.LINE_TO) {
          if (Math.hypot(cmd.x - curX, cmd.y - curY) > 1e-4) {
            const angle = Math.atan2(cmd.y - curY, cmd.x - curX)
            if (!start) start = { x: curX, y: curY, angle }
            end = { x: cmd.x, y: cmd.y, angle }
          }
          curX = cmd.x
          curY = cmd.y
        }
        else if (cmd.type === SVGPathData.CURVE_TO) {
          const sx = Math.hypot(cmd.x1 - curX, cmd.y1 - curY) > 1e-4 ? cmd.x1 : cmd.x2
          const sy = Math.hypot(cmd.x1 - curX, cmd.y1 - curY) > 1e-4 ? cmd.y1 : cmd.y2
          if (!start && Math.hypot(sx - curX, sy - curY) > 1e-4) {
            start = { x: curX, y: curY, angle: Math.atan2(sy - curY, sx - curX) }
          }
          const px = Math.hypot(cmd.x - cmd.x2, cmd.y - cmd.y2) > 1e-4 ? cmd.x2 : cmd.x1
          const py = Math.hypot(cmd.x - cmd.x2, cmd.y - cmd.y2) > 1e-4 ? cmd.y2 : cmd.y1
          if (Math.hypot(cmd.x - px, cmd.y - py) > 1e-4) {
            end = { x: cmd.x, y: cmd.y, angle: Math.atan2(cmd.y - py, cmd.x - px) }
          }
          curX = cmd.x
          curY = cmd.y
        }
      }
      return { start, end }
    }
    catch {
      return {}
    }
  }
  return {}
}

/**
 * Render an SVG string directly into native PDF vector graphics & selectable text.
 * Returns `false` if the SVG contains `<foreignObject>` or cannot be parsed cleanly
 * (signaling the caller to use `fallbackRaster` if available).
 */
export async function emitSvgToPdf(
  svgMarkup: string,
  targetWidth: number,
  targetHeight: number,
  sink: SvgPdfSink,
  defaultFontFamily = 'Inter',
): Promise<boolean> {
  if (!svgMarkup || svgMarkup.includes('<foreignObject')) return false
  let nodes: Array<tNode | string>
  try {
    nodes = parseXml(svgMarkup, { keepComments: false, keepWhitespace: true }) as Array<tNode | string>
  }
  catch {
    return false
  }
  const root = nodes.find(n => isElementNode(n) && n.tagName.toLowerCase() === 'svg') as tNode | undefined
  if (!root) return false

  const defs: SvgDefs = {
    gradients: new Map(),
    clipPaths: new Map(),
    markers: new Map(),
    cssRules: [],
  }
  collectSvgDefs(root, defs)

  const rootAttrs = root.attributes || {}
  let vbX = 0
  let vbY = 0
  let vbW = numAttr(rootAttrs, 'width', targetWidth)
  let vbH = numAttr(rootAttrs, 'height', targetHeight)
  if (rootAttrs.viewBox) {
    const parts = rootAttrs.viewBox.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      ;[vbX, vbY, vbW, vbH] = parts
    }
  }
  if (!(vbW > 0) || !(vbH > 0)) return false

  const sx = targetWidth / vbW
  const sy = targetHeight / vbH
  const par = (rootAttrs.preserveAspectRatio || '').trim()
  let scaleX = sx
  let scaleY = sy
  let offsetX = -vbX * sx
  let offsetY = -vbY * sy
  if (par && par !== 'none' && !par.includes('slice')) {
    const uniform = Math.min(sx, sy)
    scaleX = uniform
    scaleY = uniform
    offsetX = (targetWidth - vbW * uniform) / 2 - vbX * uniform
    offsetY = (targetHeight - vbH * uniform) / 2 - vbY * uniform
  }

  sink.pushRaw('q')
  sink.pushRaw(`${fmtPdfNum(scaleX)} 0 0 ${fmtPdfNum(scaleY)} ${fmtPdfNum(offsetX)} ${fmtPdfNum(offsetY)} cm`)

  const baseStyle: SvgStyleState = {
    color: '#000000',
    fill: '#000000',
    stroke: 'none',
    strokeWidth: 1,
    fillRule: 'nonzero',
    opacity: 1,
    fillOpacity: 1,
    strokeOpacity: 1,
    fontFamily: defaultFontFamily,
    fontSize: 12,
    bold: false,
    italic: false,
    textAnchor: 'start',
    dominantBaseline: 'alphabetic',
  }
  const rootStyle = deriveStyle(baseStyle, resolveNodeProps(root, [], defs))

  const renderMarker = async (
    marker: ParsedSvgMarker,
    pt: { x: number; y: number; angle: number },
    strokeWidth: number,
    isStart: boolean,
  ) => {
    const unitScale = marker.markerUnits === 'userSpaceOnUse' ? 1 : Math.max(0.5, strokeWidth)
    const sx = (marker.markerWidth * unitScale) / marker.vbW
    const sy = (marker.markerHeight * unitScale) / marker.vbH
    let angle = 0
    if (marker.orient === 'auto') angle = pt.angle
    else if (marker.orient === 'auto-start-reverse') angle = isStart ? pt.angle + Math.PI : pt.angle
    else {
      const deg = parseFloat(marker.orient)
      if (Number.isFinite(deg)) angle = (deg * Math.PI) / 180
    }
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const markerAncestors = [root, marker.node]
    const markerStyle = deriveStyle(rootStyle, resolveNodeProps(marker.node, [root], defs))
    sink.pushRaw('q')
    sink.pushRaw(`1 0 0 1 ${fmtPdfNum(pt.x)} ${fmtPdfNum(pt.y)} cm`)
    if (Math.abs(angle) > 1e-4) {
      sink.pushRaw(`${fmtPdfNum(cos)} ${fmtPdfNum(sin)} ${fmtPdfNum(-sin)} ${fmtPdfNum(cos)} 0 0 cm`)
    }
    sink.pushRaw(`${fmtPdfNum(sx)} 0 0 ${fmtPdfNum(sy)} ${fmtPdfNum(-marker.refX * sx)} ${fmtPdfNum(-marker.refY * sy)} cm`)
    for (const child of marker.node.children || []) {
      if (isElementNode(child)) await walk(child, markerStyle, markerAncestors)
    }
    sink.pushRaw('Q')
  }

  const walk = async (node: tNode, parentStyle: SvgStyleState, ancestors: tNode[]) => {
    const tag = node.tagName.toLowerCase()
    if (tag === 'defs' || tag === 'style' || tag === 'title' || tag === 'desc' || tag === 'metadata' || tag === 'clippath' || tag === 'marker' || tag === 'lineargradient' || tag === 'radialgradient' || tag === 'filter' || tag === 'script') {
      return
    }
    const props = resolveNodeProps(node, ancestors, defs)
    if (props.display === 'none' || props.visibility === 'hidden') return
    const style = deriveStyle(parentStyle, props)
    if (style.opacity <= 0.001) return

    const nextAncestors = [...ancestors, node]
    const transform = parseSvgTransform(props.transform)
    const clipId = urlRefId(props['clip-path'])
    const clipOps = clipId ? defs.clipPaths.get(clipId) : undefined
    const needsGroup = !!transform || !!clipOps

    if (needsGroup) {
      sink.pushRaw('q')
      if (transform) {
        sink.pushRaw(`${transform.map(fmtPdfNum).join(' ')} cm`)
      }
      if (clipOps?.length) {
        for (const op of clipOps) sink.pushRaw(op)
        sink.pushRaw('W n')
      }
    }

    if (tag === 'g' || tag === 'svg' || tag === 'a') {
      for (const child of node.children || []) {
        if (isElementNode(child)) await walk(child, style, nextAncestors)
      }
    }
    else if (tag === 'text') {
      const baseX = svgLengthAttr(node.attributes, 'x', style.fontSize, 0) + svgLengthAttr(node.attributes, 'dx', style.fontSize, 0)
      const baseY = svgLengthAttr(node.attributes, 'y', style.fontSize, 0) + svgLengthAttr(node.attributes, 'dy', style.fontSize, 0)
      const baselineShift = (db: string, size: number) => {
        if (db === 'central' || db === 'middle') return size * 0.35
        if (db === 'hanging' || db === 'text-before-edge' || db === 'top') return size * 0.8
        if (db === 'text-after-edge' || db === 'bottom') return -size * 0.2
        return 0
      }
      const fillCol = parseCssColor(style.fill)
      const tspans = (node.children || []).filter(c => isElementNode(c) && c.tagName.toLowerCase() === 'tspan') as tNode[]
      if (tspans.length) {
        let curX = baseX
        let curY = baseY
        for (const ts of tspans) {
          const tsProps = resolveNodeProps(ts, nextAncestors, defs)
          const tsStyle = deriveStyle(style, tsProps)
          const tsColor = parseCssColor(tsStyle.fill) || fillCol
          const fs = tsStyle.fontSize
          if (ts.attributes?.x !== undefined) curX = svgLengthAttr(ts.attributes, 'x', fs, curX)
          if (ts.attributes?.dx !== undefined) curX += svgLengthAttr(ts.attributes, 'dx', fs, 0)
          if (ts.attributes?.y !== undefined) curY = svgLengthAttr(ts.attributes, 'y', fs, curY)
          if (ts.attributes?.dy !== undefined) curY += svgLengthAttr(ts.attributes, 'dy', fs, 0)
          const text = extractTextContent(ts)
          if (!text.trim() || !tsColor) continue
          await sink.emitText({
            text,
            x: curX,
            baseline: curY + baselineShift(tsStyle.dominantBaseline, fs),
            fontFamily: tsStyle.fontFamily,
            fontSize: fs,
            bold: tsStyle.bold,
            italic: tsStyle.italic,
            color: tsColor,
            anchor: tsStyle.textAnchor,
            opacity: tsStyle.opacity * tsStyle.fillOpacity * tsColor.a,
          })
        }
      }
      else {
        const text = extractTextContent(node)
        if (text.trim() && fillCol) {
          await sink.emitText({
            text,
            x: baseX,
            baseline: baseY + baselineShift(style.dominantBaseline, style.fontSize),
            fontFamily: style.fontFamily,
            fontSize: style.fontSize,
            bold: style.bold,
            italic: style.italic,
            color: fillCol,
            anchor: style.textAnchor,
            opacity: style.opacity * style.fillOpacity * fillCol.a,
          })
        }
      }
    }
    else {
      const shape = shapeOpsForNode(node)
      if (shape) {
        const gradId = urlRefId(style.fill)
        const parsedGrad = gradId ? defs.gradients.get(gradId) : undefined
        const fillCol = !parsedGrad ? parseCssColor(style.fill) : null
        const strokeCol = style.strokeWidth > 0 ? parseCssColor(style.stroke) : null
        const hasFill = !!parsedGrad || !!fillCol
        const hasStroke = !!strokeCol && style.strokeWidth > 0

        if (hasFill || hasStroke) {
          sink.pushRaw('q')
          const fillAlpha = style.opacity * style.fillOpacity * (fillCol?.a ?? 1)
          const strokeAlpha = style.opacity * style.strokeOpacity * (strokeCol?.a ?? 1)
          if (fillAlpha < 0.999 || strokeAlpha < 0.999) {
            const gs = sink.registerAlphaState(fillAlpha, strokeAlpha)
            sink.pushRaw(`/${gs} gs`)
          }

          if (parsedGrad) {
            const sh = sink.registerGradientShading(
              {
                type: parsedGrad.type,
                rotate: parsedGrad.rotate,
                stops: parsedGrad.stops,
                width: Math.max(1, shape.bbox.width),
                height: Math.max(1, shape.bbox.height),
              },
              shape.bbox,
            )
            if (sh) {
              sink.pushRaw('q')
              for (const op of shape.ops) sink.pushRaw(op)
              sink.pushRaw(style.fillRule === 'evenodd' ? 'W* n' : 'W n')
              sink.pushRaw(`/${sh} sh`)
              sink.pushRaw('Q')
            }
          }

          if (fillCol) {
            sink.pushRaw(`${fmtPdfNum(fillCol.r)} ${fmtPdfNum(fillCol.g)} ${fmtPdfNum(fillCol.b)} rg`)
          }
          if (hasStroke && strokeCol) {
            sink.pushRaw(`${fmtPdfNum(strokeCol.r)} ${fmtPdfNum(strokeCol.g)} ${fmtPdfNum(strokeCol.b)} RG`)
            sink.pushRaw(`${fmtPdfNum(style.strokeWidth)} w`)
            if (style.strokeLinecap) {
              sink.pushRaw(`${style.strokeLinecap === 'round' ? 1 : style.strokeLinecap === 'square' ? 2 : 0} J`)
            }
            if (style.strokeLinejoin) {
              sink.pushRaw(`${style.strokeLinejoin === 'round' ? 1 : style.strokeLinejoin === 'bevel' ? 2 : 0} j`)
            }
            if (style.strokeDasharray?.length) {
              sink.pushRaw(`[${style.strokeDasharray.map(fmtPdfNum).join(' ')}] 0 d`)
            }
          }

          if (fillCol || hasStroke) {
            for (const op of shape.ops) sink.pushRaw(op)
            if (fillCol && hasStroke) sink.pushRaw(style.fillRule === 'evenodd' ? 'B*' : 'B')
            else if (fillCol) sink.pushRaw(style.fillRule === 'evenodd' ? 'f*' : 'f')
            else sink.pushRaw('S')
          }
          sink.pushRaw('Q')
        }

        const startMarkerId = urlRefId(props['marker-start'])
        const endMarkerId = urlRefId(props['marker-end'])
        if (startMarkerId || endMarkerId) {
          const endpoints = extractPathEndpoints(node)
          if (startMarkerId && endpoints.start) {
            const m = defs.markers.get(startMarkerId)
            if (m) await renderMarker(m, endpoints.start, style.strokeWidth, true)
          }
          if (endMarkerId && endpoints.end) {
            const m = defs.markers.get(endMarkerId)
            if (m) await renderMarker(m, endpoints.end, style.strokeWidth, false)
          }
        }
      }
    }

    if (needsGroup) {
      sink.pushRaw('Q')
    }
  }

  for (const child of root.children || []) {
    if (isElementNode(child)) await walk(child, rootStyle, [root])
  }

  sink.pushRaw('Q')
  return true
}

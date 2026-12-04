import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

/**
 * Reading stored text HTML back: the dominant run style of a text box and its
 * content as Markdown. Pure parse5, no DOM and no math engine, so hosts and
 * servers can use it without the editor bundle (`fika-editor/text/html`).
 */

/** Typographic run style applied on top of Markdown-rendered HTML. */
export interface TextRunStyle {
  /** Font size in px (the deck's canvas px). */
  fontSize?: number;
  /** CSS font-family name, e.g. "Calibri". */
  fontName?: string;
  /** CSS color (hex / rgb). */
  color?: string;
  bold?: boolean;
  align?: 'left' | 'center' | 'right' | 'justify';
  /** Optional list marker color applied to `<ul>`/`<ol>` (defaults to `color`). */
  markerColor?: string;
  /** Optional CSS `padding-left` preserved on `<ul>`/`<ol>` (e.g. `0.4em`). */
  listPaddingLeft?: string;
  /** Optional CSS `list-style-position` preserved on `<ul>`/`<ol>` (e.g. `outside`). */
  listStylePosition?: string;
  /** Optional CSS `margin` preserved on `<ul>`/`<ol>` (e.g. `0`). */
  listMargin?: string;
}

export interface TextElementStyleDefaults {
  defaultFontName?: string;
  defaultColor?: string;
}

export const LIST_TAGS = new Set(['ul', 'ol']);
const SKIP_EXTRACT_TAGS = new Set(['style', 'script']);
const MATH_CONTAINER_TAGS = new Set(['eq', 'math']);

type P5Node = DefaultTreeAdapterTypes.ChildNode;
type P5Element = DefaultTreeAdapterTypes.Element;

export function isElement(node: P5Node): node is P5Element {
  return defaultTreeAdapter.isElementNode(node);
}

export function getAttr(el: P5Element, name: string): string | undefined {
  return el.attrs.find(a => a.name === name)?.value;
}

function parseInlineStyle(styleAttr: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!styleAttr) return result;
  for (const rawDecl of styleAttr.split(';')) {
    const colon = rawDecl.indexOf(':');
    if (colon <= 0) continue;
    const prop = rawDecl.slice(0, colon).trim().toLowerCase();
    const val = rawDecl.slice(colon + 1).trim();
    if (prop && val) result.set(prop, val);
  }
  return result;
}

function parseFontSizePx(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const pxMatch = /(?:calc\(var\(--text-fit-scale,\s*1\)\s*\*\s*)?([0-9]+(?:\.[0-9]+)?)px/i.exec(raw);
  if (pxMatch) {
    const n = Number(pxMatch[1]);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  const ptMatch = /^([0-9]+(?:\.[0-9]+)?)pt$/i.exec(raw.trim());
  if (ptMatch) {
    const n = Number(ptMatch[1]) * (4 / 3);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function cleanFontName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const first = raw.split(',')[0]?.trim().replace(/^["']|["']$/g, '').trim();
  if (!first || /^(?:inherit|initial|unset)$/i.test(first)) return undefined;
  return first;
}

function cleanCssColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:inherit|initial|unset|transparent|currentcolor)$/i.test(trimmed)) return undefined;
  return trimmed;
}

function parseFontWeightBold(raw: string | undefined): boolean | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'bold' || trimmed === 'bolder') return true;
  if (trimmed === 'normal' || trimmed === 'lighter') return false;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) return numeric >= 600;
  return undefined;
}

function parseTextAlign(raw: string | undefined): TextRunStyle['align'] | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'left' || trimmed === 'center' || trimmed === 'right' || trimmed === 'justify') return trimmed;
  if (trimmed === 'start') return 'left';
  if (trimmed === 'end') return 'right';
  return undefined;
}

export function isMathElement(el: P5Element): boolean {
  if (MATH_CONTAINER_TAGS.has(el.tagName)) return true;
  const cls = getAttr(el, 'class') ?? '';
  if (/\b(?:fika-math|ML__mathlive)\b/.test(cls)) return true;
  return getAttr(el, 'data-latex') !== undefined || getAttr(el, 'data-math-latex') !== undefined || getAttr(el, 'data-fika-math') !== undefined;
}

function bumpWeight<K>(counter: Map<K, number>, key: K | undefined, weight: number): void {
  if (key === undefined || weight <= 0) return;
  counter.set(key, (counter.get(key) ?? 0) + weight);
}

function mostWeightedKey<K>(counter: Map<K, number>): K | undefined {
  let best: K | undefined;
  let bestWeight = 0;
  for (const [key, weight] of counter) {
    if (weight > bestWeight) {
      best = key;
      bestWeight = weight;
    }
  }
  return best;
}

/**
 * Extract the dominant existing typographic run style from an element's HTML
 * content (and optional element defaults), including list container styling
 * (`markerColor`, `listPaddingLeft`, `listStylePosition`, `listMargin`).
 *
 * Used by `text.setMarkdown` so replacing copy on an already-styled element
 * preserves its font size, font family, color, alignment, whole-run boldness,
 * and list marker styling when `payload.style` omits them.
 */
export function extractDominantTextRunStyle(
  htmlText: string | undefined,
  elementDefaults?: TextElementStyleDefaults,
): TextRunStyle {
  const fontSizeCounts = new Map<number, number>();
  const fontNameCounts = new Map<string, number>();
  const colorCounts = new Map<string, number>();
  const alignCounts = new Map<NonNullable<TextRunStyle['align']>, number>();
  let totalTextWeight = 0;
  let boldTextWeight = 0;

  let fallbackFontSize: number | undefined;
  let fallbackFontName: string | undefined;
  let fallbackColor: string | undefined;
  let fallbackAlign: TextRunStyle['align'] | undefined;
  let fallbackBold: boolean | undefined;

  let listMarkerColor: string | undefined;
  let listPaddingLeft: string | undefined;
  let listStylePosition: string | undefined;
  let listMargin: string | undefined;

  interface WalkContext {
    fontSize?: number;
    fontName?: string;
    color?: string;
    bold?: boolean;
    align?: TextRunStyle['align'];
  }

  const recordRun = (ctx: WalkContext, weight: number) => {
    if (weight <= 0) return;
    totalTextWeight += weight;
    if (ctx.bold) boldTextWeight += weight;
    bumpWeight(fontSizeCounts, ctx.fontSize, weight);
    bumpWeight(fontNameCounts, ctx.fontName, weight);
    bumpWeight(colorCounts, ctx.color, weight);
    bumpWeight(alignCounts, ctx.align, weight);
  };

  const walk = (node: P5Node, ctx: WalkContext) => {
    if (defaultTreeAdapter.isTextNode(node)) {
      const weight = node.value.replace(/\s+/g, '').length;
      recordRun(ctx, weight);
      return;
    }
    if (!isElement(node)) return;
    const tag = node.tagName;
    if (SKIP_EXTRACT_TAGS.has(tag)) return;
    if (isMathElement(node)) {
      // Treat rendered math as an atomic inline token inheriting outer run styles
      // so MathLive internal spans (e.g. KaTeX_Main) never pollute dominant style.
      recordRun(ctx, 1);
      return;
    }

    const css = parseInlineStyle(getAttr(node, 'style'));
    const nextCtx: WalkContext = { ...ctx };

    const fontSize = parseFontSizePx(css.get('font-size'));
    if (fontSize !== undefined) {
      nextCtx.fontSize = fontSize;
      if (fallbackFontSize === undefined) fallbackFontSize = fontSize;
    }

    const fontName = cleanFontName(css.get('font-family'));
    if (fontName !== undefined) {
      nextCtx.fontName = fontName;
      if (fallbackFontName === undefined) fallbackFontName = fontName;
    }

    const color = cleanCssColor(css.get('color'));
    if (color !== undefined) {
      nextCtx.color = color;
      if (!LIST_TAGS.has(tag) && fallbackColor === undefined) fallbackColor = color;
    }

    const align = parseTextAlign(css.get('text-align'));
    if (align !== undefined) {
      nextCtx.align = align;
      if (fallbackAlign === undefined) fallbackAlign = align;
    }

    if (tag === 'strong' || tag === 'b') {
      nextCtx.bold = true;
      if (fallbackBold === undefined) fallbackBold = true;
    }
    const weightBold = parseFontWeightBold(css.get('font-weight'));
    if (weightBold !== undefined) {
      nextCtx.bold = weightBold;
      if (fallbackBold === undefined) fallbackBold = weightBold;
    }

    if (LIST_TAGS.has(tag)) {
      if (listMarkerColor === undefined && color !== undefined) listMarkerColor = color;
      if (listPaddingLeft === undefined) {
        const paddingLeft = css.get('padding-left')?.trim();
        if (paddingLeft) listPaddingLeft = paddingLeft;
      }
      if (listStylePosition === undefined) {
        const position = css.get('list-style-position')?.trim();
        if (position) listStylePosition = position;
      }
      if (listMargin === undefined) {
        const margin = css.get('margin')?.trim();
        if (margin) listMargin = margin;
      }
    }

    for (const child of node.childNodes) walk(child, nextCtx);
  };

  if (htmlText?.trim()) {
    const fragment = parseFragment(htmlText);
    for (const child of fragment.childNodes) walk(child, {});
  }

  const fontSize = mostWeightedKey(fontSizeCounts) ?? fallbackFontSize;
  const fontName = mostWeightedKey(fontNameCounts) ?? fallbackFontName ?? cleanFontName(elementDefaults?.defaultFontName);
  const color = mostWeightedKey(colorCounts) ?? fallbackColor ?? listMarkerColor ?? cleanCssColor(elementDefaults?.defaultColor);
  const align = mostWeightedKey(alignCounts) ?? fallbackAlign;
  const bold = totalTextWeight > 0
    ? (boldTextWeight === totalTextWeight ? true : undefined)
    : (fallbackBold ? true : undefined);

  const style: TextRunStyle = {};
  if (fontSize !== undefined) style.fontSize = fontSize;
  if (fontName !== undefined) style.fontName = fontName;
  if (color !== undefined) style.color = color;
  if (bold) style.bold = true;
  if (align !== undefined) style.align = align;
  if (listMarkerColor && (!color || listMarkerColor.toLowerCase() !== color.toLowerCase())) {
    style.markerColor = listMarkerColor;
  }
  if (listPaddingLeft) style.listPaddingLeft = listPaddingLeft;
  if (listStylePosition) style.listStylePosition = listStylePosition;
  if (listMargin) style.listMargin = listMargin;

  return style;
}

// ---------------------------------------------------------------------------
// HTML → Markdown: the inverse of the Markdown dialect `text.setMarkdown`
// renders (CommonMark, breaks on single newlines, linkify, `$…$` math,
// `\$` literal dollars). A read that reports a text box as this Markdown can
// be written back with `text.setMarkdown` without losing links, list
// structure or inline emphasis. Colours, sizes and fonts are run style, not
// Markdown: `extractDominantTextRunStyle` reports those.
// ---------------------------------------------------------------------------

export interface HtmlToMarkdownOptions {
  /** Stop after this many visible characters (a link's URL does not count). */
  maxTextLength?: number;
}

export interface HtmlMarkdown {
  markdown: string;
  /** Visible characters of the whole text (whitespace collapsed). */
  textLength: number;
  /** True when `maxTextLength` cut the text. */
  truncated: boolean;
}

interface Marks { href?: string; bold: boolean; italic: boolean; strike: boolean }
type Segment =
  | { kind: 'text'; value: string; marks: Marks }
  | { kind: 'raw'; value: string; marks: Marks; length: number }
  | { kind: 'br' };

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const BLOCK_TAGS = new Set(['p', 'div', 'ul', 'ol', 'li', 'blockquote', 'pre', 'hr', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'section', 'article', ...HEADING_TAGS]);
const NO_MARKS: Marks = { bold: false, italic: false, strike: false };

function collapse(text: string): string {
  return text.replace(/[\s ]+/g, ' ');
}

function visibleLength(node: P5Node): number {
  if (defaultTreeAdapter.isTextNode(node)) return collapse(node.value).trim().length;
  if (!isElement(node) || SKIP_EXTRACT_TAGS.has(node.tagName)) return 0;
  const latex = mathLatex(node);
  if (latex !== undefined) return latex.length;
  return node.childNodes.reduce((sum, child) => sum + visibleLength(child), 0);
}

function mathLatex(el: P5Element): string | undefined {
  return getAttr(el, 'data-latex') ?? getAttr(el, 'data-math-latex');
}

function isBoldElement(el: P5Element, css: Map<string, string>): boolean {
  return el.tagName === 'strong' || el.tagName === 'b' || parseFontWeightBold(css.get('font-weight')) === true;
}

/** Every visible run is bold: boldness is the box's run style, not emphasis. */
function entirelyBold(nodes: P5Node[]): boolean {
  let total = 0;
  let bold = 0;
  const walk = (node: P5Node, inBold: boolean) => {
    if (defaultTreeAdapter.isTextNode(node)) {
      const weight = node.value.replace(/\s+/g, '').length;
      total += weight;
      if (inBold) bold += weight;
      return;
    }
    if (!isElement(node) || SKIP_EXTRACT_TAGS.has(node.tagName)) return;
    const css = parseInlineStyle(getAttr(node, 'style'));
    const weight = parseFontWeightBold(css.get('font-weight'));
    const next = weight === false ? false : inBold || isBoldElement(node, css);
    for (const child of node.childNodes) walk(child, next);
  };
  for (const node of nodes) walk(node, false);
  return total > 0 && bold === total;
}

/** Escapes text so the Markdown parser reads it back as the same characters. */
function escapeMarkdownText(text: string, escapeDollars: boolean): string {
  let out = text
    .replace(/\\/g, '\\\\')
    .replace(/([*\x60])/g, '\\$1')
    .replace(/~~/g, '\\~\\~')
    .replace(/\](?=[([])/g, '\\]')
    .replace(/&(?=#?[a-z0-9]+;)/gi, '\\&')
    .replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (match) => match.replace('_', '\\_'));
  if (escapeDollars) out = out.replace(/\$/g, '\\$');
  return out;
}

/** A line that would start a list, heading, quote or rule keeps its text. */
function escapeLineStart(line: string): string {
  const match = /^(\s*)(?:([#>+-])|(\d+)([.)]))(?=\s|$)/.exec(line);
  if (match) {
    const [, indent, sign, digits, delimiter] = match;
    if (sign) return indent + '\\' + line.slice(indent.length);
    return indent + digits + '\\' + delimiter + line.slice(indent.length + digits.length + 1);
  }
  return /^\s*(?:={2,}|-{2,})\s*$/.test(line) ? line.replace(/([=-])/, '\\$1') : line;
}

function sameMarks(a: Marks, b: Marks): boolean {
  return a.href === b.href && a.bold === b.bold && a.italic === b.italic && a.strike === b.strike;
}

class MarkdownWriter {
  budget: number;
  truncated = false;
  constructor(limit: number, readonly suppressBold: boolean, readonly escapeDollars: boolean) {
    this.budget = limit;
  }

  get done(): boolean {
    return this.truncated;
  }

  /** Inline nodes → segments, consuming the text budget. */
  segments(nodes: P5Node[], marks: Marks, out: Segment[] = []): Segment[] {
    for (const node of nodes) {
      if (this.truncated) break;
      if (defaultTreeAdapter.isTextNode(node)) {
        let value = collapse(node.value);
        if (!value) continue;
        const visible = value.trim().length;
        if (visible > this.budget) {
          value = value.slice(0, value.length - value.trimStart().length + this.budget).trimEnd();
          this.truncated = true;
        }
        this.budget -= Math.min(visible, this.budget);
        out.push({ kind: 'text', value, marks });
        continue;
      }
      if (!isElement(node) || SKIP_EXTRACT_TAGS.has(node.tagName)) continue;
      const tag = node.tagName;
      if (tag === 'br') {
        out.push({ kind: 'br' });
        continue;
      }
      const latex = mathLatex(node);
      if (latex !== undefined) {
        const display = getAttr(node, 'data-display') === 'true';
        const value = display ? '$$' + latex + '$$' : '$' + latex + '$';
        if (latex.length > this.budget) {
          this.truncated = true;
          break;
        }
        this.budget -= latex.length;
        out.push({ kind: 'raw', value, marks, length: latex.length });
        continue;
      }
      if (getAttr(node, 'data-literal-dollar') !== undefined) {
        if (this.budget < 1) {
          this.truncated = true;
          break;
        }
        this.budget -= 1;
        out.push({ kind: 'raw', value: '\\$', marks, length: 1 });
        continue;
      }
      if (tag === 'code') {
        const code = collapse(textContent(node));
        if (code.length > this.budget) {
          this.truncated = true;
          break;
        }
        this.budget -= code.length;
        const fence = code.includes('\x60') ? '\x60\x60' : '\x60';
        out.push({ kind: 'raw', value: fence + (fence.length > 1 ? ' ' + code + ' ' : code) + fence, marks, length: code.length });
        continue;
      }
      const css = parseInlineStyle(getAttr(node, 'style'));
      const weight = parseFontWeightBold(css.get('font-weight'));
      const next: Marks = { ...marks };
      if (weight === false) next.bold = false;
      else if (!this.suppressBold && isBoldElement(node, css)) next.bold = true;
      const fontStyle = css.get('font-style')?.toLowerCase();
      if (tag === 'em' || tag === 'i' || fontStyle === 'italic' || fontStyle === 'oblique') next.italic = true;
      else if (fontStyle === 'normal') next.italic = false;
      if (tag === 's' || tag === 'del' || tag === 'strike' || /line-through/i.test(css.get('text-decoration') ?? '')) next.strike = true;
      const href = tag === 'a' ? getAttr(node, 'href')?.trim() : undefined;
      if (href && !marks.href) next.href = href;
      this.segments(node.childNodes, next, out);
    }
    return out;
  }

  /** Segments → Markdown lines (one per `<br>`). */
  inline(segments: Segment[]): string {
    const lines: string[] = [];
    let line = '';
    let open: Marks = NO_MARKS;
    let linkStart = -1;
    let linkText = '';
    const pad = () => /\s+$/.exec(line)?.[0] ?? '';
    const close = (keep: Marks) => {
      const trailing = pad();
      if (trailing) line = line.slice(0, -trailing.length);
      if (open.strike) line += '~~';
      if (open.italic) line += '*';
      if (open.bold) line += '**';
      const keepLink = !!open.href && keep.href === open.href;
      if (open.href && !keepLink) {
        // A link whose text is its own URL stays a bare (linkified) URL.
        if (linkText.trim() === open.href && linkStart >= 0) line = line.slice(0, linkStart) + open.href;
        else line += '](' + linkDestination(open.href) + ')';
        linkStart = -1;
        linkText = '';
      }
      open = { href: keepLink ? open.href : undefined, bold: false, italic: false, strike: false };
      line += trailing;
    };
    const openTo = (marks: Marks) => {
      if (marks.href && !open.href) {
        line += '[';
        linkStart = line.length - 1;
        linkText = '';
      }
      if (marks.bold) line += '**';
      if (marks.italic) line += '*';
      if (marks.strike) line += '~~';
      open = marks;
    };
    const flushLine = () => {
      close(NO_MARKS);
      lines.push(line.trim());
      line = '';
    };
    for (const segment of segments) {
      if (segment.kind === 'br') {
        flushLine();
        continue;
      }
      let value = segment.value;
      if (segment.kind === 'text') {
        // Collapse whitespace across segment boundaries.
        if (/\s$/.test(line) || !line) value = value.replace(/^\s+/, '');
        if (!value) continue;
      }
      if (!sameMarks(open, segment.marks)) {
        close(segment.marks);
        const leading = /^\s+/.exec(value)?.[0] ?? '';
        if (leading) {
          line += leading;
          value = value.slice(leading.length);
        }
        openTo(segment.marks);
      }
      const written = segment.kind === 'text' ? escapeMarkdownText(value, this.escapeDollars) : value;
      if (open.href) linkText += segment.kind === 'text' ? value : written;
      line += written;
    }
    flushLine();
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    while (lines.length && !lines[0]) lines.shift();
    return lines.map(escapeLineStart).join('\n');
  }

  /** Block-level nodes → Markdown blocks. */
  blocks(nodes: P5Node[]): string[] {
    const out: string[] = [];
    let pending: P5Node[] = [];
    const flush = () => {
      if (pending.length) {
        const text = this.inline(this.segments(pending, NO_MARKS));
        if (text) out.push(text);
      }
      pending = [];
    };
    for (const node of nodes) {
      if (this.truncated) break;
      if (!isElement(node) || !BLOCK_TAGS.has(node.tagName)) {
        pending.push(node);
        continue;
      }
      flush();
      if (this.truncated) break;
      const tag = node.tagName;
      if (tag === 'ul' || tag === 'ol') {
        const list = this.list(node);
        if (list) out.push(list);
      } else if (HEADING_TAGS.has(tag)) {
        const text = this.inline(this.segments(node.childNodes, NO_MARKS));
        if (text) out.push('#'.repeat(Number(tag[1])) + ' ' + text.replace(/\n/g, ' '));
      } else if (tag === 'blockquote') {
        const inner = this.blocks(node.childNodes).join('\n\n');
        if (inner) out.push(inner.split('\n').map(line => (line ? '> ' + line : '>')).join('\n'));
      } else if (tag === 'pre') {
        const code = textContent(node).replace(/\n$/, '');
        const length = code.length;
        if (length > this.budget) this.truncated = true;
        else {
          this.budget -= length;
          out.push('\x60\x60\x60\n' + code + '\n\x60\x60\x60');
        }
      } else if (tag === 'hr') {
        out.push('---');
      } else if (tag === 'p') {
        const text = this.inline(this.segments(node.childNodes, NO_MARKS));
        if (text) out.push(text);
      } else {
        out.push(...this.blocks(node.childNodes));
      }
    }
    flush();
    return out;
  }

  list(node: P5Element): string {
    const ordered = node.tagName === 'ol';
    let number = Number(getAttr(node, 'start') ?? '1');
    if (!Number.isFinite(number)) number = 1;
    const items: string[] = [];
    for (const child of node.childNodes) {
      if (this.truncated) break;
      if (!isElement(child) || child.tagName !== 'li') continue;
      const marker = ordered ? number + '. ' : '- ';
      number += 1;
      const body = this.blocks(child.childNodes).join('\n');
      if (!body && this.truncated) break;
      const indent = ' '.repeat(marker.length);
      items.push(marker + body.split('\n').map((line, i) => (i === 0 || !line ? line : indent + line)).join('\n'));
    }
    return items.join('\n');
  }
}

function textContent(node: P5Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value;
  if (!isElement(node)) return '';
  if (node.tagName === 'br') return '\n';
  return node.childNodes.map(textContent).join('');
}

function linkDestination(href: string): string {
  return /[\s()<>]/.test(href) ? '<' + href.replace(/[<>]/g, encodeURIComponent) + '>' : href;
}

function countDollars(node: P5Node): number {
  if (defaultTreeAdapter.isTextNode(node)) return (node.value.match(/\$/g) ?? []).length;
  if (!isElement(node) || mathLatex(node) !== undefined || getAttr(node, 'data-literal-dollar') !== undefined) return 0;
  return node.childNodes.reduce((sum, child) => sum + countDollars(child), 0);
}

/**
 * Stored text HTML as the Markdown `text.setMarkdown` parses back into the
 * same structure: paragraphs, `<br>` lines, bullet / numbered lists (nested),
 * headings, links, bold / italic / strikethrough, code and math. Text with no
 * rich structure comes back as plain text. A box that is bold throughout
 * reports no `**`: that boldness is its run style.
 */
export function htmlToMarkdown(htmlText: string | undefined | null, options: HtmlToMarkdownOptions = {}): HtmlMarkdown {
  if (!htmlText?.trim()) return { markdown: '', textLength: 0, truncated: false };
  const fragment = parseFragment(htmlText);
  const nodes = fragment.childNodes;
  const textLength = nodes.reduce((sum, node) => sum + visibleLength(node), 0);
  const limit = options.maxTextLength !== undefined && Number.isFinite(options.maxTextLength)
    ? Math.max(0, Math.floor(options.maxTextLength))
    : Number.POSITIVE_INFINITY;
  const dollars = nodes.reduce((sum, node) => sum + countDollars(node), 0);
  const writer = new MarkdownWriter(limit, entirelyBold(nodes), dollars > 1);
  const markdown = writer.blocks(nodes).join('\n\n');
  return { markdown, textLength, truncated: writer.truncated };
}

/**
 * LaTeX → MathML (MathLive) → OMML (mathml2omml-plus) for native PowerPoint equations.
 * No hand-rolled math grammar — conversion is entirely library-based.
 */

import tinycolor from 'tinycolor2';
import { mml2ommlLines } from 'mathml2omml-plus';
import { parseXml, XmlElement, XmlText, type XmlNode } from '@rgrove/parse-xml';
import { convertLatexToMathMlSync, ensureMathliveReady } from '@/utils/math';
const MATH_NS = 'http://www.w3.org/1998/Math/MathML';

/**
 * Characters XML 1.0 forbids anywhere in a document: C0 controls other than
 * TAB / LF / CR, the non-characters U+FFFE / U+FFFF and unpaired surrogates.
 * Model-authored LaTeX occasionally carries one (a stray `\u0005` where
 * `\text` was meant); pptxgenjs rejects the run and the whole export fails.
 */
// oxlint-disable-next-line no-control-regex
const XML_ILLEGAL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Drop every character that cannot appear in an XML 1.0 document. */
export function stripXmlIllegalChars(text: string): string {
  return text.replace(XML_ILLEGAL_CHARS, '');
}

/**
 * Well-formedness check mirroring the one pptxgenjs runs on `options.omml`
 * (strict XML 1.0 via `@rgrove/parse-xml` around a synthetic root). Returns
 * the first problem, or null when the fragment is safe to embed.
 */
export function validateOmmlFragment(omml: string): string | null {
  try {
    parseXml(`<x>${omml}</x>`);
    return null;
  } catch (error) {
    return (error as Error).message.split('\n')[0] || 'malformed XML';
  }
}
/** `<m:oMath …>`, its content and `</m:oMath>`. */
const OMATH_CONTENT_RE = /^(<m:oMath[^>]*>)([\s\S]*)(<\/m:oMath>)$/;
function wrapMathMl(fragment: string): string {
  const trimmed = fragment.trim();
  if (!trimmed) throw new Error('empty MathML from MathLive');
  if (/^<math[\s/>]/i.test(trimmed)) return trimmed;
  return `<math xmlns="${MATH_NS}">${trimmed}</math>`;
}
/**
 * The equation is edited in PowerPoint, so the conversion is exact: letter
 * styles, spaces, colors, growing brackets and column alignment are kept.
 * PowerPoint has one equation per paragraph: its lines are an equation array.
 */
function mathMlToOmml(mathmlFragment: string): string {
  const lines = mml2ommlLines(wrapMathMl(mathmlFragment)).map(stripXmlIllegalChars);
  if (!lines.length) throw new Error('mathml2omml produced no m:oMath');
  const omml = lines.length === 1
    ? lines[0]
    : lines[0].replace(OMATH_CONTENT_RE, (_full, open: string, _content: string, close: string) => (
      `${open}<m:eqArr>${lines.map(line => `<m:e>${OMATH_CONTENT_RE.exec(line)![2]}</m:e>`).join('')}</m:eqArr>${close}`
    ));
  // pptxgenjs throws on malformed OMML and that would abort the whole export;
  // reject here so callers fall back to plain LaTeX text for this one run.
  const problem = validateOmmlFragment(omml);
  if (problem) throw new Error(`OMML is not well-formed XML: ${problem}`);
  return omml;
}

/** LaTeX as MathLive should see it: trimmed, with XML-illegal characters removed. */
function cleanLatexSource(latex: string): string {
  return stripXmlIllegalChars(latex).trim();
}
export interface OmmlRunStyle {
  /** CSS/hex color applied to every math glyph run and control (vinculum, …). */
  color?: string;
  /** Font size in points (`a:rPr sz` is hundredths of a point). */
  fontSizePt?: number;
  /** Proofing language tag (e.g. `cs-CZ`, `en-US`). */
  lang?: string;
  /** Bold flag for DrawingML run properties. */
  bold?: boolean;
  /** Italic flag for DrawingML run properties. */
  italic?: boolean;
}

const MATH_FONT_FACE = 'Cambria Math';
const MATH_FONT_XML = `<a:latin typeface="${MATH_FONT_FACE}"/><a:ea typeface="${MATH_FONT_FACE}"/><a:cs typeface="${MATH_FONT_FACE}"/>`;
/** Structures whose own signs (bar, radical, brackets, …) have the properties `<name>Pr`. */
const STRUCTURES = new Set([
  'm:f', 'm:rad', 'm:sSup', 'm:sSub', 'm:sSubSup', 'm:sPre', 'm:d', 'm:nary', 'm:bar', 'm:acc', 'm:limLow',
  'm:limUpp', 'm:func', 'm:m', 'm:eqArr', 'm:groupChr', 'm:borderBox', 'm:box', 'm:phant',
]);

const escapeXmlAttr = (value: string): string => (
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
);

const buildArPr = (style: OmmlRunStyle): string => {
  const attrs: string[] = [];
  if (style.lang) {
    attrs.push(`lang="${escapeXmlAttr(style.lang)}"`);
  }
  if (style.fontSizePt && Number.isFinite(style.fontSizePt) && style.fontSizePt > 0) {
    attrs.push(`sz="${Math.round(style.fontSizePt * 100)}"`);
  }
  if (style.bold) attrs.push('b="1"');
  if (style.italic) attrs.push('i="1"');
  attrs.push('dirty="0"');

  const parts: string[] = [];
  if (style.color) {
    const c = tinycolor(style.color);
    if (c.isValid()) {
      parts.push(`<a:solidFill><a:srgbClr val="${c.toHex().toUpperCase()}"/></a:solidFill>`);
    }
  }
  parts.push(MATH_FONT_XML);
  return `<a:rPr ${attrs.join(' ')}>${parts.join('')}</a:rPr>`;
};

const childNamed = (element: XmlElement, name: string): XmlElement | undefined => (
  element.children.find((child): child is XmlElement => child instanceof XmlElement && child.name === name)
);
const isOn = (element: XmlElement | undefined): boolean => (
  !!element && !/^(?:0|false|off)$/i.test(element.attributes['w:val'] ?? '1')
);

/** Color a run has of its own: `\textcolor` in a formula of another color. */
const runColor = (run: XmlElement): string | undefined => {
  const properties = childNamed(run, 'w:rPr');
  return properties && childNamed(properties, 'w:color')?.attributes['w:val'];
};

const runsOf = (element: XmlElement): XmlElement[] => (
  element.name === 'm:r'
    ? [element]
    : element.children.flatMap(child => (child instanceof XmlElement ? runsOf(child) : []))
);

function serializeXml(name: string, attributes: Record<string, string>, content: string): string {
  const attrs = Object.entries(attributes).map(([key, value]) => ` ${key}="${escapeXmlAttr(value)}"`).join('');
  return content ? `<${name}${attrs}>${content}</${name}>` : `<${name}${attrs}/>`;
}

/** A run with DrawingML properties in place of the WordprocessingML ones. */
function styleRun(run: XmlElement, style: OmmlRunStyle): string {
  const math = childNamed(run, 'm:rPr');
  const letters = math && childNamed(math, 'm:sty')?.attributes['m:val'];
  const word = childNamed(run, 'w:rPr');
  const drawing = childNamed(run, 'a:rPr')?.attributes;
  const color = runColor(run);
  const properties = buildArPr({
    ...style,
    ...(color ? { color: `#${color}` } : {}),
    bold: !!style.bold || letters === 'b' || letters === 'bi' || /^(?:1|true)$/i.test(drawing?.b ?? '')
      || isOn(word && childNamed(word, 'w:b')),
    italic: !!style.italic || letters === 'i' || letters === 'bi' || /^(?:1|true)$/i.test(drawing?.i ?? '')
      || isOn(word && childNamed(word, 'w:i')),
  });
  const rest = run.children.filter(child => (
    child !== math && !(child instanceof XmlElement && (child.name === 'w:rPr' || child.name === 'a:rPr'))
  ));
  return serializeXml(run.name, run.attributes, [
    math ? styleNode(math, style) : '',
    properties,
    ...rest.map(child => styleNode(child, style)),
  ].join(''));
}

function styleNode(node: XmlNode, style: OmmlRunStyle): string {
  if (node instanceof XmlText) return escapeXmlAttr(node.text);
  if (!(node instanceof XmlElement)) return '';
  if (node.name === 'm:r') return styleRun(node, style);
  if (!STRUCTURES.has(node.name)) {
    return serializeXml(node.name, node.attributes, node.children.map(child => styleNode(child, style)).join(''));
  }

  // The signs of a structure have its color when all of it has one.
  const colors = new Set(runsOf(node).map(runColor));
  const [color] = colors;
  const control = `<m:ctrlPr>${buildArPr(colors.size === 1 && color ? { ...style, color: `#${color}` } : style)}</m:ctrlPr>`;
  const propertiesName = `${node.name}Pr`;
  const properties = childNamed(node, propertiesName);
  const own = (properties?.children ?? []).filter(child => !(child instanceof XmlElement && child.name === 'm:ctrlPr'));
  return serializeXml(node.name, node.attributes, [
    serializeXml(propertiesName, properties?.attributes ?? {}, own.map(child => styleNode(child, style)).join('') + control),
    ...node.children.filter(child => child !== properties).map(child => styleNode(child, style)),
  ].join(''));
}

/**
 * Give every run and structure of an OMML fragment the DrawingML properties
 * PowerPoint draws it with: Cambria Math, font size, color, bold/italic and
 * language. A run keeps the color, bold and italic it has of its own.
 */
export function applyOmmlRunStyle(omml: string, style: OmmlRunStyle): string {
  if (!omml || validateOmmlFragment(omml)) return omml;
  return parseXml(`<x>${omml}</x>`).root!.children.map(child => styleNode(child, style)).join('');
}

/** Ensure MathLive is loaded so sync conversion can run during PPTX export. */
export async function prepareLatexToOmml(): Promise<void> {
  await ensureMathliveReady();
}

/**
 * Convert a LaTeX expression to an OMML `<m:oMath>…</m:oMath>` string.
 */
export async function latexToOmml(latex: string): Promise<string> {
  const source = cleanLatexSource(latex);
  if (!source) throw new Error('empty LaTeX');
  await prepareLatexToOmml();
  return mathMlToOmml(convertLatexToMathMlSync(source));
}

/**
 * Sync conversion — MathLive must already be loaded via {@link prepareLatexToOmml}.
 * Returns null when conversion fails (caller falls back to plain LaTeX text).
 */
export function tryLatexToOmmlSync(latex: string): string | null {
  const source = cleanLatexSource(latex);
  if (!source) return null;
  try {
    return mathMlToOmml(convertLatexToMathMlSync(source));
  } catch {
    return null;
  }
}

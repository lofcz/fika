/**
 * LaTeX → MathML (MathLive) → OMML (mathml2omml-plus) for native PowerPoint equations.
 * No hand-rolled math grammar — conversion is entirely library-based.
 */

import tinycolor from 'tinycolor2';
import { decodeHTMLStrict } from 'entities';
import { mml2omml } from 'mathml2omml-plus';
import { parseXml } from '@rgrove/parse-xml';
import { convertLatexToMathMlSync, ensureMathliveReady } from '@/utils/math';
const MATH_NS = 'http://www.w3.org/1998/Math/MathML';
const XML_PREDEFINED_ENTITIES = new Set(['&amp;', '&lt;', '&gt;', '&quot;', '&apos;']);
const HTML_ENTITY_RE = /&(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);/g;

function escapeXmlEntityChars(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Decode HTML5 named and numeric entities emitted by MathLive (e.g. `&ne;`,
 * `&nbsp;`, `&Ropf;`, `&#x03c0;`) into literal Unicode BEFORE `mml2omml`
 * parses MathML, while preserving XML's 5 predefined entities (`&amp;`,
 * `&lt;`, `&gt;`, `&quot;`, `&apos;`) so XML structure stays well-formed.
 */
export function decodeMathMlEntities(mathml: string): string {
  if (!mathml || !mathml.includes('&')) return mathml;
  return mathml.replace(HTML_ENTITY_RE, entity => {
    if (XML_PREDEFINED_ENTITIES.has(entity)) return entity;
    const decoded = decodeHTMLStrict(entity);
    if (decoded === entity) return entity;
    return escapeXmlEntityChars(decoded);
  });
}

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
function wrapMathMl(fragment: string): string {
  const trimmed = fragment.trim();
  if (!trimmed) throw new Error('empty MathML from MathLive');
  if (/^<math[\s/>]/i.test(trimmed)) return trimmed;
  return `<math xmlns="${MATH_NS}">${trimmed}</math>`;
}
function mathMlToOmml(mathmlFragment: string): string {
  const decodedMathMl = decodeMathMlEntities(wrapMathMl(mathmlFragment));
  const omml = stripXmlIllegalChars(mml2omml(decodedMathMl) || '');
  if (!omml || !/<m:oMath[\s/>]/i.test(omml)) {
    throw new Error('mathml2omml produced no m:oMath');
  }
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
const W_RPR_RE = /<w:rPr\b[^>]*\/>|<w:rPr\b[\s\S]*?<\/w:rPr>/g;
const A_RPR_RE = /<a:rPr\b[^>]*\/>|<a:rPr\b[\s\S]*?<\/a:rPr>/;
const M_RPR_RE = /<m:rPr\b[^>]*\/>|<m:rPr\b[\s\S]*?<\/m:rPr>/;
const OMML_CONTAINER_PR_RE = /<(m:(?:fPr|radPr|sSupPr|sSubPr|sSubSupPr|dPr|naryPr|barPr|accPr|limLowPr|limUppPr|funcPr|mPr|eqArrPr|groupChrPr|borderBoxPr|boxPr))(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1>)/g;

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

/**
 * Stamp DrawingML `a:rPr` (Cambria Math typeface, font size, color, bold/italic,
 * language) onto every `m:r` and `m:ctrlPr` in an OMML fragment, converting
 * WordprocessingML `w:rPr` emitted by `mathml2omml-plus` into `a:rPr` and
 * injecting `m:ctrlPr` into OMML container property tags that omit it so
 * PowerPoint scales fraction bars, radicals, delimiters, and scripts cleanly.
 */
export function applyOmmlRunStyle(omml: string, style: OmmlRunStyle): string {
  if (!omml) return omml;
  const ctrlRPr = buildArPr(style);

  const withRunPr = omml.replace(/<m:r(\s[^>]*)?>([\s\S]*?)<\/m:r>/g, (_full, attrs = '', body: string) => {
    let runBold = Boolean(style.bold);
    let runItalic = Boolean(style.italic);
    const cleanedBody = body.replace(W_RPR_RE, wRpr => {
      if (/<w:b\b(?![^>]*w:val=["'](?:0|false)["'])/i.test(wRpr)) runBold = true;
      if (/<w:i\b(?![^>]*w:val=["'](?:0|false)["'])/i.test(wRpr)) runItalic = true;
      return '';
    });
    const existingArPr = A_RPR_RE.exec(cleanedBody)?.[0];
    if (existingArPr) {
      const openTag = existingArPr.slice(0, existingArPr.indexOf('>') + 1);
      if (/\bb=["'](?:1|true)["']/i.test(openTag)) runBold = true;
      if (/\bi=["'](?:1|true)["']/i.test(openTag)) runItalic = true;
    }
    const runRPr = runBold !== Boolean(style.bold) || runItalic !== Boolean(style.italic)
      ? buildArPr({ ...style, bold: runBold, italic: runItalic })
      : ctrlRPr;
    let next: string;
    if (existingArPr) {
      next = cleanedBody.replace(A_RPR_RE, runRPr);
    } else if (M_RPR_RE.test(cleanedBody)) {
      next = cleanedBody.replace(M_RPR_RE, match => `${match}${runRPr}`);
    } else {
      next = `${runRPr}${cleanedBody}`;
    }
    return `<m:r${attrs}>${next}</m:r>`;
  });

  const withExistingCtrlPr = withRunPr
    .replace(/<m:ctrlPr(\s[^>]*)?\/>/g, `<m:ctrlPr$1>${ctrlRPr}</m:ctrlPr>`)
    .replace(/<m:ctrlPr(\s[^>]*)?>([\s\S]*?)<\/m:ctrlPr>/g, (_full, attrs = '', body: string) => {
      const cleaned = body.replace(W_RPR_RE, '');
      const next = A_RPR_RE.test(cleaned) ? cleaned.replace(A_RPR_RE, ctrlRPr) : `${ctrlRPr}${cleaned}`;
      return `<m:ctrlPr${attrs}>${next}</m:ctrlPr>`;
    });

  const result = withExistingCtrlPr.replace(
    OMML_CONTAINER_PR_RE,
    (full, tag: string, attrs = '', body?: string) => {
      if (body === undefined) {
        return `<${tag}${attrs}><m:ctrlPr>${ctrlRPr}</m:ctrlPr></${tag}>`;
      }
      if (/<m:ctrlPr[\s/>]/.test(body)) return full;
      return `<${tag}${attrs}>${body}<m:ctrlPr>${ctrlRPr}</m:ctrlPr></${tag}>`;
    },
  );

  return validateOmmlFragment(result) ? omml : result;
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

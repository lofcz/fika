import { DEFAULT_TEXT_INSET } from '@/utils/textInset';
import { richTableCellExportText, tableCellExportFill, tableCellExportText } from '@/utils/tableExport';
import { speakerNotesToText } from '@/utils/speakerNotes';

import { useEffect, useMemo, useState } from 'react'
import { saveAs } from 'file-saver';
import type pptxgen from 'pptxgenjs-plus';
import tinycolor from 'tinycolor2';
import { useMainStore, useSlidesStore } from '@/store';
import { captureToJpegDataUrl, captureToPngDataUrl } from '@/utils/snapdomCapture';
import type { Gradient, ImageElementFilters, LinePoint, PPTAnimation, PPTElementEffects, PPTElementOutline, PPTElementShadow, PPTElementLink, PPTLatexElement, PPTTextElement, Slide, SlideTheme } from '@/types/slides';
import { outlineRadiusToPptxRectRadius, resolveShapePaintPath } from '@/utils/elementOutline';
import { getElementRange, getLineElementPath, getTableThemeColors } from '@/utils/element';
import { type AST, toAST } from '@/utils/htmlParser';
import { typesetImportedTex } from '@/utils/importedTex';
import { type SvgPoints, pptxPathPoints } from '@/utils/svgPathParser';
import { LATEX_ELEMENT_FONT_SIZE, MATH_CLASS } from '@/utils/math';
import { latexPaintScale } from '@/utils/latex';
import { applyOmmlRunStyle, prepareLatexToOmml, stripXmlIllegalChars, tryLatexToOmmlSync } from '@/utils/latexToOmml';
import { buildOmmlFallbackRuns } from '@/utils/ommlFallbackRuns';
import { hfmath } from '@/components/LaTeXEditor/hfmath';
import { collectEmbeddedFonts, preparePptxFontFamilies } from '@/utils/exportFonts';
import { applyPptxLanguage } from '@/utils/exportLanguage';
import { getFikaExportLanguage, pptxLanguageTag } from '@/configs/exportLanguage';
import { pptxChartLocaleFormatCode } from '@/utils/chartLocale';
import { textFitScaleForHtml } from '@/utils/textFit';
import { svg2Base64 } from '@/utils/svg2Base64';
import { renderMermaidForImage } from '@/utils/mermaid';
import { codeElementPptxBox, codeElementToPptxText } from '@/utils/codePptxExport';
import { formatCodeShapeName } from '@/utils/codeShapeTag';
import { getPPTXImageCrop } from '@/utils/pptxUnit';
import { normalizeImageClipRange } from '@/utils/imageClip';
import { encrypt } from '@/utils/crypto';
import { tryGetCleanRetainedPackage } from '@/utils/pptxSourcePackage';
import { getPlaceholderBaselineHeight } from '@/utils/placeholderLayout';
import { preferredInk, resolveChartLabelColor, resolveSlideSurfaceColors } from '@/utils/textContrast';
import { getLL } from '@/i18n/getLL';
import { getFikaExportMediaResolver, type FikaExportMediaResolver } from '@/configs/exportMediaResolver';
import { getFikaExportWatermark, type FikaExportWatermarkResolver, type FikaExportWatermark, type FikaWatermarkSurface } from '@/configs/exportWatermark';
import { loadWatermarkImage, type WatermarkImage } from '@/utils/pptxExportWatermark';
import { getFikaExportMetadata, resolveExportMetadata, type FikaExportMetadata, type FikaExportMetadataResolver } from '@/configs/exportMetadata';
import { getInternedBlob, isBlobUrl, persistableMediaSrc } from '@/utils/mediaIntern';
import { transitionExportForMode } from '@/configs/transitions';
import { createJobProgress } from '@/utils/jobProgress';
import { createExportWorker, exportTimeSlice } from '@/utils/exportWorker';
import { recordPptxExport } from '@/utils/pptxExportCommands';
const exportJob = createJobProgress();

interface ResolvedExportWatermark {
  watermark: FikaExportWatermark
  onLight: WatermarkImage
  onDark: WatermarkImage
}

function slideWatermarkSurface(background: Slide['background'], themeBackgroundColor: string): FikaWatermarkSurface {
  return preferredInk(resolveSlideSurfaceColors(background, themeBackgroundColor)) === '#ffffff' ? 'dark' : 'light';
}

/**
 * Asks the host whether this download must carry a watermark and preloads the
 * mark. Failures propagate: a host-required mark is never silently skipped.
 */
async function resolveExportWatermark(resolver: FikaExportWatermarkResolver | null): Promise<ResolvedExportWatermark | null> {
  if (!resolver) return null;
  const watermark = await resolver();
  if (!watermark) return null;
  const onLight = await loadWatermarkImage(watermark.image);
  const onDark = watermark.imageOnDark ? await loadWatermarkImage(watermark.imageOnDark) : onLight;
  return { watermark, onLight, onDark };
}

const message = {
  error: (text: string) => {
    if (typeof document === 'undefined') return;
    void import('@/utils/message').then(m => m.default.error(text));
  },
  warning: (text: string) => {
    if (typeof document === 'undefined') return;
    void import('@/utils/message').then(m => m.default.warning(text));
  },
};

/** 1×1 transparent PNG — used when a media URL cannot be inlined so pptxgenjs
 *  does not retry a cross-origin XHR (which surfaces as a CORS console error). */
const EMPTY_IMAGE_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
import { preparePptxSvgPreviews } from '@/utils/pptxSvgPreview';

const utf8ToBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
};

const ensureSvgViewBox = (svg: string, width: number, height: number): string => {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  return svg.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
    let next = attrs;
    if (!/\bxmlns\s*=/i.test(next)) next += ' xmlns="http://www.w3.org/2000/svg"';
    if (!/\bviewBox\s*=/i.test(next)) next += ` viewBox="0 0 ${w} ${h}"`;
    if (!/\bwidth\s*=/i.test(next)) next += ` width="${w}"`;
    if (!/\bheight\s*=/i.test(next)) next += ` height="${h}"`;
    return `<svg${next}>`;
  });
};

const fitCenteredBoxInches = (
  el: Pick<PPTLatexElement, 'left' | 'top' | 'width' | 'height'>,
  naturalW: number,
  naturalH: number,
  ratioPx2Inch: number,
) => {
  const safeW = Math.max(1e-3, naturalW);
  const safeH = Math.max(1e-3, naturalH);
  const scale = Math.min(el.width / safeW, el.height / safeH);
  const fwPx = safeW * scale;
  const fhPx = safeH * scale;
  return {
    x: (el.left + (el.width - fwPx) / 2) / ratioPx2Inch,
    y: (el.top + (el.height - fhPx) / 2) / ratioPx2Inch,
    w: fwPx / ratioPx2Inch,
    h: fhPx / ratioPx2Inch,
  };
};

const rasterSourceToPngDataUrl = (source: HTMLCanvasElement | HTMLImageElement | ImageBitmap): string | null => {
  if (typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement) {
    return source.toDataURL('image/png');
  }
  if (typeof document === 'undefined') return null;
  const w = Math.max(1, source.width);
  const h = Math.max(1, source.height);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(source as CanvasImageSource, 0, 0, w, h);
    return canvas.toDataURL('image/png');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
};

/**
 * Build an aspect-ratio-fitted, centered `<mc:Fallback><p:pic>` image for a standalone
 * `type: 'latex'` element so PowerPoint renders native editable OMML (`Choice`) while
 * LibreOffice Impress renders crisp, correctly colored, unstretched math (`Fallback`).
 *
 * In the browser, captures the exact MathLive/KaTeX raster (preserving full Unicode/Czech
 * diacritics and typography). Falls back (and runs in headless Node) to clean stroke-only
 * `hfmath` vector SVG with explicit `viewBox`.
 */
async function buildLatexFallbackImage(
  el: PPTLatexElement,
  color: string,
  ratioPx2Inch: number,
): Promise<pptxgen.ImageProps | undefined> {
  if (!(el.width > 0) || !(el.height > 0)) return undefined;

  if (typeof document !== 'undefined' && el.latex) {
    try {
      const [{ ensureMathliveReady }, { collectRasterJobs, getLatexRaster }] = await Promise.all([
        import('@/utils/math'),
        import('@/paint/rasterResources'),
      ]);
      await ensureMathliveReady();
      let source = getLatexRaster(el, () => {});
      if (!source) {
        const jobs = collectRasterJobs(() => { getLatexRaster(el, () => {}); });
        if (jobs.size) {
          await Promise.race([
            Promise.allSettled(jobs.values()),
            new Promise<void>(resolve => setTimeout(resolve, 10_000)),
          ]);
          source = getLatexRaster(el, () => {});
        }
      }
      if (source) {
        const pngDataUrl = rasterSourceToPngDataUrl(source);
        if (pngDataUrl) {
          const cssW = 'style' in source && source.style.width ? parseFloat(source.style.width) : source.width;
          const cssH = 'style' in source && source.style.height ? parseFloat(source.style.height) : source.height;
          const rw = Number.isFinite(cssW) && cssW > 0 ? cssW : source.width;
          const rh = Number.isFinite(cssH) && cssH > 0 ? cssH : source.height;
          if (rw > 0 && rh > 0) {
            const box = fitCenteredBoxInches(el, rw, rh, ratioPx2Inch);
            return {
              data: pngDataUrl,
              ...box,
              ...(el.rotate ? { rotate: el.rotate } : {}),
            };
          }
        }
      }
    } catch {
      // Fall through to vector hfmath SVG fallback.
    }
  }

  let pathD = '';
  let vbX = 0;
  let vbY = 0;
  let vbW = 0;
  let vbH = 0;
  if (el.latex) {
    try {
      const eq = new hfmath(el.latex);
      const d = eq.pathd({});
      const box = eq.box({});
      if (d && Number.isFinite(box.w) && Number.isFinite(box.h) && box.w > 0 && box.h > 0) {
        const pad = 8;
        pathD = d;
        vbX = box.x - pad;
        vbY = box.y - pad;
        vbW = box.w + pad * 2;
        vbH = box.h + pad * 2;
      }
    } catch {
      // Fall back to saved el.path below.
    }
  }
  if (!pathD && el.path && el.viewBox?.[0] > 0 && el.viewBox?.[1] > 0) {
    pathD = el.path;
    vbX = 0;
    vbY = 0;
    vbW = el.viewBox[0];
    vbH = el.viewBox[1];
  }
  if (!pathD || !(vbW > 0) || !(vbH > 0)) return undefined;

  const strokeW = el.strokeWidth && el.strokeWidth > 0 ? el.strokeWidth : 2;
  const safeColor = color.replace(/["<>]/g, '');
  const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${vbW}" height="${vbH}"><path d="${pathD}" fill="none" stroke="${safeColor}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const svg = ensureSvgViewBox(rawSvg, vbW, vbH);
  const svgDataUrl = `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
  const box = fitCenteredBoxInches(el, vbW, vbH, ratioPx2Inch);
  return {
    data: svgDataUrl,
    ...(typeof Image === 'undefined' ? { svgPngData: EMPTY_IMAGE_DATA_URL } : {}),
    ...box,
    ...(el.rotate ? { rotate: el.rotate } : {}),
  };
}
interface ExportImageConfig {
  quality: number
  width: number
  embedFonts: false | 'auto'
}
const svgToPngDataURL = (svg: string, width: number, height: number, pixelRatio = 2) => {
  return new Promise<string>((resolve, reject) => {
    const svgDocument = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const svgElement = svgDocument.documentElement;
    const canvasWidth = Math.max(1, Math.round(width * pixelRatio));
    const canvasHeight = Math.max(1, Math.round(height * pixelRatio));
    svgElement.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svgElement.setAttribute('width', `${canvasWidth}`);
    svgElement.setAttribute('height', `${canvasHeight}`);
    const blob = new Blob([new XMLSerializer().serializeToString(svgElement)], {
      type: 'image/svg+xml;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
        const context = canvas.getContext('2d');
        if (!context) {
          reject(new Error('Failed to create canvas context'));
          return;
        }
        context.drawImage(image, 0, 0, canvasWidth, canvasHeight);
        resolve(canvas.toDataURL('image/png'));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to rasterize SVG'));
    };
    image.src = url;
  });
};
/** A per-call deck snapshot: exporting never mounts or mutates an editor. */
export interface PresentationExportState {
  slides: Slide[]
  theme: SlideTheme
  viewportRatio: number
  viewportSize: number
  viewportWidthInches?: number
  title: string
}
export interface PresentationExportOptions {
  /** Only the live editor can certify the retained source package is unchanged. */
  preserveSourcePackage?: boolean
  hiddenElementIds?: string[]
  mediaResolver?: FikaExportMediaResolver | null
  watermark?: FikaExportWatermarkResolver | null
  /** Document metadata for the written file; `undefined` falls back to the mounted `exportMetadata`. */
  metadata?: FikaExportMetadataResolver | null
  /** Proofing language of the deck's text (BCP-47); `undefined` falls back to the mounted `exportLanguage`. */
  language?: string | null
}
const HTML_BLOCK_TAGS = new Set(['div', 'li', 'p']);
const HTML_BLOCK_BOUNDARY_TAGS = new Set(['div', 'li', 'p', 'ul', 'ol', 'blockquote', 'br', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const formatCssColor = (_color: string) => {
  if (!_color) {
    return {
      alpha: 0,
      color: '#000000'
    };
  }
  const c = tinycolor(_color);
  const alpha = c.getAlpha();
  const color = alpha === 0 ? '#ffffff' : c.setAlpha(1).toHexString();
  return {
    alpha,
    color
  };
};

const decodeLatexAttrValue = (value: string) => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export interface FormatHtmlForPptxOptions {
  ratioPx2Pt: number;
  defaultFontSize?: number;
  color?: string;
  fontSizePt?: number;
  minFontSizePt?: number;
  fontSizeScale?: number;
  align?: pptxgen.HAlign;
  paraSpaceBeforePt?: number;
  listParaSpaceBeforePt?: number;
  lang?: string;
}

/**
 * Convert Fika rich-text HTML into pptxgenjs-plus text runs.
 * - Skips inter-block whitespace text nodes (e.g. `\n` between `<ul>\n<li>` or `</p>\n<p>`)
 *   while preserving legitimate inline spaces between sibling runs.
 * - Ignores `br.ProseMirror-trailingBreak` (unless sole child of an intentionally blank block)
 *   and trailing `<br>` at the end of a block; emits inline `<br>` as soft breaks (`softBreakBefore`).
 * - Propagates inherited `font-size`, `color`, `text-align`, `minFontSizePt`, and `fontSizeScale`
 *   into inline `span.fika-math` OMML runs so equations stay inline and match surrounding text size.
 */
export function formatHtmlForPptx(html: string, opts: FormatHtmlForPptxOptions): pptxgen.TextProps[] {
  const {
    ratioPx2Pt,
    defaultFontSize = 16,
    color: fallbackColor,
    fontSizePt: fallbackFontSizePt,
    minFontSizePt,
    fontSizeScale,
    align: fallbackAlign,
    paraSpaceBeforePt,
    listParaSpaceBeforePt,
    lang,
  } = opts;
  const preparedHtml = typeof DOMParser !== 'undefined' ? typesetImportedTex(html) : html;
  const ast = toAST(preparedHtml);
  let bulletFlag = false;
  let indent = 0;
  let pendingSoftBreaks = 0;
  let currentBlockStart = 0;
  let currentBlockSawTrailingBreak = false;
  const slices: pptxgen.TextProps[] = [];

  const parseCssFontSizePt = (raw?: string): number | undefined => {
    if (!raw) return undefined;
    const n = parseFloat(raw);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return n * (/pt$/i.test(raw) ? 4 / 3 : 1) / ratioPx2Pt;
  };

  const hasScale = fontSizeScale !== undefined && Number.isFinite(fontSizeScale) && fontSizeScale > 0 && fontSizeScale < 1;
  const resolveFontSizePt = (explicitPt?: number): number | undefined => {
    if (explicitPt !== undefined) {
      const scaled = hasScale ? explicitPt * fontSizeScale! : explicitPt;
      return minFontSizePt ? Math.max(scaled, minFontSizePt) : scaled;
    }
    if (hasScale && fallbackFontSizePt !== undefined) {
      const scaled = fallbackFontSizePt * fontSizeScale!;
      return minFontSizePt ? Math.max(scaled, minFontSizePt) : scaled;
    }
    if (minFontSizePt) {
      return Math.max(fallbackFontSizePt ?? 12, minFontSizePt);
    }
    return undefined;
  };

  const applyBulletAndIndent = (options: pptxgen.TextPropsOptions, styleObj: Record<string, string>, runFontSizePt?: number) => {
    const bulletColor = styleObj['list-color'] ? formatCssColor(styleObj['list-color']).color : undefined;
    if (bulletFlag && styleObj['list-type'] === 'ol') {
      options.bullet = {
        type: 'number',
        indent: (runFontSizePt || defaultFontSize) * 1.25,
        ...(bulletColor ? { color: bulletColor } : {}),
      };
      bulletFlag = false;
    }
    if (bulletFlag && styleObj['list-type'] === 'ul') {
      options.bullet = {
        indent: (runFontSizePt || defaultFontSize) * 1.25,
        ...(bulletColor ? { color: bulletColor } : {}),
      };
      bulletFlag = false;
    }
    if (indent) {
      options.indentLevel = indent;
      indent = 0;
    }
  };

  const flushPendingSoftBreaks = (
    targetOptions: pptxgen.TextPropsOptions,
    align: pptxgen.HAlign | undefined,
    fontSize: number | undefined,
  ) => {
    if (pendingSoftBreaks <= 0) return;
    // pptxgenjs-plus emits `<a:br/>` for `softBreakBefore` only when `idx > 0`
    // in the paragraph. If a `<br>` leads a block before any text run, anchor
    // paragraph index 0 with an empty run sharing the same `align`.
    if (slices.length === currentBlockStart) {
      const anchorOpts: pptxgen.TextPropsOptions = {};
      if (align) anchorOpts.align = align;
      if (fontSize) anchorOpts.fontSize = fontSize;
      slices.push({ text: '', options: anchorOpts });
    }
    for (let k = 1; k < pendingSoftBreaks; k++) {
      const brOpts: pptxgen.TextPropsOptions = { softBreakBefore: true };
      if (align) brOpts.align = align;
      if (fontSize) brOpts.fontSize = fontSize;
      slices.push({ text: '', options: brOpts });
    }
    targetOptions.softBreakBefore = true;
    pendingSoftBreaks = 0;
  };

  const isBlockBoundarySibling = (node?: AST): boolean => {
    if (!node) return false;
    return 'tagName' in node && HTML_BLOCK_BOUNDARY_TAGS.has(node.tagName.toLowerCase());
  };

  const parse = (obj: AST[], baseStyleObj: Record<string, string> = {}, parentTag?: string) => {
    for (let idx = 0; idx < obj.length; idx++) {
      const item = obj[idx];
      if (item.type === 'comment') continue;

      const tagName = 'tagName' in item ? item.tagName.toLowerCase() : '';
      const isBlockTag = !!tagName && HTML_BLOCK_TAGS.has(tagName);
      if (isBlockTag && slices.length) {
        const lastSlice = slices[slices.length - 1];
        if (!lastSlice.options) lastSlice.options = {};
        lastSlice.options.breakLine = true;
      }

      if (tagName === 'span' && 'attributes' in item) {
        const classAttr = item.attributes.find(attr => attr.key === 'class');
        const latexAttr = item.attributes.find(attr => attr.key === 'data-latex');
        const classVal = classAttr?.value || '';
        const isMath = classVal.split(/\s+/).includes(MATH_CLASS) || !!latexAttr?.value;
        if (isMath) {
          const latex = decodeLatexAttrValue(latexAttr?.value || '');
          const omml = latex ? tryLatexToOmmlSync(latex) : null;
          const options: pptxgen.TextPropsOptions = {};

          const mathOwnStyle: Record<string, string> = {};
          const mathStyleAttr = item.attributes.find(attr => attr.key === 'style');
          if (mathStyleAttr?.value) {
            for (const styleItem of mathStyleAttr.value.split(';')) {
              const match = styleItem.match(/([^:]+):\s*(.+)/);
              if (match) mathOwnStyle[match[1].trim()] = match[2].trim();
            }
          }
          const mathAlign = (mathOwnStyle['text-align'] || baseStyleObj['text-align'] || fallbackAlign) as pptxgen.HAlign | undefined;
          if (mathAlign) options.align = mathAlign;

          const inheritedColor = mathOwnStyle.color || baseStyleObj.color;
          const mathExplicitFontSizePt = parseCssFontSizePt(mathOwnStyle['font-size'] || baseStyleObj['font-size']);
          const effectiveMathFontSizePt = resolveFontSizePt(mathExplicitFontSizePt ?? fallbackFontSizePt);
          if (effectiveMathFontSizePt) options.fontSize = effectiveMathFontSizePt;

          const mathColor = inheritedColor ? formatCssColor(inheritedColor).color : fallbackColor;
          if (mathColor) options.color = mathColor;

          const rawMathWeight = mathOwnStyle['font-weight'] || baseStyleObj['font-weight'];
          const numMathWeight = rawMathWeight ? Number(rawMathWeight) : NaN;
          const isMathBold = rawMathWeight === 'bold' || (Number.isFinite(numMathWeight) && numMathWeight >= 600);
          if (isMathBold) options.bold = true;

          const rawMathStyle = mathOwnStyle['font-style'] || baseStyleObj['font-style'];
          const isMathItalic = rawMathStyle === 'italic';
          if (isMathItalic) options.italic = true;

          applyBulletAndIndent(options, baseStyleObj, effectiveMathFontSizePt);
          flushPendingSoftBreaks(options, mathAlign, effectiveMathFontSizePt);

          if (omml) {
            options.omml = applyOmmlRunStyle(omml, {
              color: mathColor,
              fontSizePt: effectiveMathFontSizePt,
              bold: isMathBold || undefined,
              italic: isMathItalic || undefined,
              lang,
            });
            options.ommlFallback = buildOmmlFallbackRuns(latex, {
              color: mathColor,
              fontSize: effectiveMathFontSizePt,
              bold: isMathBold || undefined,
              lang,
            }) as pptxgen.TextProps[];
            slices.push({
              text: '',
              options
            });
          } else {
            slices.push({
              text: stripXmlIllegalChars(latex || ''),
              options
            });
          }
          continue;
        }
      }

      const styleObj = {
        ...baseStyleObj
      };
      const styleAttr = 'attributes' in item ? item.attributes.find(attr => attr.key === 'style') : null;
      if (styleAttr && styleAttr.value) {
        let hasGradient = false;
        const styleArr = styleAttr.value.split(';');
        for (const styleItem of styleArr) {
          const match = styleItem.match(/([^:]+):\s*(.+)/);
          if (match) {
            const [key, value] = [match[1].trim(), match[2].trim()];
            if (key && value) {
              if (key === 'background' && value.includes('linear-gradient')) {
                hasGradient = true;
                const colorMatches = value.match(/#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3}|rgba?\([^)]+\)/g);
                if (colorMatches && colorMatches.length > 0) {
                  const colors = colorMatches.map(c => tinycolor(c));
                  const avgColor = colors.reduce((acc, c) => {
                    const rgb = c.toRgb();
                    return {
                      r: acc.r + rgb.r / colors.length,
                      g: acc.g + rgb.g / colors.length,
                      b: acc.b + rgb.b / colors.length
                    };
                  }, {
                    r: 0,
                    g: 0,
                    b: 0
                  });
                  styleObj['color'] = tinycolor(avgColor).toHexString();
                }
              } else if (hasGradient && (key === 'background-clip' || key === '-webkit-background-clip' || key === 'color' && value === 'transparent')) {
                continue;
              } else styleObj[key] = value;
            }
          }
        }
      }

      if ('tagName' in item) {
        if (tagName === 'em' || tagName === 'i') {
          styleObj['font-style'] = 'italic';
        }
        if (tagName === 'strong' || tagName === 'b') {
          styleObj['font-weight'] = 'bold';
        }
        if (tagName === 'sup') {
          styleObj['vertical-align'] = 'super';
        }
        if (tagName === 'sub') {
          styleObj['vertical-align'] = 'sub';
        }
        if (tagName === 'a') {
          const attr = item.attributes.find(attr => attr.key === 'href');
          styleObj['href'] = attr?.value || '';
        }
        if (tagName === 'ul') {
          styleObj['list-type'] = 'ul';
          if (styleObj['color']) styleObj['list-color'] = styleObj['color'];
        }
        if (tagName === 'ol') {
          styleObj['list-type'] = 'ol';
          if (styleObj['color']) styleObj['list-color'] = styleObj['color'];
        }
        if (tagName === 'li') {
          bulletFlag = true;
          if (styleObj['color']) styleObj['list-color'] = styleObj['color'];
        }
        if (tagName === 'p') {
          const dataIndentAttr = item.attributes.find(attr => attr.key === 'data-indent');
          if (dataIndentAttr && dataIndentAttr.value) indent = +dataIndentAttr.value;
        }
      }

      if (tagName === 'br' && 'attributes' in item) {
        const classAttr = item.attributes.find(attr => attr.key === 'class');
        const isTrailingBreak = (classAttr?.value || '').split(/\s+/).includes('ProseMirror-trailingBreak');
        if (isTrailingBreak) {
          currentBlockSawTrailingBreak = true;
        } else {
          pendingSoftBreaks++;
        }
      } else if ('content' in item) {
        const raw = item.content;
        const isRawWhitespaceOnly = /^[ \t\r\n]*$/.test(raw);
        if (isRawWhitespaceOnly) {
          if (
            parentTag === 'ul'
            || parentTag === 'ol'
            || raw.includes('\n')
            || raw.includes('\r')
            || isBlockBoundarySibling(obj[idx - 1])
            || isBlockBoundarySibling(obj[idx + 1])
          ) {
            continue;
          }
        }
        const text = raw
          .replace(/&nbsp;/g, ' ')
          .replace(/&gt;/g, '>')
          .replace(/&lt;/g, '<')
          .replace(/&amp;/g, '&')
          .replace(/\r?\n/g, '');
        if (!text) continue;

        const options: pptxgen.TextPropsOptions = {};
        const explicitFontSizePt = parseCssFontSizePt(styleObj['font-size']);
        const resolvedFontSizePt = resolveFontSizePt(explicitFontSizePt);
        if (resolvedFontSizePt !== undefined) {
          options.fontSize = resolvedFontSizePt;
        }
        if (styleObj['color']) {
          options.color = formatCssColor(styleObj['color']).color;
        }
        if (styleObj['background-color']) {
          options.highlight = formatCssColor(styleObj['background-color']).color;
        }
        if (styleObj['text-decoration-line']) {
          if (styleObj['text-decoration-line'].indexOf('underline') !== -1) {
            options.underline = {
              color: options.color || '#000000',
              style: 'sng'
            };
          }
          if (styleObj['text-decoration-line'].indexOf('line-through') !== -1) {
            options.strike = 'sngStrike';
          }
        }
        if (styleObj['text-decoration']) {
          if (styleObj['text-decoration'].indexOf('underline') !== -1) {
            options.underline = {
              color: options.color || '#000000',
              style: 'sng'
            };
          }
          if (styleObj['text-decoration'].indexOf('line-through') !== -1) {
            options.strike = 'sngStrike';
          }
        }
        if (styleObj['vertical-align']) {
          if (styleObj['vertical-align'] === 'super') options.superscript = true;
          if (styleObj['vertical-align'] === 'sub') options.subscript = true;
        }
        const textAlign = (styleObj['text-align'] || fallbackAlign) as pptxgen.HAlign | undefined;
        if (textAlign) options.align = textAlign;
        if (styleObj['font-weight']) {
          const w = Number(styleObj['font-weight']);
          options.bold = styleObj['font-weight'] === 'bold' || (Number.isFinite(w) && w >= 600);
        }
        if (styleObj['font-style']) options.italic = styleObj['font-style'] === 'italic';
        if (styleObj['font-family']) options.fontFace = styleObj['font-family'];
        if (styleObj['href']) options.hyperlink = {
          url: styleObj['href']
        };

        applyBulletAndIndent(options, styleObj, options.fontSize);
        flushPendingSoftBreaks(options, textAlign, options.fontSize);

        slices.push({
          text,
          options
        });
      } else if ('children' in item) {
        if (isBlockTag) {
          const prevBlockStart = currentBlockStart;
          const prevSawTrailingBreak = currentBlockSawTrailingBreak;
          currentBlockStart = slices.length;
          currentBlockSawTrailingBreak = false;
          pendingSoftBreaks = 0;

          parse(item.children, styleObj, tagName);

          const blockAlign = (styleObj['text-align'] || fallbackAlign) as pptxgen.HAlign | undefined;
          const blockFontSize = resolveFontSizePt(parseCssFontSizePt(styleObj['font-size']));
          if (slices.length === currentBlockStart) {
            // Intentionally blank paragraph (e.g. `<p><br class="ProseMirror-trailingBreak"></p>` or `<p><br></p>`)
            if (currentBlockSawTrailingBreak || pendingSoftBreaks > 0) {
              const blankOpts: pptxgen.TextPropsOptions = {};
              if (blockAlign) blankOpts.align = blockAlign;
              if (blockFontSize !== undefined) blankOpts.fontSize = blockFontSize;
              applyBulletAndIndent(blankOpts, styleObj, blockFontSize);
              slices.push({ text: '', options: blankOpts });
              for (let k = 1; k < pendingSoftBreaks; k++) {
                const brOpts: pptxgen.TextPropsOptions = { softBreakBefore: true };
                if (blockAlign) brOpts.align = blockAlign;
                if (blockFontSize !== undefined) brOpts.fontSize = blockFontSize;
                slices.push({ text: '', options: brOpts });
              }
            }
          } else if (pendingSoftBreaks > 1) {
            // HTML ignores a single trailing `<br>` at the end of a block; preserve any additional ones.
            for (let k = 1; k < pendingSoftBreaks; k++) {
              const brOpts: pptxgen.TextPropsOptions = { softBreakBefore: true };
              if (blockAlign) brOpts.align = blockAlign;
              if (blockFontSize !== undefined) brOpts.fontSize = blockFontSize;
              slices.push({ text: '', options: brOpts });
            }
          }
          pendingSoftBreaks = 0;
          currentBlockStart = prevBlockStart;
          currentBlockSawTrailingBreak = prevSawTrailingBreak;
        } else {
          parse(item.children, styleObj, tagName);
        }
      }
    }
  };

  parse(ast);

  // Apply paragraph spacing per paragraph so paragraph 0 (`p:first-child` / first `li`)
  // has zero top spacing (`paraSpaceBefore = 0`) and paragraph >= 1 uses the block/list gap.
  // Also preserve a leading ASCII space on a text run immediately following an inline OMML
  // run as `\u00A0` so LibreOffice Impress does not strip the space after `</mc:AlternateContent>`.
  let paraIdx = 0;
  let isParaStart = true;
  for (let i = 0; i < slices.length; i++) {
    const slice = slices[i];
    if (!slice.options) slice.options = {};
    if (!isParaStart && slice.options.bullet) {
      paraIdx++;
      isParaStart = true;
    }
    if (
      !isParaStart
      && i > 0
      && slices[i - 1].options?.omml
      && !slice.options.softBreakBefore
      && typeof slice.text === 'string'
      && slice.text.startsWith(' ')
    ) {
      slice.text = `\u00A0${slice.text.slice(1)}`;
    }
    if (isParaStart) {
      if (paraIdx === 0) {
        slice.options.paraSpaceBefore = 0;
      } else {
        const isList = !!slice.options.bullet;
        const sp = isList
          ? (listParaSpaceBeforePt !== undefined ? listParaSpaceBeforePt : paraSpaceBeforePt !== undefined ? paraSpaceBeforePt : 0.1)
          : paraSpaceBeforePt;
        if (sp !== undefined && sp > 0) {
          slice.options.paraSpaceBefore = sp;
        }
      }
      isParaStart = false;
    }
    if (slice.options.breakLine) {
      paraIdx++;
      isParaStart = true;
    }
  }

  return slices;
}

export function createPresentationExporter(
  { slides, theme, viewportRatio, title, viewportSize, viewportWidthInches }: PresentationExportState,
  options: PresentationExportOptions = {},
  job = createJobProgress(),
) {
  const exportJob = job;
  const mediaResolver = options.mediaResolver === undefined ? getFikaExportMediaResolver() : options.mediaResolver;
  const watermarkResolver = options.watermark === undefined ? getFikaExportWatermark() : options.watermark;
  const metadataResolver = options.metadata === undefined ? getFikaExportMetadata() : options.metadata;
  const language = options.language === undefined ? getFikaExportLanguage() : pptxLanguageTag(options.language);
  const defaultFontSize = 16;
  const ratioPx2Inch = (() => {
    return viewportSize / (viewportWidthInches ?? 10);
  })();
  const ratioPx2Pt = (() => {
    return ratioPx2Inch / 72;
  })();
  const tickExportProgress = exportJob.tick;
  const pptxDefaultFontFace = () => theme.fontName || 'Calibri';

  type SchemeSlot = 'dk1' | 'lt1' | 'dk2' | 'lt2' | 'accent1' | 'accent2' | 'accent3' | 'accent4' | 'accent5' | 'accent6' | 'hlink' | 'folHlink';
  const themeColorSlots = (): Array<{ hex: string; scheme: SchemeSlot }> => {
    const hex = (c: string) => tinycolor(c).toHexString().replace('#', '').toUpperCase();
    const t = theme;
    const accents = t.themeColors.map(hex);
    while (accents.length < 6) accents.push('5B9BD5');
    const dk1 = hex(t.fontColor || '#000000');
    const lt1 = hex(t.backgroundColor || '#FFFFFF');
    const dk2 = tinycolor(dk1).isLight() ? tinycolor(dk1).darken(35).toHexString().replace('#', '').toUpperCase() : '44546A';
    const lt2 = tinycolor(lt1).isDark() ? tinycolor(lt1).lighten(35).toHexString().replace('#', '').toUpperCase() : 'E7E6E6';
    return [
      { hex: dk1, scheme: 'dk1' },
      { hex: lt1, scheme: 'lt1' },
      { hex: dk2, scheme: 'dk2' },
      { hex: lt2, scheme: 'lt2' },
      { hex: accents[0], scheme: 'accent1' },
      { hex: accents[1], scheme: 'accent2' },
      { hex: accents[2], scheme: 'accent3' },
      { hex: accents[3], scheme: 'accent4' },
      { hex: accents[4], scheme: 'accent5' },
      { hex: accents[5], scheme: 'accent6' },
      { hex: '0563C1', scheme: 'hlink' },
      { hex: '954F72', scheme: 'folHlink' }
    ];
  };

  const pptxColor = (color: string, alpha = 1): pptxgen.Color => {
    const hex = color.replace('#', '').toUpperCase();
    const scheme = themeColorSlots().find(slot => slot.hex === hex)?.scheme;
    if (scheme) return alpha < 1 ? { scheme, alpha: Math.round(alpha * 100) } : { scheme };
    return alpha < 1 ? { hex, alpha: Math.round(alpha * 100) } : hex;
  };

  const applyPPTXTheme = (pptx: pptxgen) => {
    const slots = themeColorSlots();
    const headingFontName = typeof theme.headingFontName === 'string' ? theme.headingFontName.trim() : '';
    pptx.theme = {
      headFontFace: headingFontName || theme.fontName || 'Calibri Light',
      bodyFontFace: theme.fontName || 'Calibri',
      themeColors: slots.map(slot => slot.hex)
    };
    pptx.recentColors = slots.slice(0, 8).map(slot => ({ scheme: slot.scheme }));
  };
  const setPPTXLayout = (pptx: pptxgen) => {
    if (!viewportWidthInches && viewportRatio === 0.625) pptx.layout = 'LAYOUT_16x10';else if (!viewportWidthInches && viewportRatio === 0.75) pptx.layout = 'LAYOUT_4x3';else {
      const layoutName = 'FIKA_CUSTOM_LAYOUT';
      pptx.defineLayout({
        name: layoutName,
        width: viewportSize / ratioPx2Inch,
        height: viewportSize * viewportRatio / ratioPx2Inch
      });
      pptx.layout = layoutName;
    }
  };

  const exportImage = (domRef: HTMLElement, format: string, quality: number, ignoreWebfont = true) => {
    if (exportJob.running.value) return;
    const gen = exportJob.start(0);
    const foreignObjectSpans = domRef.querySelectorAll('foreignObject [xmlns]');
    foreignObjectSpans.forEach(spanRef => spanRef.removeAttribute('xmlns'));
    setTimeout(() => {
      const config: ExportImageConfig = {
        quality,
        width: 1600,
        // v3 embeds webfonts by default; keep the old skip unless asked.
        embedFonts: ignoreWebfont ? false : 'auto',
      };
      const capture = format === 'png'
        ? captureToPngDataUrl(domRef, { width: config.width, dpr: 1, embedFonts: config.embedFonts })
        : captureToJpegDataUrl(domRef, { width: config.width, dpr: 1, quality: config.quality, embedFonts: config.embedFonts });
      capture.then(dataUrl => {
        exportJob.finish(gen);
        saveAs(dataUrl, `${title}.${format}`);
      }).catch(() => {
        exportJob.finish(gen);
        message.error(getLL().export.exportImageFailed());
      });
    }, 200);
  };

  const exportImagePPTX = (domRefs: NodeListOf<Element>) => {
    if (exportJob.running.value) return;
    const gen = exportJob.start(0);
    setTimeout(async () => {
      const { default: PptxGenJS } = await import('pptxgenjs-plus');
      const pptx = new PptxGenJS();
      applyPresentationMeta(pptx);
      setPPTXLayout(pptx);
      const config: ExportImageConfig = {
        quality: 1,
        width: 1600,
        embedFonts: false,
      };
      const promiseArr = [];
      for (const domRef of domRefs) {
        const foreignObjectSpans = domRef.querySelectorAll('foreignObject [xmlns]');
        foreignObjectSpans.forEach(spanRef => spanRef.removeAttribute('xmlns'));
        const promiseFunc = () => captureToJpegDataUrl(domRef as HTMLElement, {
          width: config.width,
          dpr: 1,
          quality: config.quality,
          embedFonts: config.embedFonts,
        });
        promiseArr.push(promiseFunc);
      }
      Promise.all(promiseArr.map(func => func())).then(imgs => {
        for (const data of imgs) {
          const pptxSlide = pptx.addSlide();
          pptxSlide.addImage({
            data,
            x: 0,
            y: 0,
            w: viewportSize / ratioPx2Inch,
            h: viewportSize * viewportRatio / ratioPx2Inch
          });
        }
        pptx.writeFile({
          fileName: `${title}.pptx`
        }).then(() => exportJob.finish(gen)).catch(() => {
          exportJob.finish(gen);
          message.error(getLL().export.exportFailed());
        });
      }).catch(() => {
        exportJob.finish(gen);
        message.error(getLL().export.exportFailed());
      });
    }, 200);
  };

  const exportSpecificFile = (_slides: Slide[]) => {
    const json = {
      title: title,
      width: viewportSize,
      height: viewportSize * viewportRatio,
      theme: theme,
      slides: _slides
    };
    const blob = new Blob([encrypt(JSON.stringify(json))], {
      type: ''
    });
    saveAs(blob, `${title}.fika`);
  };

  const exportJSON = () => {
    const json = {
      title: title,
      width: viewportSize,
      height: viewportSize * viewportRatio,
      theme: theme,
      slides: slides
    };
    const blob = new Blob([JSON.stringify(json, null, 2)], {
      type: 'application/json;charset=utf-8'
    });
    saveAs(blob, `${title}.json`);
  };

  const formatColor = formatCssColor;
  type FormatColor = ReturnType<typeof formatColor>;

  /**
   * Convert Fika `[top, right, bottom, left]` inset in px to pptxgenjs-plus
   * `[top, right, bottom, left]` margin in points, guarding against
   * pptxgenjs-plus `marginToEmu` interpreting `0 < n < 1` as inches (1" = 72pt).
   */
  const insetToPptxMargin = (inset: readonly [number, number, number, number]): [number, number, number, number] => (
    inset.map(px => {
      const pt = px / ratioPx2Pt;
      if (!(pt > 0)) return 0;
      if (pt < 1) return pt >= 0.5 ? 1 : 0;
      return pt;
    }) as [number, number, number, number]
  );

  const gradientToPptxFill = (gradient: Gradient): pptxgen.ShapeFillProps | null => {
    if (gradient.type !== 'linear' || gradient.colors.length < 2) return null;
    return {
      type: 'linearGradient',
      angle: gradient.rotate,
      stops: gradient.colors.map(c => {
        const {
          color,
          alpha
        } = formatColor(c.color);
        return {
          pos: c.pos,
          color: pptxColor(color, alpha)
        };
      })
    };
  };

  type AnimationPreset = Omit<pptxgen.BaseAnimationConfig, 'trigger' | 'duration' | 'delay'> & Record<string, unknown>;
  const ANIMATION_EFFECT_MAP: Record<string, AnimationPreset> = {
    appear: {
      type: 'appear'
    },
    bounceIn: {
      type: 'bounce'
    },
    bounceInLeft: {
      type: 'bounce'
    },
    bounceInRight: {
      type: 'bounce'
    },
    bounceInUp: {
      type: 'bounce'
    },
    bounceInDown: {
      type: 'bounce'
    },
    fadeIn: {
      type: 'fadein'
    },
    fadeInDown: {
      type: 'flyin',
      direction: 'top'
    },
    fadeInDownBig: {
      type: 'flyin',
      direction: 'top'
    },
    fadeInLeft: {
      type: 'flyin',
      direction: 'left'
    },
    fadeInLeftBig: {
      type: 'flyin',
      direction: 'left'
    },
    fadeInRight: {
      type: 'flyin',
      direction: 'right'
    },
    fadeInRightBig: {
      type: 'flyin',
      direction: 'right'
    },
    fadeInUp: {
      type: 'flyin',
      direction: 'bottom'
    },
    fadeInUpBig: {
      type: 'flyin',
      direction: 'bottom'
    },
    fadeInTopLeft: {
      type: 'flyin',
      direction: 'topLeft'
    },
    fadeInTopRight: {
      type: 'flyin',
      direction: 'topRight'
    },
    fadeInBottomLeft: {
      type: 'flyin',
      direction: 'bottomLeft'
    },
    fadeInBottomRight: {
      type: 'flyin',
      direction: 'bottomRight'
    },
    rotateIn: {
      type: 'swivel'
    },
    rotateInDownLeft: {
      type: 'swivel'
    },
    rotateInDownRight: {
      type: 'swivel'
    },
    rotateInUpLeft: {
      type: 'swivel'
    },
    rotateInUpRight: {
      type: 'swivel'
    },
    zoomIn: {
      type: 'zoom'
    },
    zoomInDown: {
      type: 'zoom'
    },
    zoomInLeft: {
      type: 'zoom'
    },
    zoomInRight: {
      type: 'zoom'
    },
    zoomInUp: {
      type: 'zoom'
    },
    slideInDown: {
      type: 'flyin',
      direction: 'top'
    },
    slideInLeft: {
      type: 'flyin',
      direction: 'left'
    },
    slideInRight: {
      type: 'flyin',
      direction: 'right'
    },
    slideInUp: {
      type: 'flyin',
      direction: 'bottom'
    },
    flipInX: {
      type: 'growandturn'
    },
    flipInY: {
      type: 'growandturn'
    },
    backInDown: {
      type: 'floatin',
      direction: 'floatUp'
    },
    backInLeft: {
      type: 'floatin',
      direction: 'floatUp'
    },
    backInRight: {
      type: 'floatin',
      direction: 'floatUp'
    },
    backInUp: {
      type: 'floatin',
      direction: 'floatUp'
    },
    lightSpeedInRight: {
      type: 'wipe',
      direction: 'left'
    },
    lightSpeedInLeft: {
      type: 'wipe',
      direction: 'right'
    },
    bounceOut: {
      type: 'bounceexit'
    },
    bounceOutLeft: {
      type: 'bounceexit'
    },
    bounceOutRight: {
      type: 'bounceexit'
    },
    bounceOutUp: {
      type: 'bounceexit'
    },
    bounceOutDown: {
      type: 'bounceexit'
    },
    fadeOut: {
      type: 'fadeout'
    },
    fadeOutDown: {
      type: 'flyout',
      direction: 'bottom'
    },
    fadeOutDownBig: {
      type: 'flyout',
      direction: 'bottom'
    },
    fadeOutLeft: {
      type: 'flyout',
      direction: 'left'
    },
    fadeOutLeftBig: {
      type: 'flyout',
      direction: 'left'
    },
    fadeOutRight: {
      type: 'flyout',
      direction: 'right'
    },
    fadeOutRightBig: {
      type: 'flyout',
      direction: 'right'
    },
    fadeOutUp: {
      type: 'flyout',
      direction: 'top'
    },
    fadeOutUpBig: {
      type: 'flyout',
      direction: 'top'
    },
    fadeOutTopLeft: {
      type: 'flyout',
      direction: 'topLeft'
    },
    fadeOutTopRight: {
      type: 'flyout',
      direction: 'topRight'
    },
    fadeOutBottomLeft: {
      type: 'flyout',
      direction: 'bottomLeft'
    },
    fadeOutBottomRight: {
      type: 'flyout',
      direction: 'bottomRight'
    },
    rotateOut: {
      type: 'swivelexit'
    },
    rotateOutDownLeft: {
      type: 'swivelexit'
    },
    rotateOutDownRight: {
      type: 'swivelexit'
    },
    rotateOutUpLeft: {
      type: 'swivelexit'
    },
    rotateOutUpRight: {
      type: 'swivelexit'
    },
    zoomOut: {
      type: 'zoomexit'
    },
    zoomOutDown: {
      type: 'zoomexit'
    },
    zoomOutLeft: {
      type: 'zoomexit'
    },
    zoomOutRight: {
      type: 'zoomexit'
    },
    zoomOutUp: {
      type: 'zoomexit'
    },
    slideOutDown: {
      type: 'flyout',
      direction: 'bottom'
    },
    slideOutLeft: {
      type: 'flyout',
      direction: 'left'
    },
    slideOutRight: {
      type: 'flyout',
      direction: 'right'
    },
    slideOutUp: {
      type: 'flyout',
      direction: 'top'
    },
    flipOutX: {
      type: 'shrinkandturn'
    },
    flipOutY: {
      type: 'shrinkandturn'
    },
    backOutDown: {
      type: 'floatout',
      direction: 'floatDown'
    },
    backOutLeft: {
      type: 'floatout',
      direction: 'floatDown'
    },
    backOutRight: {
      type: 'floatout',
      direction: 'floatDown'
    },
    backOutUp: {
      type: 'floatout',
      direction: 'floatDown'
    },
    lightSpeedOutRight: {
      type: 'wipeexit',
      direction: 'right'
    },
    lightSpeedOutLeft: {
      type: 'wipeexit',
      direction: 'left'
    },
    shakeX: {
      type: 'teeter'
    },
    shakeY: {
      type: 'teeter'
    },
    headShake: {
      type: 'teeter'
    },
    swing: {
      type: 'teeter'
    },
    wobble: {
      type: 'teeter'
    },
    tada: {
      type: 'pulse'
    },
    jello: {
      type: 'teeter'
    },
    bounce: {
      type: 'pulse'
    },
    flash: {
      type: 'pulse'
    },
    pulse: {
      type: 'pulse'
    },
    rubberBand: {
      type: 'growshrink'
    },
    heartBeat: {
      type: 'pulse'
    }
  };
  const ANIMATION_TRIGGER_MAP = {
    click: 'onClick',
    meantime: 'withPrevious',
    auto: 'afterPrevious'
  } as const;

  const transitionForSlide = (mode?: Slide['turningMode']): pptxgen.SlideTransitionProps | undefined => {
    const mapped = transitionExportForMode(mode);
    return mapped as pptxgen.SlideTransitionProps | undefined;
  };

  const animationForElement = (elId: string, animations?: PPTAnimation[]): pptxgen.AnimationConfig | undefined => {
    if (!animations?.length) return undefined;
    for (const anim of animations) {
      if (anim.elId !== elId) continue;
      const mapped = ANIMATION_EFFECT_MAP[anim.effect];
      if (!mapped) continue;
      return {
        ...mapped,
        trigger: ANIMATION_TRIGGER_MAP[anim.trigger],
        duration: anim.duration
      };
    }
    return undefined;
  };

  const isEmptyHTMLText = (html?: string) => {
    if (!html) return true;
    const text = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&#8203;|\u200b/g, '');
    return text.trim().length === 0;
  };

  const formatHTML = (html: string, fallback?: {
    color?: string;
    fontSizePt?: number;
    minFontSizePt?: number;
    fontSizeScale?: number;
    align?: pptxgen.HAlign;
    paraSpaceBeforePt?: number;
    listParaSpaceBeforePt?: number;
  }) => formatHtmlForPptx(html, {
    ratioPx2Pt,
    defaultFontSize,
    color: fallback?.color,
    fontSizePt: fallback?.fontSizePt,
    minFontSizePt: fallback?.minFontSizePt,
    fontSizeScale: fallback?.fontSizeScale,
    align: fallback?.align,
    paraSpaceBeforePt: fallback?.paraSpaceBeforePt,
    listParaSpaceBeforePt: fallback?.listParaSpaceBeforePt,
    lang: language || undefined,
  });
  type Points = Array<{
    x: number;
    y: number;
    moveTo?: boolean;
  } | {
    x: number;
    y: number;
    curve: {
      type: 'arc';
      hR: number;
      wR: number;
      stAng: number;
      swAng: number;
    };
  } | {
    x: number;
    y: number;
    curve: {
      type: 'quadratic';
      x1: number;
      y1: number;
    };
  } | {
    x: number;
    y: number;
    curve: {
      type: 'cubic';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    };
  } | {
    close: true;
  }>;

  const formatPoints = (points: SvgPoints, scale = {
    x: 1,
    y: 1
  }): Points => {
    return points.map(point => {
      if (point.close !== undefined) {
        return {
          close: true
        };
      } else if (point.type === 'M') {
        return {
          x: point.x / ratioPx2Inch * scale.x,
          y: point.y / ratioPx2Inch * scale.y,
          moveTo: true
        };
      } else if (point.curve) {
        if (point.curve.type === 'cubic') {
          return {
            x: point.x / ratioPx2Inch * scale.x,
            y: point.y / ratioPx2Inch * scale.y,
            curve: {
              type: 'cubic',
              x1: (point.curve.x1 as number) / ratioPx2Inch * scale.x,
              y1: (point.curve.y1 as number) / ratioPx2Inch * scale.y,
              x2: (point.curve.x2 as number) / ratioPx2Inch * scale.x,
              y2: (point.curve.y2 as number) / ratioPx2Inch * scale.y
            }
          };
        } else if (point.curve.type === 'quadratic') {
          return {
            x: point.x / ratioPx2Inch * scale.x,
            y: point.y / ratioPx2Inch * scale.y,
            curve: {
              type: 'quadratic',
              x1: (point.curve.x1 as number) / ratioPx2Inch * scale.x,
              y1: (point.curve.y1 as number) / ratioPx2Inch * scale.y
            }
          };
        }
      }
      return {
        x: point.x / ratioPx2Inch * scale.x,
        y: point.y / ratioPx2Inch * scale.y
      };
    });
  };

  const getShadowOption = (shadow: PPTElementShadow): pptxgen.ShadowProps => {
    const c = formatColor(shadow.color);
    const {
      h,
      v
    } = shadow;
    let offset = 4;
    let angle = 45;
    if (h === 0 && v === 0) {
      offset = 4;
      angle = 45;
    } else if (h === 0) {
      if (v > 0) {
        offset = v;
        angle = 90;
      } else {
        offset = -v;
        angle = 270;
      }
    } else if (v === 0) {
      if (h > 0) {
        offset = h;
        angle = 1;
      } else {
        offset = -h;
        angle = 180;
      }
    } else if (h > 0 && v > 0) {
      offset = Math.max(h, v);
      angle = 45;
    } else if (h > 0 && v < 0) {
      offset = Math.max(h, -v);
      angle = 315;
    } else if (h < 0 && v > 0) {
      offset = Math.max(-h, v);
      angle = 135;
    } else if (h < 0 && v < 0) {
      offset = Math.max(-h, -v);
      angle = 225;
    }
    return {
      type: 'outer',
      color: c.color.replace('#', ''),
      opacity: c.alpha,
      blur: shadow.blur / ratioPx2Pt,
      offset,
      angle
    };
  };
  const dashTypeMap = {
    'solid': 'solid',
    'dashed': 'dash',
    'dotted': 'sysDot'
  };

  const getOutlineOption = (outline: PPTElementOutline): pptxgen.ShapeLineProps => {
    const c = formatColor(outline?.color || '#000000');
    const rounded = !!outline.radius;
    return {
      color: pptxColor(c.color, c.alpha),
      width: (outline.width || 1) / ratioPx2Pt,
      dashType: outline.style ? dashTypeMap[outline.style] as 'solid' | 'dash' | 'sysDot' : 'solid',
      cap: 'flat',
      join: rounded ? 'round' : 'miter',
      ...(rounded ? {} : { miterLimit: 800 })
    };
  };

  const lineArrowType = (point: LinePoint): 'none' | 'arrow' | 'oval' => {
    if (point === 'arrow') return 'arrow';
    if (point === 'dot') return 'oval';
    return 'none';
  };

  const parseCssPercent = (value?: string): number | undefined => {
    if (!value) return undefined;
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : undefined;
  };

  const imageRecolorFromFilters = (filters?: ImageElementFilters): pptxgen.ImageRecolorProps | undefined => {
    if (!filters) return undefined;
    const recolor: pptxgen.ImageRecolorProps = {};
    const gray = parseCssPercent(filters.grayscale);
    if (gray !== undefined && gray >= 50) recolor.grayscale = true;
    const bright = parseCssPercent(filters.brightness);
    if (bright !== undefined && bright !== 100) recolor.brightness = Math.max(-100, Math.min(100, bright - 100));
    const contrast = parseCssPercent(filters.contrast);
    if (contrast !== undefined && contrast !== 100) recolor.contrast = Math.max(-100, Math.min(100, contrast - 100));
    return Object.keys(recolor).length ? recolor : undefined;
  };

  const patternFill = (src: string): pptxgen.ShapeFillProps => ({
    type: 'image',
    image: /^data:/i.test(src) ? { data: src, sizing: 'stretch' } : { path: src, sizing: 'stretch' }
  });

  const mediaContentType = (src: string, extn?: string): string | undefined => {
    const dataMatch = src.match(/^data:([^;,]+)/i);
    if (dataMatch) return dataMatch[1];
    const mime: Record<string, string> = {
      mp4: 'video/mp4',
      m4v: 'video/mp4',
      mov: 'video/quicktime',
      wmv: 'video/x-ms-wmv',
      avi: 'video/x-msvideo',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      wav: 'audio/wav',
      wma: 'audio/x-ms-wma'
    };
    return extn ? mime[extn.toLowerCase()] : undefined;
  };

  const applyObjectMeta = (options: Record<string, unknown>, el: { id: string; name?: string; lock?: boolean }, hiddenIds: Set<string>, textLock = false) => {
    if (el.name) options.objectName = el.name;
    if (hiddenIds.has(el.id)) options.hidden = true;
    if (el.lock) {
      options.lock = textLock
        ? { noSelect: true, noMove: true, noResize: true, noTextEdit: true }
        : { noSelect: true, noMove: true, noResize: true };
    }
  };

  const applyPresentationMeta = (pptx: pptxgen) => {
    if (title) pptx.title = title;
    pptx.author = 'Fika';
    if (viewportRatio === 0.5625) pptx.slideSizeType = 'screen16x9';
    else if (viewportRatio === 0.625) pptx.slideSizeType = 'screen16x10';
    else if (viewportRatio === 0.75) pptx.slideSizeType = 'screen4x3';
    else pptx.slideSizeType = 'custom';
  };

  const getLinkOption = (link: PPTElementLink): pptxgen.HyperlinkProps | null => {
    const {
      type,
      target
    } = link;
    if (type === 'web') return {
      url: target
    };
    if (type === 'slide') {
      const index = slides.findIndex(slide => slide.id === target);
      if (index !== -1) return {
        slide: index + 1
      };
    }
    return null;
  };

  const isBase64Image = (url: string) => {
    return /^data:image\/[^;,]+(?:;[^;,]+)*;base64,/i.test(url);
  };

  const isSVGImage = (url: string) => {
    const isSVGBase64 = /^data:image\/svg\+xml(?:;[^;,]+)*;base64,/i.test(url);
    const isSVGUrl = /\.svg(?:[?#]|$)/i.test(url);
    return isSVGBase64 || isSVGUrl;
  };

  const isInlineDataUrl = (url: string) => {
    return /^data:/i.test(url);
  };

  const isForeignSource = (url: string) => {
    return /^(https?:|blob:)/i.test(url);
  };

  /** Cross-origin http(s) — direct fetch will fail CORS and browsers always log it. */
  const isCrossOriginHttp = (url: string) => {
    if (!/^https?:/i.test(url)) return false;
    try {
      return new URL(url, location.href).origin !== location.origin;
    } catch {
      return true;
    }
  };

  const rasterizeBitmapBlobToPngDataUrl = async (blob: Blob): Promise<string | null> => {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, bitmap.width);
        canvas.height = Math.max(1, bitmap.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(bitmap, 0, 0);
        return canvas.toDataURL('image/png');
      } finally {
        bitmap.close();
      }
    } catch {
      return null;
    }
  };

  /**
   * Read a Blob as a data URL for pptxgenjs `options.data` / `cover`.
   * Preserves animated GIFs intact for PowerPoint; converts AVIF and WebP (unsupported
   * by older PowerPoint/Impress builds and pptxgenjs imageDimensions) into PNG so
   * exported slides never render broken icons.
   */
  const blobToDataUrl = async (blob: Blob): Promise<string> => {
    const mime = (blob.type || '').split(';')[0].trim().toLowerCase();
    if (mime === 'image/avif' || mime === 'image/webp') {
      const converted = await rasterizeBitmapBlobToPngDataUrl(blob);
      if (converted) return converted;
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (typeof result === 'string') resolve(result);else reject(new Error('FileReader produced non-string result'));
      };
      reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
      reader.readAsDataURL(blob);
    });
  };

  /**
   * Fetch foreign media (images, video, audio, posters, shape patterns) from
   * the editor origin and convert it to a base64 data URL.
   *
   * pptxgenjs `writeFile()` fetches each `path` URL without credentials or the
   * host page CORS context. A bucket CORS/401/403/404 or a flaky network then
   * rejects the whole export as a generic "Export failed". Hosts such as
   * sciobot that store media as hosted URLs (not base64) always hit this.
   *
   * Flow:
   *  1. Cross-origin http(s) + host `exportMediaResolver` → proxy FIRST.
   *     Never probe with browser fetch: failed CORS always spams the console
   *     even when the rejection is caught (sciencefacts.net etc.).
   *  2. Same-origin / blob: direct `fetch` (`credentials: 'omit'`), then proxy.
   *  3. On total failure, return a tiny data: URL so pptxgenjs does not retry
   *     XHR and spam more CORS errors; count in `failed`.
   */
  const fetchSourceAsDataUrl = async (src: string, failed: Set<string>): Promise<string> => {
    if (!src) return src;
    if (isInlineDataUrl(src)) return src;
    if (!isForeignSource(src)) return src;
    // blob: srcs are session-scoped. Resolve them through the intern registry
    // (durable data URL or live Blob) instead of `fetch`: a blob URL from a
    // previous session is unrecoverable and fetching it only spams the console.
    if (isBlobUrl(src)) {
      const durable = persistableMediaSrc(src);
      if (durable !== src) return durable;
      const live = getInternedBlob(src);
      if (live) {
        try {
          return await blobToDataUrl(live);
        } catch {
        }
      }
      // A blob URL minted by another origin can never be fetched from here.
      let foreignOrigin = false;
      try {
        foreignOrigin = new URL(src.slice('blob:'.length)).origin !== location.origin;
      } catch {
        foreignOrigin = true;
      }
      if (foreignOrigin) {
        failed.add(src);
        return EMPTY_IMAGE_DATA_URL;
      }
    }
    const tryBlob = async (blob: Blob): Promise<string> => {
      if (!blob.type || /^(text\/html|text\/plain|application\/json)/i.test(blob.type)) {
        throw new Error(`unexpected mime: ${blob.type || 'empty'}`);
      }
      return blobToDataUrl(blob);
    };
    const tryResolver = async (): Promise<string | null> => {
      const resolver = mediaResolver;
      if (!resolver) return null;
      try {
        const resolved = await resolver(src);
        if (typeof resolved === 'string' && resolved) {
          if (isInlineDataUrl(resolved)) return resolved;
          if (isForeignSource(resolved)) {
            if (isCrossOriginHttp(resolved)) return null;
            const res = await fetch(resolved, {
              credentials: 'omit'
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await tryBlob(await res.blob());
          }
        }
      } catch {
      }
      return null;
    };

    if (isCrossOriginHttp(src) && mediaResolver) {
      const viaProxy = await tryResolver();
      if (viaProxy) return viaProxy;
      failed.add(src);
      return EMPTY_IMAGE_DATA_URL;
    }
    try {
      const res = await fetch(src, {
        credentials: 'omit'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await tryBlob(await res.blob());
    } catch {
    }
    const viaProxy = await tryResolver();
    if (viaProxy) return viaProxy;
    failed.add(src);
    return EMPTY_IMAGE_DATA_URL;
  };

  /**
   * Collect foreign media on `_slides` (image elements, image backgrounds,
   * shape patterns, video, audio, posters), resolve them to data URLs with a
   * concurrency cap before the export loop, and return original→resolved.
   * Failed sources stay as-is for the pptxgenjs path fallback and increment
   * `failed`. Every data/path branch looks up this map.
   */
  const resolveSlideSources = async (_slides: Slide[], failed: Set<string>): Promise<Map<string, string>> => {
    const srcs = new Set<string>();
    const collect = (src?: string) => {
      if (src && isForeignSource(src)) srcs.add(src);
    };
    for (const slide of _slides) {
      if (slide.background?.type === 'image') collect(slide.background.image?.src);
      if (!slide.elements) continue;
      for (const el of slide.elements) {
        if (el.type === 'image') {
          if (el.mediaState?.status !== 'pending' && el.mediaState?.status !== 'error') collect(el.src);
        } else if (el.type === 'shape' && el.pattern) collect(el.pattern);else if (el.type === 'video' || el.type === 'audio') {
          collect(el.src);
          if (el.type === 'video' && el.poster) collect(el.poster);
        }
      }
    }
    if (!srcs.size) return new Map();

    const CONCURRENCY = 6;
    const queue = Array.from(srcs);
    const resolved = new Map<string, string>();
    let cursor = 0;
    const workers: Promise<void>[] = [];
    const run = async () => {
      while (cursor < queue.length) {
        const src = queue[cursor++];
        resolved.set(src, await fetchSourceAsDataUrl(src, failed));
      }
    };
    for (let i = 0; i < Math.min(CONCURRENCY, queue.length); i++) workers.push(run());
    await Promise.all(workers);
    return resolved;
  };

  /** Map Fika DrawingML effect extras onto pptxgenjs shape/image options (4.1.12+). */
  const applyEffectsOption = (options: Record<string, unknown>, effects?: PPTElementEffects): void => {
    if (!effects) return;
    if (effects.glow) {
      options.glow = {
        size: effects.glow.radius / ratioPx2Pt,
        color: formatColor(effects.glow.color).color,
        opacity: effects.glow.opacity
      };
    }
    if (effects.softEdge) {
      options.softEdge = {
        radius: effects.softEdge.radius / ratioPx2Pt
      };
    }
    if (effects.reflection) {
      options.reflection = {
        blur: effects.reflection.blur / ratioPx2Pt,
        distance: effects.reflection.distance / ratioPx2Pt,
        direction: effects.reflection.direction,
        opacity: effects.reflection.opacity,
        scaleY: effects.reflection.scaleY
      };
    }
    if (effects.innerShadow) {
      options.shadow = {
        type: 'inner',
        color: formatColor(effects.innerShadow.color).color,
        blur: effects.innerShadow.blur / ratioPx2Pt,
        offset: Math.hypot(effects.innerShadow.h, effects.innerShadow.v) / ratioPx2Pt,
        angle: Math.atan2(effects.innerShadow.v, effects.innerShadow.h) * 180 / Math.PI,
        opacity: effects.innerShadow.opacity ?? 0.75
      };
    }
  };

  const exportPPTX = async (_slides: Slide[], masterOverwrite = true, ignoreMedia = true): Promise<Blob> => {
    if (exportJob.running.value) throw new Error('An export is already running');
    const worker = createExportWorker();
    const gen = exportJob.start(_slides.length);
    const yieldIfNeeded = exportTimeSlice();
    try {
      await tickExportProgress(0, 0, gen);

      let stamp: ResolvedExportWatermark | null;
      try {
        stamp = await resolveExportWatermark(watermarkResolver);
      } catch (error) {
        console.error('PPTX export failed to resolve the watermark:', error);
        throw error;
      }
      let metadata: FikaExportMetadata | null;
      try {
        metadata = await resolveExportMetadata(metadataResolver, { format: 'pptx', title });
      } catch (error) {
        console.error('PPTX export failed to resolve the document metadata:', error);
        throw error;
      }

      const excludesMedia = ignoreMedia && _slides.some(slide => slide.elements.some(el => el.type === 'audio' || el.type === 'video'));
      const retained = options.preserveSourcePackage && !options.hiddenElementIds?.length && !excludesMedia
        ? tryGetCleanRetainedPackage(_slides, { title, theme, viewportSize, viewportRatio, viewportWidthInches })
        : null;
      if (retained) {
        try {
          await tickExportProgress(0.96, _slides.length + 1, gen);
          const bytes = stamp || metadata
            ? new Uint8Array(await worker.request<ArrayBuffer>('stamp', { bytes: retained, metadata, watermark: stamp?.watermark ?? null, images: stamp ? {
              onLight: stamp.onLight,
              onDark: stamp.onDark,
              slideSurfaces: _slides.map((slide) => slideWatermarkSurface(slide.background, theme.backgroundColor)),
              masterSurface: slideWatermarkSurface(undefined, theme.backgroundColor),
            } : null }))
            : new Uint8Array(retained);
          return new Blob([new Uint8Array(bytes)], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
        } catch {
        }
      }
      const { pptx, commands } = recordPptxExport();
      applyPresentationMeta(pptx);
      applyPPTXTheme(pptx);
      const hiddenIds = new Set(options.hiddenElementIds ?? []);
      const failedSources = new Set<string>();
      let sources: Map<string, string> = new Map();
      try {
        await prepareLatexToOmml();
        await tickExportProgress(0.04, 0);

        sources = await resolveSlideSources(_slides, failedSources);
        await tickExportProgress(0.08, 0);

        await tickExportProgress(0.1, 0);
        setPPTXLayout(pptx);
        if (masterOverwrite) {
          const {
            color: bgColor,
            alpha: bgAlpha
          } = formatColor(theme.backgroundColor);
          pptx.defineSlideMaster({
            title: 'ScioBot',
            background: {
              color: bgColor,
              transparency: (1 - bgAlpha) * 100
            }
          });
        }

        let phMasterSeq = 0;
        const BODY_TEXT_TYPES = ['subtitle', 'content', 'item', 'itemTitle'];
        const seenSections = new Set<string>();
        const slideCount = _slides.length;
        const SLIDE_START = 0.1;
        const SLIDE_END = 0.92;
        for (let i = 0; i < slideCount; i++) {
          const slide = _slides[i];
          await tickExportProgress(SLIDE_START + i / Math.max(1, slideCount) * (SLIDE_END - SLIDE_START), i, gen);
          if (slide.sectionTag && !seenSections.has(slide.sectionTag.id)) {
            seenSections.add(slide.sectionTag.id);
            pptx.addSection({
              title: slide.sectionTag.title || 'Section'
            });
          }

          const phBindings = new Map<string, 'title' | 'body'>();
          type MasterObjects = NonNullable<pptxgen.SlideMasterProps['objects']>;
          const masterObjects: MasterObjects = [];
          if (slide.elements) {
            const titleEl = slide.elements.find(el => el.type === 'text' && el.textType === 'title') as PPTTextElement | undefined;
            const bodyEl = slide.elements.find(el => el.type === 'text' && BODY_TEXT_TYPES.includes(el.textType || '')) as PPTTextElement | undefined;
            const registerPlaceholder = (el: PPTTextElement, name: 'title' | 'body', type: 'title' | 'body') => {
              phBindings.set(el.id, name);
              const inset = el.inset ?? DEFAULT_TEXT_INSET;
              const boxHeight = isEmptyHTMLText(el.content) ? getPlaceholderBaselineHeight(el) : el.height;
              const fontSizePx = el.placeholderFontSize ?? (type === 'title' ? 28 : 20);
              masterObjects.push({
                placeholder: {
                  options: {
                    name,
                    type,
                    x: el.left / ratioPx2Inch,
                    y: el.top / ratioPx2Inch,
                    w: el.width / ratioPx2Inch,
                    h: boxHeight / ratioPx2Inch,
                    valign: el.vAlign || 'top',
                    align: el.placeholderAlign || (type === 'title' ? 'center' : 'left'),
                    margin: insetToPptxMargin(inset),
                    fontFace: el.defaultFontName || pptxDefaultFontFace(),
                    fontSize: fontSizePx / ratioPx2Pt
                  },
                  text: ''
                }
              });
            };
            if (titleEl) registerPlaceholder(titleEl, 'title', 'title');
            if (bodyEl) registerPlaceholder(bodyEl, 'body', 'body');
          }
          let pptxSlide: ReturnType<typeof pptx.addSlide>;
          if (masterObjects.length) {
            const masterName = `ScioBot_${phMasterSeq++}`;
            const masterProps: pptxgen.SlideMasterProps = {
              title: masterName,
              objects: masterObjects
            };
            if (masterOverwrite) {
              const {
                color: bgColor,
                alpha: bgAlpha
              } = formatColor(theme.backgroundColor);
              masterProps.background = {
                color: bgColor,
                transparency: (1 - bgAlpha) * 100
              };
            }
            pptx.defineSlideMaster(masterProps);
            pptxSlide = pptx.addSlide({
              masterName
            });
          } else {
            pptxSlide = pptx.addSlide();
          }

          const transition = transitionForSlide(slide.turningMode);
          if (transition) pptxSlide.addTransition(transition);

          if (slide.notes?.length) {
            for (const note of slide.notes) {
              pptxSlide.addComment({
                text: note.content,
                author: note.user || 'Fika',
                startDate: new Date(note.time).toISOString(),
                replies: (note.replies || []).map(r => ({
                  text: r.content,
                  author: r.user || 'Fika'
                }))
              });
            }
          }
          if (slide.background) {
            const background = slide.background;
            if (background.type === 'image' && background.image) {
              const bgSrc = sources.get(background.image.src) ?? background.image.src;
              if (isSVGImage(bgSrc)) {
                pptxSlide.addImage({
                  data: bgSrc,
                  x: 0,
                  y: 0,
                  w: viewportSize / ratioPx2Inch,
                  h: viewportSize * viewportRatio / ratioPx2Inch
                });
              } else if (isBase64Image(bgSrc)) {
                pptxSlide.background = {
                  data: bgSrc
                };
              } else {
                pptxSlide.background = {
                  path: bgSrc
                };
              }
            } else if (background.type === 'solid' && background.color) {
              const c = formatColor(background.color);
              pptxSlide.background = {
                color: c.color,
                transparency: (1 - c.alpha) * 100
              };
            } else if (background.type === 'gradient' && background.gradient) {
              const gradientFill = gradientToPptxFill(background.gradient);
              if (gradientFill) {
                pptxSlide.background = gradientFill;
              } else {
                const colors = background.gradient.colors;
                const color1 = colors[0].color;
                const color2 = colors[colors.length - 1].color;
                const color = tinycolor.mix(color1, color2).toHexString();
                const c = formatColor(color);
                pptxSlide.background = {
                  color: c.color,
                  transparency: (1 - c.alpha) * 100
                };
              }
            }
          }
          if (slide.remark) {
            pptxSlide.addNotes(speakerNotesToText(slide.remark));
          }
          if (!slide.elements) continue;
          for (const el of slide.elements) {
            await yieldIfNeeded();
            if (el.type === 'text') {
              const phName = phBindings.get(el.id);

              if (isEmptyHTMLText(el.content) && (phName || el.placeholder)) continue;

              const inset = el.inset ?? DEFAULT_TEXT_INSET;
              const baseFontSizePx = Math.max(el.placeholderFontSize ?? defaultFontSize, el.minFontSize ?? 0);
              const baseFontSizePt = baseFontSizePx / ratioPx2Pt;
              const minFontSizePt = el.minFontSize ? el.minFontSize / ratioPx2Pt : undefined;
              const fitScale = el.fixedHeight && !el.vertical
                ? textFitScaleForHtml(el.content, {
                    innerWidth: Math.max(1, el.width - inset[1] - inset[3]),
                    innerHeight: Math.max(1, el.height - inset[0] - inset[2]),
                    defaultFontFamily: el.defaultFontName || pptxDefaultFontFace(),
                    defaultSize: baseFontSizePx,
                    lineHeight: el.lineHeight ?? 1.5,
                    letterSpacing: el.wordSpace || 0,
                    blockSpace: el.paragraphSpace === undefined ? 5 : el.paragraphSpace,
                    minFontSize: el.minFontSize,
                  })
                : 1;
              const defaultColorFmt = el.defaultColor ? formatColor(el.defaultColor) : undefined;
              const defaultColor = defaultColorFmt ? defaultColorFmt.color : undefined;
              const paraSpaceBeforePt = (el.paragraphSpace === undefined ? 5 : el.paragraphSpace) / ratioPx2Pt;
              const textProps = formatHTML(el.content, {
                color: defaultColor,
                fontSizePt: baseFontSizePt,
                minFontSizePt,
                align: el.placeholderAlign,
                paraSpaceBeforePt,
                listParaSpaceBeforePt: el.paragraphSpace !== undefined ? el.paragraphSpace / ratioPx2Pt : undefined,
              });
              const options: pptxgen.TextPropsOptions = {
                x: el.left / ratioPx2Inch,
                y: el.top / ratioPx2Inch,
                w: el.width / ratioPx2Inch,
                h: el.height / ratioPx2Inch,
                fontSize: minFontSizePt ? Math.max(baseFontSizePt, minFontSizePt) : baseFontSizePt,
                fontFace: pptxDefaultFontFace(),
                color: '#000000',
                valign: el.vAlign || 'top',
                margin: insetToPptxMargin(inset),
                lineSpacingMultiple: 1.5 / 1.25
              };
              if (el.rotate) options.rotate = el.rotate;
              if (el.wordSpace) options.charSpacing = el.wordSpace / ratioPx2Pt;
              if (el.lineHeight) options.lineSpacingMultiple = el.lineHeight / 1.25;
              if (el.fill) {
                const c = formatColor(el.fill);
                const opacity = el.opacity === undefined ? 1 : el.opacity;
                options.fill = {
                  color: pptxColor(c.color, c.alpha * opacity)
                };
              }
              if (defaultColorFmt) options.color = pptxColor(defaultColorFmt.color, defaultColorFmt.alpha);
              if (el.defaultFontName) options.fontFace = el.defaultFontName;
              if (el.placeholderAlign) options.align = el.placeholderAlign;
              if (el.shadow) options.shadow = getShadowOption(el.shadow);
              applyEffectsOption(options as Record<string, unknown>, el.effects);
              if (el.outline?.width) options.line = getOutlineOption(el.outline);
              if (el.outline?.radius) {
                const rectRadius = outlineRadiusToPptxRectRadius(el.outline.radius, el.width, el.height, ratioPx2Inch);
                if (rectRadius > 0) {
                  options.rectRadius = rectRadius;
                  options.shape = pptx.ShapeType.roundRect;
                }
              }
              if (el.opacity !== undefined) options.transparency = (1 - el.opacity) * 100;
              if (el.vertical) options.vert = 'eaVert';
              if (el.fixedHeight) {
                options.fit = 'shrink';
                if (fitScale < 1) {
                  options.fontScale = Math.max(1, Math.min(100, Math.round(fitScale * 100)));
                }
              }
              if (phName) options.placeholder = phName;
              if (!el.fixedHeight && !phName && !el.placeholder) options.fit = 'resize';
              applyObjectMeta(options as Record<string, unknown>, el, hiddenIds, true);
              const animation = animationForElement(el.id, slide.animations);
              if (animation) options.animation = animation;
              pptxSlide.addText(textProps, options);
            } else if (el.type === 'image') {
              let imgSrc = sources.get(el.src) ?? el.src;
              const isUnresolvedSlot = !imgSrc || el.mediaState?.status === 'pending' || el.mediaState?.status === 'error';
              if (isUnresolvedSlot) {
                const isErrorSlot = el.mediaState?.status === 'error';
                const placeholderOptions: pptxgen.ShapeProps = {
                  x: el.left / ratioPx2Inch,
                  y: el.top / ratioPx2Inch,
                  w: el.width / ratioPx2Inch,
                  h: el.height / ratioPx2Inch,
                  fill: { color: isErrorSlot ? 'FDF2F4' : 'EEF2F6' },
                  line: el.outline?.width
                    ? getOutlineOption(el.outline)
                    : { color: isErrorSlot ? 'F43F5E' : 'CBD5E1', width: 1, dashType: 'dash' }
                };
                if (el.rotate) placeholderOptions.rotate = el.rotate;
                if (el.radius && el.clip?.shape !== 'ellipse') {
                  placeholderOptions.rectRadius = outlineRadiusToPptxRectRadius(el.radius, el.width, el.height, ratioPx2Inch);
                }
                if (el.shadow) placeholderOptions.shadow = getShadowOption(el.shadow);
                applyObjectMeta(placeholderOptions as Record<string, unknown>, el, hiddenIds);
                pptxSlide.addShape(
                  el.clip?.shape === 'ellipse'
                    ? pptx.ShapeType.ellipse
                    : el.radius
                      ? pptx.ShapeType.roundRect
                      : pptx.ShapeType.rect,
                  placeholderOptions
                );
                continue;
              }
              if (typeof document !== 'undefined' && typeof createImageBitmap === 'function' && /^data:image\/(webp|avif)[;,]/i.test(imgSrc)) {
                try {
                  const res = await fetch(imgSrc);
                  const converted = await rasterizeBitmapBlobToPngDataUrl(await res.blob());
                  if (converted) imgSrc = converted;
                } catch {
                }
              }
              const options: pptxgen.ImageProps = {
                x: el.left / ratioPx2Inch,
                y: el.top / ratioPx2Inch,
                w: el.width / ratioPx2Inch,
                h: el.height / ratioPx2Inch
              };
              if (el.altText !== undefined) options.altText = el.altText;
              if (isBase64Image(imgSrc)) options.data = imgSrc;else options.path = imgSrc;
              if (el.flipH) options.flipH = el.flipH;
              if (el.flipV) options.flipV = el.flipV;
              if (el.rotate) options.rotate = el.rotate;
              if (el.link) {
                const linkOption = getLinkOption(el.link);
                if (linkOption) options.hyperlink = linkOption;
              }
              if (el.filters?.opacity) options.transparency = 100 - parseInt(el.filters?.opacity);
              const recolor = imageRecolorFromFilters(el.filters);
              if (recolor) options.recolor = recolor;
              const isEllipseClip = el.clip?.shape === 'ellipse';
              if (el.radius && !isEllipseClip) {
                options.rectRadius = outlineRadiusToPptxRectRadius(el.radius, el.width, el.height, ratioPx2Inch);
              }
              if (el.outline?.width) options.line = getOutlineOption(el.outline);
              if (el.shadow) options.shadow = getShadowOption(el.shadow);
              applyEffectsOption(options as Record<string, unknown>, el.effects);
              applyObjectMeta(options as Record<string, unknown>, el, hiddenIds);
              if (el.clip) {
                if (isEllipseClip) options.rounding = true;
                const { crop } = getPPTXImageCrop(el.width, el.height, normalizeImageClipRange(el.clip.range), ratioPx2Inch);
                if (crop.l > 0 || crop.t > 0 || crop.r > 0 || crop.b > 0) {
                  options.crop = crop;
                }
              }
              const animation = animationForElement(el.id, slide.animations);
              if (animation) options.animation = animation;
              pptxSlide.addImage(options);
            } else if (el.type === 'shape') {
              if (el.special) {
                const container = document.createElement('div');
                const [{ createElement }, { createRoot }, { flushSync }, { default: BaseShapeElement }] = await Promise.all([
                  import('react'),
                  import('react-dom/client'),
                  import('react-dom'),
                  import('@/views/components/element/ShapeElement/BaseShapeElement'),
                ]);
                const root = createRoot(container);
                flushSync(() => {
                  root.render(createElement(BaseShapeElement, { elementInfo: el }));
                });
                const svgRef = container.querySelector('svg');
                const base64SVG = svgRef ? svg2Base64(svgRef) : '';
                root.unmount();
                if (!base64SVG) continue;
                const options: pptxgen.ImageProps = {
                  data: base64SVG,
                  x: el.left / ratioPx2Inch,
                  y: el.top / ratioPx2Inch,
                  w: el.width / ratioPx2Inch,
                  h: el.height / ratioPx2Inch
                };
                if (el.rotate) options.rotate = el.rotate;
                if (el.flipH) options.flipH = el.flipH;
                if (el.flipV) options.flipV = el.flipV;
                if (el.shadow) options.shadow = getShadowOption(el.shadow);
                applyEffectsOption(options as Record<string, unknown>, el.effects);
                applyObjectMeta(options as Record<string, unknown>, el, hiddenIds);
                if (el.link) {
                  const linkOption = getLinkOption(el.link);
                  if (linkOption) options.hyperlink = linkOption;
                }
                const animation = animationForElement(el.id, slide.animations);
                if (animation) options.animation = animation;
                pptxSlide.addImage(options);
              } else {
                const scale = {
                  x: el.width / el.viewBox[0],
                  y: el.height / el.viewBox[1]
                };
                const points = formatPoints(pptxPathPoints(resolveShapePaintPath(el)), scale);
                let fillColor = formatColor(el.fill);
                const gradientFill = el.gradient ? gradientToPptxFill(el.gradient) : null;
                if (el.gradient && !gradientFill) {
                  const colors = el.gradient.colors;
                  const color1 = colors[0].color;
                  const color2 = colors[colors.length - 1].color;
                  const color = tinycolor.mix(color1, color2).toHexString();
                  fillColor = formatColor(color);
                }
                const opacity = el.opacity === undefined ? 1 : el.opacity;
                const patternSrc = el.pattern ? sources.get(el.pattern) ?? el.pattern : '';
                const options: pptxgen.ShapeProps = {
                  x: el.left / ratioPx2Inch,
                  y: el.top / ratioPx2Inch,
                  w: el.width / ratioPx2Inch,
                  h: el.height / ratioPx2Inch,
                  fill: patternSrc ? patternFill(patternSrc) : gradientFill ?? {
                    color: pptxColor(fillColor.color, fillColor.alpha * opacity)
                  },
                  points
                };
                if (el.flipH) options.flipH = el.flipH;
                if (el.flipV) options.flipV = el.flipV;
                if (el.shadow) options.shadow = getShadowOption(el.shadow);
                applyEffectsOption(options as Record<string, unknown>, el.effects);
                applyObjectMeta(options as Record<string, unknown>, el, hiddenIds, !!el.text);
                if (el.outline?.width) options.line = getOutlineOption(el.outline);
                if (el.outline?.radius) options.rectRadius = outlineRadiusToPptxRectRadius(el.outline.radius, el.width, el.height, ratioPx2Inch);
                if (el.rotate) options.rotate = el.rotate;
                if (el.link) {
                  const linkOption = getLinkOption(el.link);
                  if (linkOption) options.hyperlink = linkOption;
                }
                const animation = animationForElement(el.id, slide.animations);
                if (animation) options.animation = animation;
                if (points.length) pptxSlide.addShape('custGeom' as pptxgen.ShapeType, options);
              }
              if (el.text) {
                const inset = el.text.inset ?? DEFAULT_TEXT_INSET;
                const shapeBaseFontSizePx = Math.max(defaultFontSize, el.text.minFontSize ?? 0);
                const shapeFontSizePt = shapeBaseFontSizePx / ratioPx2Pt;
                const shapeMinFontSizePt = el.text.minFontSize ? el.text.minFontSize / ratioPx2Pt : undefined;
                const shapeFitScale = el.text.fixedHeight
                  ? textFitScaleForHtml(el.text.content, {
                      innerWidth: Math.max(1, el.width - inset[1] - inset[3]),
                      innerHeight: Math.max(1, el.height - inset[0] - inset[2]),
                      defaultFontFamily: el.text.defaultFontName || pptxDefaultFontFace(),
                      defaultSize: shapeBaseFontSizePx,
                      lineHeight: el.text.lineHeight ?? 1.5,
                      letterSpacing: el.text.wordSpace || 0,
                      blockSpace: el.text.paragraphSpace === undefined ? 5 : el.text.paragraphSpace,
                      minFontSize: el.text.minFontSize,
                    })
                  : 1;
                const shapeDefaultColor = el.text.defaultColor ? formatColor(el.text.defaultColor).color : undefined;
                const shapeParaSpaceBeforePt = (el.text.paragraphSpace === undefined ? 5 : el.text.paragraphSpace) / ratioPx2Pt;
                const textProps = formatHTML(el.text.content, {
                  color: shapeDefaultColor,
                  fontSizePt: shapeFontSizePt,
                  minFontSizePt: shapeMinFontSizePt,
                  paraSpaceBeforePt: shapeParaSpaceBeforePt,
                  listParaSpaceBeforePt: el.text.paragraphSpace !== undefined ? el.text.paragraphSpace / ratioPx2Pt : undefined,
                });
                const options: pptxgen.TextPropsOptions = {
                  x: el.left / ratioPx2Inch,
                  y: el.top / ratioPx2Inch,
                  w: el.width / ratioPx2Inch,
                  h: el.height / ratioPx2Inch,
                  fontSize: shapeMinFontSizePt ? Math.max(shapeFontSizePt, shapeMinFontSizePt) : shapeFontSizePt,
                  fontFace: pptxDefaultFontFace(),
                  color: '#000000',
                  lineSpacingMultiple: (el.text.lineHeight ?? 1.5) / 1.25,
                  margin: insetToPptxMargin(inset),
                  valign: el.text.align
                };
                if (el.rotate) options.rotate = el.rotate;
                if (el.text.wordSpace) options.charSpacing = el.text.wordSpace / ratioPx2Pt;
                if (shapeDefaultColor) options.color = shapeDefaultColor;
                if (el.text.defaultFontName) options.fontFace = el.text.defaultFontName;
                if (el.text.fixedHeight) {
                  options.fit = 'shrink';
                  if (shapeFitScale < 1) {
                    options.fontScale = Math.max(1, Math.min(100, Math.round(shapeFitScale * 100)));
                  }
                }
                pptxSlide.addText(textProps, options);
              }
            } else if (el.type === 'line') {
              const path = getLineElementPath(el);
              const points = formatPoints(pptxPathPoints(path));
              if (!points.length) continue;
              const {
                minX,
                maxX,
                minY,
                maxY
              } = getElementRange(el);
              const c = formatColor(el.color);
              const options: pptxgen.ShapeProps = {
                x: el.left / ratioPx2Inch,
                y: el.top / ratioPx2Inch,
                w: (maxX - minX) / ratioPx2Inch,
                h: (maxY - minY) / ratioPx2Inch,
                line: {
                  color: pptxColor(c.color, c.alpha),
                  width: el.width / ratioPx2Pt,
                  dashType: dashTypeMap[el.style] as 'solid' | 'dash' | 'sysDot',
                  cap: 'flat',
                  join: 'round',
                  beginArrowType: lineArrowType(el.points[0]),
                  endArrowType: lineArrowType(el.points[1])
                },
                points
              };
              if (el.shadow) options.shadow = getShadowOption(el.shadow);
              applyObjectMeta(options as Record<string, unknown>, el, hiddenIds);
              const animation = animationForElement(el.id, slide.animations);
              if (animation) options.animation = animation;
              pptxSlide.addShape('custGeom' as pptxgen.ShapeType, options);
            } else if (el.type === 'chart') {
              const chartData: pptxgen.IOptsChartData[] = [];
              for (let i = 0; i < el.data.series.length; i++) {
                const item = el.data.series[i];
                chartData.push({
                  name: el.data.legends?.[i] || getLL().export.chartSeries({
                    index: i + 1
                  }),
                  labels: el.data.labels as unknown as string[][],
                  values: item
                });
              }
              let chartColors: string[] = [];
              if (el.themeColors.length === 10) chartColors = el.themeColors.map(color => formatColor(color).color);else if (el.themeColors.length === 1) chartColors = tinycolor(el.themeColors[0]).analogous(10).map(color => formatColor(color.toHexString()).color);else {
                const len = el.themeColors.length;
                const supplement = tinycolor(el.themeColors[len - 1]).analogous(10 + 1 - len).map(color => color.toHexString());
                chartColors = [...el.themeColors.slice(0, len - 1), ...supplement].map(color => formatColor(color).color);
              }
              const options: pptxgen.IChartOpts = {
                x: el.left / ratioPx2Inch,
                y: el.top / ratioPx2Inch,
                w: el.width / ratioPx2Inch,
                h: el.height / ratioPx2Inch,
                chartColors: el.chartType === 'pie' || el.chartType === 'ring' ? chartColors : chartColors.slice(0, el.data.series.length)
              };
              const textColor = formatColor(resolveChartLabelColor(el, {
                background: slide.background,
                fallbackSurface: theme.backgroundColor,
                fontColor: theme.fontColor
              })).color;
              options.catAxisLabelColor = textColor;
              options.valAxisLabelColor = textColor;
              // Unset charts export a touch above the 12px on-canvas default —
              // PowerPoint's chart text reads smaller than the ECharts render.
              const fontSize = (el.options?.fontSize ?? 14) / ratioPx2Pt;
              options.catAxisLabelFontSize = fontSize;
              options.valAxisLabelFontSize = fontSize;
              const chartLocaleFmt = pptxChartLocaleFormatCode(language);
              const hasDecimalValues = el.data.series.some(series => series.some(v => typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)));
              if (chartLocaleFmt) {
                options.valAxisLabelFormatCode = chartLocaleFmt;
                options.dataLabelFormatCode = chartLocaleFmt;
              } else if (hasDecimalValues) {
                options.dataLabelFormatCode = 'General';
              }
              if (el.fill || el.outline) {
                const plotArea: pptxgen.IChartPropsFillLine = {};
                if (el.fill) {
                  plotArea.fill = {
                    color: formatColor(el.fill).color
                  };
                }
                if (el.outline) {
                  plotArea.border = {
                    pt: el.outline.width! / ratioPx2Pt,
                    color: formatColor(el.outline.color!).color
                  };
                }
                options.plotArea = plotArea;
              }
              if (el.data.series.length > 1 && el.chartType !== 'scatter' || el.chartType === 'pie' || el.chartType === 'ring') {
                options.showLegend = true;
                options.legendPos = 'b';
                options.legendColor = textColor;
                options.legendFontSize = fontSize;
              }
              let type = pptx.ChartType.bar;
              if (el.chartType === 'bar') {
                type = pptx.ChartType.bar;
                options.barDir = 'col';
                if (el.options?.stack) options.barGrouping = 'stacked';else options.barOverlapPct = 0; 
              } else if (el.chartType === 'column') {
                type = pptx.ChartType.bar;
                options.barDir = 'bar';
                if (el.options?.stack) options.barGrouping = 'stacked';else options.barOverlapPct = 0;
              } else if (el.chartType === 'line') {
                type = pptx.ChartType.line;
                if (el.options?.lineSmooth) options.lineSmooth = true;
              } else if (el.chartType === 'area') {
                type = pptx.ChartType.area;
              } else if (el.chartType === 'radar') {
                type = pptx.ChartType.radar;
              } else if (el.chartType === 'scatter') {
                type = pptx.ChartType.scatter;
                options.lineSize = 0;
              } else if (el.chartType === 'pie') {
                type = pptx.ChartType.pie;
              } else if (el.chartType === 'ring') {
                type = pptx.ChartType.doughnut;
                options.holeSize = 60;
              }
              applyObjectMeta(options as Record<string, unknown>, el, hiddenIds);
              pptxSlide.addChart(type, chartData, options);
            } else if (el.type === 'table') {
              const hiddenCells = [];
              for (let i = 0; i < el.data.length; i++) {
                const rowData = el.data[i];
                for (let j = 0; j < rowData.length; j++) {
                  const cell = rowData[j];
                  if (cell.colspan > 1 || cell.rowspan > 1) {
                    for (let row = i; row < i + cell.rowspan; row++) {
                      for (let col = row === i ? j + 1 : j; col < j + cell.colspan; col++) hiddenCells.push(`${row}_${col}`);
                    }
                  }
                }
              }
              const tableData = [];
              const theme = el.theme;
              let headerColor: FormatColor | null = null;
              let stripeColor: FormatColor | null = null;
              let stripeAltColor: FormatColor | null = null;
              if (theme) {
                const palette = getTableThemeColors(theme.color);
                headerColor = formatColor(palette.header);
                stripeColor = formatColor(palette.stripe);
                stripeAltColor = formatColor(palette.stripeAlt);
              }
              for (let i = 0; i < el.data.length; i++) {
                const row = el.data[i];
                const _row = [];
                for (let j = 0; j < row.length; j++) {
                  const cell = row[j];
                  const cellOptions: pptxgen.TableCellProps = {
                    colspan: cell.colspan,
                    rowspan: cell.rowspan,
                    bold: cell.textFormat !== 'html' && (cell.style?.bold || false),
                    italic: cell.textFormat !== 'html' && (cell.style?.em || false),
                    underline: {
                      style: cell.textFormat !== 'html' && cell.style?.underline ? 'sng' : 'none'
                    },
                    align: cell.style?.align || 'left',
                    valign: cell.style?.vAlign || 'top',
                    fontFace: cell.style?.fontname || pptxDefaultFontFace(),
                    fontSize: (cell.style?.fontsize ? parseFloat(cell.style.fontsize) * (/pt$/i.test(cell.style.fontsize) ? 4 / 3 : 1) : 14) / ratioPx2Pt
                  };
                  let fillColor: FormatColor | null = null;
                  if (theme && headerColor && stripeColor && stripeAltColor) {
                    let c: FormatColor = i % 2 === 0 ? stripeAltColor : stripeColor;
                    if (theme.rowHeader && i === 0) c = headerColor;else if (theme.rowFooter && i === el.data.length - 1) c = headerColor;else if (theme.colHeader && j === 0) c = headerColor;else if (theme.colFooter && j === row.length - 1) c = headerColor;
                    fillColor = c;
                  }
                  if (cell.style?.backcolor) {
                    const c = formatColor(cell.style.backcolor);
                    fillColor = c;
                  }
                  if (fillColor) cellOptions.fill = tableCellExportFill(fillColor, !!theme);
                  if (cell.style && ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'].some(key => key in cell.style!)) {
                    cellOptions.border = [cell.style.borderTopWidth, cell.style.borderRightWidth, cell.style.borderBottomWidth, cell.style.borderLeftWidth].map(width => ({
                      type: (width ?? el.outline.width) === 0 ? 'none' as const : el.outline.style === 'solid' ? 'solid' as const : 'dash' as const,
                      pt: (width ?? el.outline.width) / ratioPx2Pt,
                      color: formatColor(el.outline.color).color,
                    })) as [pptxgen.BorderProps, pptxgen.BorderProps, pptxgen.BorderProps, pptxgen.BorderProps];
                  }
                  if (cell.style?.color) cellOptions.color = formatColor(cell.style.color).color;
                  if (!hiddenCells.includes(`${i}_${j}`)) {
                    const cellMathStyle = { color: cellOptions.color as string | undefined, fontSizePt: cellOptions.fontSize, lang: language || undefined };
                    const text = cell.textFormat === 'html'
                      ? (typeof document !== 'undefined'
                          ? richTableCellExportText(cell, cellMathStyle, ratioPx2Pt)
                          : formatHTML(cell.text, { color: cellMathStyle.color, fontSizePt: cellMathStyle.fontSizePt, align: cellOptions.align }))
                      : tableCellExportText(cell.text, cellMathStyle);
                    _row.push({
                      // Resolve inheritance before handing runs to the writer: an omitted
                      // alignment next to an inherited one must not create a new paragraph.
                      text: typeof text === 'string' ? text : text.map(run => ({ ...run, options: { ...run.options, align: run.options?.align || cellOptions.align } })),
                      options: cellOptions
                    });
                  }
                }
                if (_row.length) tableData.push(_row);
              }
              const options: pptxgen.TableProps = {
                x: el.left / ratioPx2Inch,
                y: el.top / ratioPx2Inch,
                w: el.width / ratioPx2Inch,
                h: el.height / ratioPx2Inch,
                colW: el.colWidths.map(item => el.width * item / ratioPx2Inch)
              };
              if (el.outline.width && el.outline.color) {
                options.border = {
                  type: el.outline.style === 'solid' ? 'solid' : 'dash',
                  pt: el.outline.width / ratioPx2Pt,
                  color: formatColor(el.outline.color).color
                };
              }
              const animation = animationForElement(el.id, slide.animations);
              if (animation) options.animation = animation;
              applyObjectMeta(options as Record<string, unknown>, el, hiddenIds);
              pptxSlide.addTable(tableData, options);
            } else if (el.type === 'latex') {
              const color = formatColor(el.color || '#000000').color;
              const paintScale = latexPaintScale(el);
              const fontSizePt = LATEX_ELEMENT_FONT_SIZE * paintScale / ratioPx2Pt;
              const ommlRaw = tryLatexToOmmlSync(el.latex);
              const omml = ommlRaw ? applyOmmlRunStyle(ommlRaw, {
                color,
                fontSizePt,
                lang: language || undefined,
              }) : null;
              const fallbackImage = await buildLatexFallbackImage(el, color, ratioPx2Inch);
              const options: pptxgen.TextPropsOptions = {
                x: el.left / ratioPx2Inch,
                y: el.top / ratioPx2Inch,
                w: el.width / ratioPx2Inch,
                h: el.height / ratioPx2Inch,
                fontSize: fontSizePt,
                color,
                margin: 0,
                fit: 'shrink',
                valign: 'middle',
                align: 'center'
              };
              if (el.rotate) options.rotate = el.rotate;
              if (fallbackImage) options.fallbackImage = fallbackImage;
              if (el.link) {
                const linkOption = getLinkOption(el.link);
                if (linkOption) options.hyperlink = linkOption;
              }
              applyObjectMeta(options as Record<string, unknown>, el, hiddenIds, true);
              const animation = animationForElement(el.id, slide.animations);
              if (animation) options.animation = animation;
              if (omml) {
                pptxSlide.addText([{
                  text: '',
                  options: {
                    omml,
                    ommlFallback: buildOmmlFallbackRuns(el.latex, {
                      color,
                      fontSize: fontSizePt,
                      lang: language || undefined,
                    }) as pptxgen.TextProps[],
                  }
                }], options);
              } else {
                pptxSlide.addText(stripXmlIllegalChars(el.latex), options);
              }
            } else if (el.type === 'mermaid') {
              let imageData = '';
              try {
                const svg = await renderMermaidForImage(el.code, el.id);
                imageData = await svgToPngDataURL(svg, el.width, el.height);
              } catch (error) {
                console.error('Mermaid export failed:', error);
                imageData = '';
              }
              if (imageData) {
                const options: pptxgen.ImageProps = {
                  data: imageData,
                  x: el.left / ratioPx2Inch,
                  y: el.top / ratioPx2Inch,
                  w: el.width / ratioPx2Inch,
                  h: el.height / ratioPx2Inch
                };
                if (el.rotate) options.rotate = el.rotate;
                if (el.link) {
                  const linkOption = getLinkOption(el.link);
                  if (linkOption) options.hyperlink = linkOption;
                }
                applyObjectMeta(options as Record<string, unknown>, el, hiddenIds);
                const animation = animationForElement(el.id, slide.animations);
                if (animation) options.animation = animation;
                pptxSlide.addImage(options);
              }
            } else if (el.type === 'code') {
              const painted = await codeElementToPptxText(el);
              const options: pptxgen.TextPropsOptions = codeElementPptxBox(el, painted, ratioPx2Inch, ratioPx2Pt);
              if (el.link) {
                const linkOption = getLinkOption(el.link);
                if (linkOption) options.hyperlink = linkOption;
              }
              applyObjectMeta(options as Record<string, unknown>, el, hiddenIds, true);
              // The shape name is the round-trip contract: re-importing this
              // deck (or one authored by python-pptx2's add_code) restores a
              // native code element instead of a plain text box.
              options.objectName = formatCodeShapeName(el);
              const animation = animationForElement(el.id, slide.animations);
              if (animation) options.animation = animation;
              pptxSlide.addText(painted.runs, options);
            } else if (!ignoreMedia && (el.type === 'video' || el.type === 'audio')) {
              const mediaSrc = sources.get(el.src) ?? el.src;
              const isInline = isInlineDataUrl(mediaSrc);
              const options: pptxgen.MediaProps = {
                x: el.left / ratioPx2Inch,
                y: el.top / ratioPx2Inch,
                w: el.width / ratioPx2Inch,
                h: el.height / ratioPx2Inch,
                type: el.type
              };
              if (isInline) options.data = mediaSrc;else options.path = mediaSrc;
              if (el.type === 'video' && el.poster) {
                const posterSrc = sources.get(el.poster) ?? el.poster;
                options.cover = posterSrc;
              }
              if (el.autoplay) options.autoplay = true;
              if (el.type === 'audio' && el.loop) options.loop = true;
              const extMatch = el.src.match(/\.([a-zA-Z0-9]+)(?:[\?#]|$)/);
              if (extMatch && extMatch[1]) options.extn = extMatch[1];else if (el.ext) options.extn = el.ext;
              if (el.type === 'audio' && options.extn === 'wav') options.type = 'wav';
              const contentType = mediaContentType(mediaSrc, options.extn);
              if (contentType) options.contentType = contentType;
              options.userDrawn = true;
              applyObjectMeta(options as unknown as Record<string, unknown>, el, hiddenIds);
              const videoExts = ['avi', 'mp4', 'm4v', 'mov', 'wmv'];
              const audioExts = ['mp3', 'm4a', 'mp4', 'wav', 'wma'];
              if (options.extn && [...videoExts, ...audioExts].includes(options.extn)) {
                const animation = animationForElement(el.id, slide.animations);
                if (animation) options.animation = animation;
                pptxSlide.addMedia(options);
              }
            }
          }
        }
        await tickExportProgress(0.96, slideCount + 1, gen);
        try {
          // Collect after recording so inline runs and all element types are covered.
          applyPptxLanguage(commands, language);
          for (const font of await collectEmbeddedFonts(preparePptxFontFamilies(commands))) {
            await pptx.addFont(font);
          }
          if (typeof Image !== 'undefined') {
            await preparePptxSvgPreviews(commands);
          }
          const bytes = await worker.request<ArrayBuffer>('pptx', { commands, stamp: stamp ? { watermark: stamp.watermark, images: {
            onLight: stamp.onLight,
            onDark: stamp.onDark,
            slideSurfaces: _slides.map((slide) => slideWatermarkSurface(slide.background, theme.backgroundColor)),
            masterSurface: slideWatermarkSurface(undefined, theme.backgroundColor),
          } } : null, metadata });
          await tickExportProgress(1, slideCount + 1, gen);
          if (failedSources.size) {
            message.warning(`${getLL().export.exportPartial()} (${failedSources.size})`);
          }
          return new Blob([new Uint8Array(bytes)], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
        } catch (error) {
          console.error('PPTX export failed while writing the package:', error);
          throw error;
        }
      } catch (error) {
        console.error('PPTX export failed:', error);
        throw error;
      }
    } finally {
      worker.close();
      exportJob.finish(gen);
    }
  };
  return {
    exporting: exportJob.running.value,
    exportProgress: exportJob.progress.value,
    exportSlide: exportJob.current.value,
    exportSlideTotal: exportJob.total.value,
    exportImage,
    exportImagePPTX,
    exportJSON,
    exportSpecificFile,
    exportPPTX
  };
};

function readLiveExportState(): PresentationExportState {
  const { slides, theme, viewportRatio, title, viewportSize, viewportWidthInches } = useSlidesStore.getState();
  return { slides, theme, viewportRatio, title, viewportSize, viewportWidthInches };
}

function createLiveExporter() {
  return createPresentationExporter(
    readLiveExportState(),
    { preserveSourcePackage: true, hiddenElementIds: useMainStore.getState().hiddenElementIdList },
    exportJob,
  );
}

export default function useExport() {
  const [, setTick] = useState(0);
  useEffect(() => exportJob.subscribe(() => setTick(n => n + 1)), []);

  const actions = useMemo(() => ({
    exportImage: (domRef: HTMLElement, format: string, quality: number, ignoreWebfont = true) => (
      createLiveExporter().exportImage(domRef, format, quality, ignoreWebfont)
    ),
    exportImagePPTX: (domRefs: NodeListOf<Element>) => (
      createLiveExporter().exportImagePPTX(domRefs)
    ),
    exportJSON: () => createLiveExporter().exportJSON(),
    exportSpecificFile: (_slides: Slide[]) => createLiveExporter().exportSpecificFile(_slides),
    exportPDF: async () => {
      if (exportJob.running.value) return;
      const state = readLiveExportState();
      const deck = structuredClone({ title: state.title, slides: state.slides, theme: state.theme, viewport: { size: state.viewportSize, ratio: state.viewportRatio, widthInches: state.viewportWidthInches } });
      const gen = exportJob.start(deck.slides.length);
      try {
        const { exportPresentationPdf } = await import('@/embed/export');
        const blob = await exportPresentationPdf(deck, {
          onProgress: (done, total, detail) => { void exportJob.tick(detail?.progress ?? done / Math.max(1, total), detail?.phase === 'packaging' ? total + 1 : done, gen); },
        });
        saveAs(blob, `${deck.title}.pdf`);
      } catch (error) {
        console.error('PDF export failed:', error);
        message.error(getLL().export.exportFailed());
      } finally { exportJob.finish(gen); }
    },
    exportPPTX: async (slides: Slide[], masterOverwrite = true, ignoreMedia = true) => {
      try {
        const state = readLiveExportState();
        const exporter = createPresentationExporter(state, { preserveSourcePackage: true, hiddenElementIds: useMainStore.getState().hiddenElementIdList }, exportJob);
        const blob = await exporter.exportPPTX(structuredClone(slides), masterOverwrite, ignoreMedia);
        saveAs(blob, `${state.title}.pptx`);
      } catch (error) {
        console.error('PPTX export failed:', error);
        message.error(getLL().export.exportFailed());
      }
    },
  }), []);

  return {
    exporting: exportJob.running.value,
    exportProgress: exportJob.progress.value,
    exportSlide: exportJob.current.value,
    exportSlideTotal: exportJob.total.value,
    ...actions,
  };
}

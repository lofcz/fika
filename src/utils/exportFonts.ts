/**
 * Font embedding for PPTX export.
 *
 * Collects the non-system font families actually used in the deck, fetches their
 * woff2 bytes (bundled via `new URL(...)` so Vite emits them), decompresses
 * woff2 → TTF (via woff-lib, pure TS), and returns `AddFontOptions[]` for
 * `pptx.addFont()`. PPTX embeds fonts as EOT-wrapped data and pptxgenjs handles
 * TTF/OTF directly, so the only required step is woff2 → TTF decompression.
 *
 * woff-lib replaced wawoff2 here: wawoff2 is a Node-targeted Emscripten binary
 * whose `onRuntimeInitialized` promise never resolves when the runtime fails to
 * boot inside a bundled web build, hanging exports forever with no error.
 */
import type pptxgen from 'pptxgenjs-plus';
import { getFikaAssetBase, resolveFikaAsset } from './assetBase';
import { createExportWorker } from './exportWorker';
import type { PptxExportCommand } from './pptxExportCommands';
type AddFontOptions = Parameters<pptxgen['addFont']>[0];

const FONT_FILES: Record<string, () => string> = {
  baloo2: () => new URL('../assets/fonts/Baloo2.woff2', import.meta.url).href,
  comfortaa: () => new URL('../assets/fonts/Comfortaa.woff2', import.meta.url).href,
  inter: () => new URL('../assets/fonts/Inter.woff2', import.meta.url).href,
  jetbrainsmono: () => new URL('../assets/fonts/JetBrainsMono.woff2', import.meta.url).href,
  lato: () => new URL('../assets/fonts/Lato.woff2', import.meta.url).href,
  lexend: () => new URL('../assets/fonts/Lexend.woff2', import.meta.url).href,
  literata: () => new URL('../assets/fonts/Literata.woff2', import.meta.url).href,
  merriweather: () => new URL('../assets/fonts/Merriweather.woff2', import.meta.url).href,
  montserrat: () => new URL('../assets/fonts/Montserrat.woff2', import.meta.url).href,
  nunito: () => new URL('../assets/fonts/Nunito.woff2', import.meta.url).href,
  opensans: () => new URL('../assets/fonts/OpenSans.woff2', import.meta.url).href,
  quicksand: () => new URL('../assets/fonts/Quicksand.woff2', import.meta.url).href,
  roboto: () => new URL('../assets/fonts/Roboto.woff2', import.meta.url).href,
  rubik: () => new URL('../assets/fonts/Rubik.woff2', import.meta.url).href,
  sourcesanspro: () => new URL('../assets/fonts/SourceSansPro.woff2', import.meta.url).href,
  sourceserif4: () => new URL('../assets/fonts/SourceSerif4.woff2', import.meta.url).href
};

/** Bundled woff2 asset file stems (no spaces). */
const FONT_FILE_NAMES: Record<string, string> = {
  baloo2: 'Baloo2',
  comfortaa: 'Comfortaa',
  inter: 'Inter',
  jetbrainsmono: 'JetBrainsMono',
  lato: 'Lato',
  lexend: 'Lexend',
  literata: 'Literata',
  merriweather: 'Merriweather',
  montserrat: 'Montserrat',
  nunito: 'Nunito',
  opensans: 'OpenSans',
  quicksand: 'Quicksand',
  roboto: 'Roboto',
  rubik: 'Rubik',
  sourcesanspro: 'SourceSansPro',
  sourceserif4: 'SourceSerif4'
};

/**
 * Canonical typeface names written into OOXML `<a:latin typeface="..."/>` and
 * matched against `pptx.addFont({ fontFace })` and each TTF's internal `name`
 * table (`nameID 1`), so both embedded fonts and locally installed Office fonts
 * resolve cleanly without PowerPoint falling back to Arial.
 */
const FONT_FACE_NAMES: Record<string, string> = {
  baloo2: 'Baloo 2',
  comfortaa: 'Comfortaa',
  inter: 'Inter',
  jetbrainsmono: 'JetBrains Mono',
  lato: 'Lato',
  lexend: 'Lexend',
  literata: 'Literata',
  merriweather: 'Merriweather',
  montserrat: 'Montserrat',
  nunito: 'Nunito',
  opensans: 'Open Sans',
  quicksand: 'Quicksand Medium',
  roboto: 'Roboto',
  rubik: 'Rubik',
  sourcesanspro: 'Source Sans Pro',
  sourceserif4: 'Source Serif 4'
};

/** Native Microsoft Office fonts that PowerPoint provides — never embed. */
const NATIVE_OFFICE_FONTS = new Set([
  'aptos',
  'aptosdisplay',
  'aptosnarrow',
  'aptosserif',
  'aptosmono',
  'calibri',
  'calibrilight',
  'cambria',
  'cambriamath',
  'arial',
  'georgia',
  'timesnewroman',
  'consolas',
]);
/** A single font decompression must never block the export pipeline. */
const FONT_DECODE_TIMEOUT_MS = 15000;

const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); }
    );
  });
};

/** Normalize a CSS font-family token to a comparable lowercase key. */
const normalizeFamily = (family: string) => family.trim().replace(/^['"]+|['"]+$/g, '').trim().toLowerCase();

/** Normalize a CSS font-family string to its canonical Office typeface name. */
export const canonicalPptxFontFace = (value: string): string => {
  const first = value.split(',')[0].trim().replace(/^['"]+|['"]+$/g, '').trim();
  if (!first) return '';
  return FONT_FACE_NAMES[normalizeFamily(first).replace(/\s+/g, '')] ?? first;
};

/** Collect candidate font families from a CSS font-family string. */
export const parseFontFamilyList = (value?: string): string[] => {
  if (!value) return [];
  return value.split(',').map(normalizeFamily).filter(Boolean);
};

/** Bundled fonts travel with the deck, even when installed on this computer. */
export const isEmbeddableFont = (family: string): boolean => {
  const key = normalizeFamily(family).replace(/\s+/g, '');
  if (!key || NATIVE_OFFICE_FONTS.has(key)) return false;
  return !!FONT_FILES[key];
};

/**
 * Embed fonts used in the deck into the PPTX.
 * `usedFamilies` should be the raw font-family strings gathered from elements/theme.
 * Unbundled families remain available for the viewer to resolve. A bundled font
 * failing to load rejects export instead of silently losing portability.
 */
export const collectEmbeddedFonts = async (usedFamilies: string[]): Promise<AddFontOptions[]> => {
  const out: AddFontOptions[] = [];
  const seen = new Set<string>();
  for (const raw of usedFamilies) {
    for (const family of parseFontFamilyList(raw)) {
      const key = family.replace(/\s+/g, '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (!isEmbeddableFont(family)) continue;

      const bundledUrl = FONT_FILES[key];
      if (!bundledUrl) continue;
      // The host configures its asset base after importing the embed bundle.
      // Eager URL constants otherwise capture the host page's /create/ path.
      const fileUrl = getFikaAssetBase()
        ? resolveFikaAsset(`fonts/${FONT_FILE_NAMES[key]}.woff2`)
        : bundledUrl();
      try {
        const res = await fetch(fileUrl);
        if (!res.ok) throw new Error(`Font fetch failed: ${res.status}`);
        const woff2 = new Uint8Array(await res.arrayBuffer());
        const worker = createExportWorker();
        let fontFile: ArrayBuffer;
        try { fontFile = await withTimeout(worker.request<ArrayBuffer>('font', woff2.buffer, [woff2.buffer]), FONT_DECODE_TIMEOUT_MS, `woff2 decode ${family}`); }
        finally { worker.close(); }
        out.push({
          fontFace: FONT_FACE_NAMES[key] ?? family,
          fontFile,
          fontType: 'ttf'
        });
      } catch (error) {
        throw new Error(`Could not embed presentation font ${family}`, { cause: error });
      }
    }
  }
  return out;
};

/**
 * Inspect the final generator commands, including rich text runs, shape text,
 * tables, charts and theme defaults. CSS fallback lists are not OOXML typefaces;
 * use their first family and the same canonical name as our embedded font.
 */
export const preparePptxFontFamilies = (commands: PptxExportCommand[]): string[] => {
  const families = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (['fontFace', 'headFontFace', 'bodyFontFace'].includes(key) && typeof child === 'string') {
        const family = canonicalPptxFontFace(child);
        (value as Record<string, unknown>)[key] = family;
        if (family) families.add(family);
      } else visit(child);
    }
  };
  visit(commands);
  return [...families];
};

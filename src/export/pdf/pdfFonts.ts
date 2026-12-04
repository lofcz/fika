import type { PDFDocument, PDFFont } from '@cantoo/pdf-lib'
import rawFontkit from '@pdf-lib/fontkit'
import { woff2Decode } from 'woff-lib/woff2/decode'
import { getFikaAssetBase, resolveFikaAsset } from '@/utils/assetBase'

export type BundledFontKey =
  | 'carlito-regular'
  | 'carlito-bold'
  | 'carlito-italic'
  | 'carlito-bolditalic'
  | 'caladea-regular'
  | 'caladea-bold'
  | 'caladea-italic'
  | 'caladea-bolditalic'
  | 'inter'
  | 'jetbrainsmono'
  | 'lato'
  | 'literata'
  | 'merriweather'
  | 'montserrat'
  | 'opensans'
  | 'roboto'
  | 'sourcesanspro'
  | 'sourceserif4'

export const BUNDLED_FONT_FILES: Record<BundledFontKey, string> = {
  'carlito-regular': 'Carlito-Regular.woff2',
  'carlito-bold': 'Carlito-Bold.woff2',
  'carlito-italic': 'Carlito-Italic.woff2',
  'carlito-bolditalic': 'Carlito-BoldItalic.woff2',
  'caladea-regular': 'Caladea-Regular.woff2',
  'caladea-bold': 'Caladea-Bold.woff2',
  'caladea-italic': 'Caladea-Italic.woff2',
  'caladea-bolditalic': 'Caladea-BoldItalic.woff2',
  inter: 'Inter.woff2',
  jetbrainsmono: 'JetBrainsMono.woff2',
  lato: 'Lato.woff2',
  literata: 'Literata.woff2',
  merriweather: 'Merriweather.woff2',
  montserrat: 'Montserrat.woff2',
  opensans: 'OpenSans.woff2',
  roboto: 'Roboto.woff2',
  sourcesanspro: 'SourceSansPro.woff2',
  sourceserif4: 'SourceSerif4.woff2',
}

const BUNDLED_FONT_URLS: Record<BundledFontKey, () => string> = {
  'carlito-regular': () => new URL('../../assets/fonts/Carlito-Regular.woff2', import.meta.url).href,
  'carlito-bold': () => new URL('../../assets/fonts/Carlito-Bold.woff2', import.meta.url).href,
  'carlito-italic': () => new URL('../../assets/fonts/Carlito-Italic.woff2', import.meta.url).href,
  'carlito-bolditalic': () => new URL('../../assets/fonts/Carlito-BoldItalic.woff2', import.meta.url).href,
  'caladea-regular': () => new URL('../../assets/fonts/Caladea-Regular.woff2', import.meta.url).href,
  'caladea-bold': () => new URL('../../assets/fonts/Caladea-Bold.woff2', import.meta.url).href,
  'caladea-italic': () => new URL('../../assets/fonts/Caladea-Italic.woff2', import.meta.url).href,
  'caladea-bolditalic': () => new URL('../../assets/fonts/Caladea-BoldItalic.woff2', import.meta.url).href,
  inter: () => new URL('../../assets/fonts/Inter.woff2', import.meta.url).href,
  jetbrainsmono: () => new URL('../../assets/fonts/JetBrainsMono.woff2', import.meta.url).href,
  lato: () => new URL('../../assets/fonts/Lato.woff2', import.meta.url).href,
  literata: () => new URL('../../assets/fonts/Literata.woff2', import.meta.url).href,
  merriweather: () => new URL('../../assets/fonts/Merriweather.woff2', import.meta.url).href,
  montserrat: () => new URL('../../assets/fonts/Montserrat.woff2', import.meta.url).href,
  opensans: () => new URL('../../assets/fonts/OpenSans.woff2', import.meta.url).href,
  roboto: () => new URL('../../assets/fonts/Roboto.woff2', import.meta.url).href,
  sourcesanspro: () => new URL('../../assets/fonts/SourceSansPro.woff2', import.meta.url).href,
  sourceserif4: () => new URL('../../assets/fonts/SourceSerif4.woff2', import.meta.url).href,
}

export interface ResolvedPdfFontSpec {
  key: BundledFontKey
  syntheticBold: boolean
  syntheticItalic: boolean
}

const normalizeFontToken = (raw: string): string => (
  raw.trim().replace(/^['"]+|['"]+$/g, '').trim().toLowerCase().replace(/\s+/g, '')
)

const FAMILY_TO_SINGLE_WEIGHT: Record<string, BundledFontKey> = {
  inter: 'inter',
  jetbrainsmono: 'jetbrainsmono',
  consolas: 'jetbrainsmono',
  couriernew: 'jetbrainsmono',
  courier: 'jetbrainsmono',
  firacode: 'jetbrainsmono',
  monaco: 'jetbrainsmono',
  menlo: 'jetbrainsmono',
  'ui-monospace': 'jetbrainsmono',
  monospace: 'jetbrainsmono',
  lato: 'lato',
  literata: 'literata',
  georgia: 'literata',
  palatino: 'literata',
  palatinolinotype: 'literata',
  garamond: 'literata',
  bookantiqua: 'literata',
  merriweather: 'merriweather',
  montserrat: 'montserrat',
  opensans: 'opensans',
  roboto: 'roboto',
  sourcesanspro: 'sourcesanspro',
  sourcesans3: 'sourcesanspro',
  sourceserif4: 'sourceserif4',
  sourceserifpro: 'sourceserif4',
  timesnewroman: 'sourceserif4',
  times: 'sourceserif4',
  'ui-serif': 'sourceserif4',
  serif: 'sourceserif4',
}

const CARLITO_FAMILIES = new Set([
  'carlito',
  'calibri',
  'aptos',
  'aptosdisplay',
  'aptosbody',
  'arial',
  'helvetica',
  'helveticaneue',
  'segoeui',
  'tahoma',
  'verdana',
  'trebuchetms',
  'sans-serif',
  'system-ui',
  'ui-sans-serif',
  '-apple-system',
  'blinkmacsystemfont',
])

const CALADEA_FAMILIES = new Set([
  'caladea',
  'cambria',
  'cambriamath',
])

const pickCarlitoWeight = (bold: boolean, italic: boolean): BundledFontKey => {
  if (bold && italic) return 'carlito-bolditalic'
  if (bold) return 'carlito-bold'
  if (italic) return 'carlito-italic'
  return 'carlito-regular'
}

const pickCaladeaWeight = (bold: boolean, italic: boolean): BundledFontKey => {
  if (bold && italic) return 'caladea-bolditalic'
  if (bold) return 'caladea-bold'
  if (italic) return 'caladea-italic'
  return 'caladea-regular'
}

/**
 * Resolve any CSS font-family stack + bold/italic request to one of the 18
 * bundled TrueType fonts (never falling back to WinAnsi Helvetica!).
 */
export function resolvePdfFontSpec(
  fontFamily: string | undefined,
  bold = false,
  italic = false,
): ResolvedPdfFontSpec {
  const tokens = (fontFamily || '').split(',').map(normalizeFontToken).filter(Boolean)
  for (const token of tokens) {
    if (CARLITO_FAMILIES.has(token)) {
      return { key: pickCarlitoWeight(bold, italic), syntheticBold: false, syntheticItalic: false }
    }
    if (CALADEA_FAMILIES.has(token)) {
      return { key: pickCaladeaWeight(bold, italic), syntheticBold: false, syntheticItalic: false }
    }
    const single = FAMILY_TO_SINGLE_WEIGHT[token]
    if (single) {
      return { key: single, syntheticBold: bold, syntheticItalic: italic }
    }
  }
  // Fallback for unknown system/custom fonts -> Carlito (full Czech/Slovak/Polish + math glyph coverage).
  return { key: pickCarlitoWeight(bold, italic), syntheticBold: false, syntheticItalic: false }
}

/**
 * Adapter bridging `@pdf-lib/fontkit` with `@cantoo/pdf-lib` subsetting:
 * `@cantoo/pdf-lib` calls `subset.encode()` with 0 args whenever `encode` is a function,
 * whereas `@pdf-lib/fontkit`'s `subset.encode(stream)` expects a restructure EncodeStream
 * and exposes `encodeStream()` for streaming output.
 */
export function createCompatibleFontkit() {
  const fk = rawFontkit as unknown as {
    create: (buffer: Uint8Array, postscriptName?: string) => any
    [key: string]: unknown
  }
  return {
    ...fk,
    create(buffer: Uint8Array, postscriptName?: string) {
      const font = fk.create(buffer, postscriptName)
      const origCreateSubset = font.createSubset.bind(font)
      font.createSubset = () => {
        const subset = origCreateSubset()
        if (typeof subset.encodeStream === 'function' && typeof subset.encode === 'function') {
          const origEncode = subset.encode.bind(subset)
          subset.encode = (stream?: unknown) => {
            if (stream !== undefined) return origEncode(stream)
            return new Promise<Uint8Array>((resolve, reject) => {
              const parts: Uint8Array[] = []
              subset.encodeStream()
                .on('data', (chunk: Uint8Array) => parts.push(chunk))
                .on('end', () => {
                  const total = parts.reduce((sum, p) => sum + p.length, 0)
                  const merged = new Uint8Array(total)
                  let offset = 0
                  for (const p of parts) {
                    merged.set(p, offset)
                    offset += p.length
                  }
                  resolve(merged)
                })
                .on('error', reject)
            })
          }
        }
        return subset
      }
      return font
    },
  }
}

export interface PdfFontManagerOptions {
  /** Base URL for runtime font assets (forwarded from main thread into worker). */
  assetBaseUrl?: string
  /** Pre-loaded `.woff2` (or decoded `.ttf`) font bytes keyed by `BundledFontKey`. */
  preloadedFonts?: Partial<Record<BundledFontKey, Uint8Array>>
  /** Optional custom byte loader (e.g. filesystem reader in Node unit tests). */
  loadFontBytes?: (key: BundledFontKey, fileName: string) => Promise<Uint8Array>
}

export interface EmbeddedFontEntry {
  key: BundledFontKey
  font: PDFFont
  /** Check if the underlying fontkit font has a real glyph (not .notdef) for `codePoint`. */
  hasGlyph: (codePoint: number) => boolean
}

export interface ShapedGlyphSegment {
  text: string
  entry: EmbeddedFontEntry
  syntheticBold: boolean
  syntheticItalic: boolean
}

/** Shared decoded-TTF cache across PDF export sessions in the same runtime/worker. */
const decodedTtfCache = new Map<BundledFontKey, Uint8Array>()

function isWoff2(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32
}

export function resolveBundledFontUrl(key: BundledFontKey, assetBaseUrl?: string): string {
  const fileName = BUNDLED_FONT_FILES[key]
  const base = assetBaseUrl || getFikaAssetBase()
  if (base) {
    return `${base.replace(/\/+$/, '')}/fonts/${fileName}`
  }
  const resolved = resolveFikaAsset(`fonts/${fileName}`)
  if (resolved && resolved !== `fonts/${fileName}`) return resolved
  return BUNDLED_FONT_URLS[key]()
}

/** Pre-fetch `.woff2` bytes on the main thread for a list of font family names. */
export async function prefetchBundledWoff2(
  usedFamilies: readonly string[],
  assetBaseUrl?: string,
): Promise<Partial<Record<BundledFontKey, Uint8Array>>> {
  const needed = new Set<BundledFontKey>(['carlito-regular', 'carlito-bold', 'carlito-italic', 'carlito-bolditalic'])
  for (const raw of usedFamilies) {
    for (const bold of [false, true]) {
      for (const italic of [false, true]) {
        const spec = resolvePdfFontSpec(raw, bold, italic)
        needed.add(spec.key)
      }
    }
  }
  const out: Partial<Record<BundledFontKey, Uint8Array>> = {}
  await Promise.all([...needed].map(async key => {
    const url = resolveBundledFontUrl(key, assetBaseUrl)
    try {
      const res = await fetch(url)
      if (!res.ok) return
      out[key] = new Uint8Array(await res.arrayBuffer())
    }
    catch {
      // Worker will retry via its own fetch if needed.
    }
  }))
  return out
}

/** Common Unicode character substitutions if even Carlito lacks a rare glyph (e.g. exotic emoji/arrows). */
const SAFE_CHAR_FALLBACKS: Record<string, string> = {
  '\u00A0': ' ', // NBSP
  '\u200B': '', // ZWSP
  '\u200C': '',
  '\u200D': '',
  '\uFEFF': '',
  '\u202F': ' ', // narrow NBSP
  '\u2009': ' ', // thin space
  '\u2002': ' ', // en space
  '\u2003': ' ', // em space
}

export class PdfFontManager {
  private readonly doc: PDFDocument
  private readonly options: PdfFontManagerOptions
  private readonly embedded = new Map<BundledFontKey, Promise<EmbeddedFontEntry>>()

  constructor(doc: PDFDocument, options: PdfFontManagerOptions = {}) {
    this.doc = doc
    this.options = options
    doc.registerFontkit(createCompatibleFontkit() as unknown as Parameters<PDFDocument['registerFontkit']>[0])
  }

  private async loadTtfBytes(key: BundledFontKey): Promise<Uint8Array> {
    const cached = decodedTtfCache.get(key)
    if (cached) return cached

    let raw = this.options.preloadedFonts?.[key]
    if (!raw) {
      const fileName = BUNDLED_FONT_FILES[key]
      if (this.options.loadFontBytes) {
        raw = await this.options.loadFontBytes(key, fileName)
      }
      else {
        const url = resolveBundledFontUrl(key, this.options.assetBaseUrl)
        const res = await fetch(url)
        if (!res.ok) throw new Error(`Failed to fetch PDF font ${fileName} (${res.status})`)
        raw = new Uint8Array(await res.arrayBuffer())
      }
    }

    const ttf = isWoff2(raw) ? new Uint8Array(await woff2Decode(raw)) : raw
    decodedTtfCache.set(key, ttf)
    return ttf
  }

  async getFont(key: BundledFontKey): Promise<EmbeddedFontEntry> {
    let pending = this.embedded.get(key)
    if (!pending) {
      pending = (async () => {
        const ttf = await this.loadTtfBytes(key)
        const font = await this.doc.embedFont(ttf, { subset: true })
        const rawFkFont = (font as unknown as { embedder?: { font?: { hasGlyphForCodePoint?: (cp: number) => boolean } } }).embedder?.font
        const hasGlyph = (cp: number): boolean => {
          if (cp === 0x20 || cp === 0x09) return true
          if (rawFkFont?.hasGlyphForCodePoint) {
            try {
              return !!rawFkFont.hasGlyphForCodePoint(cp)
            }
            catch {
              return false
            }
          }
          return true
        }
        return { key, font, hasGlyph }
      })()
      this.embedded.set(key, pending)
    }
    return pending
  }

  /**
   * Split `text` into contiguous runs whose glyphs are guaranteed to exist in
   * the assigned TrueType font. Any glyph missing from a Google font (e.g. `≠`,
   * `≤`, `≥`, `√`, `◦`, `▪`) seamlessly falls back to the matching Carlito weight!
   */
  async resolveTextSegments(
    text: string,
    fontFamily: string | undefined,
    bold = false,
    italic = false,
  ): Promise<ShapedGlyphSegment[]> {
    const spec = resolvePdfFontSpec(fontFamily, bold, italic)
    const primary = await this.getFont(spec.key)
    const fallbackKey = pickCarlitoWeight(bold, italic)
    let fallback: EmbeddedFontEntry | null = spec.key === fallbackKey ? primary : null

    const segments: ShapedGlyphSegment[] = []
    let currentEntry: EmbeddedFontEntry | null = null
    let currentSynBold = false
    let currentSynItalic = false
    let currentText = ''

    const flush = () => {
      if (currentText && currentEntry) {
        segments.push({
          text: currentText,
          entry: currentEntry,
          syntheticBold: currentSynBold,
          syntheticItalic: currentSynItalic,
        })
      }
      currentText = ''
    }

    for (const rawChar of text) {
      const ch = SAFE_CHAR_FALLBACKS[rawChar] !== undefined ? SAFE_CHAR_FALLBACKS[rawChar] : rawChar
      if (!ch) continue
      const cp = ch.codePointAt(0)
      if (cp === undefined || cp < 0x20) continue

      let chosenEntry = primary
      let synBold = spec.syntheticBold
      let synItalic = spec.syntheticItalic

      if (!primary.hasGlyph(cp)) {
        if (!fallback) fallback = await this.getFont(fallbackKey)
        if (fallback.hasGlyph(cp)) {
          chosenEntry = fallback
          synBold = false
          synItalic = false
        }
        else {
          // Character missing from both primary and Carlito (e.g. color emoji): skip safely rather than crashing!
          continue
        }
      }

      if (chosenEntry !== currentEntry || synBold !== currentSynBold || synItalic !== currentSynItalic) {
        flush()
        currentEntry = chosenEntry
        currentSynBold = synBold
        currentSynItalic = synItalic
      }
      currentText += ch
    }
    flush()
    return segments
  }
}

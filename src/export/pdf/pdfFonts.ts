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
  | 'baloo2'
  | 'comfortaa'
  | 'inter'
  | 'jetbrainsmono'
  | 'lato'
  | 'lexend'
  | 'literata'
  | 'merriweather'
  | 'montserrat'
  | 'nunito'
  | 'opensans'
  | 'quicksand'
  | 'roboto'
  | 'rubik'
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
  baloo2: 'Baloo2.woff2',
  comfortaa: 'Comfortaa.woff2',
  inter: 'Inter.woff2',
  jetbrainsmono: 'JetBrainsMono.woff2',
  lato: 'Lato.woff2',
  lexend: 'Lexend.woff2',
  literata: 'Literata.woff2',
  merriweather: 'Merriweather.woff2',
  montserrat: 'Montserrat.woff2',
  nunito: 'Nunito.woff2',
  opensans: 'OpenSans.woff2',
  quicksand: 'Quicksand.woff2',
  roboto: 'Roboto.woff2',
  rubik: 'Rubik.woff2',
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
  baloo2: () => new URL('../../assets/fonts/Baloo2.woff2', import.meta.url).href,
  comfortaa: () => new URL('../../assets/fonts/Comfortaa.woff2', import.meta.url).href,
  inter: () => new URL('../../assets/fonts/Inter.woff2', import.meta.url).href,
  jetbrainsmono: () => new URL('../../assets/fonts/JetBrainsMono.woff2', import.meta.url).href,
  lato: () => new URL('../../assets/fonts/Lato.woff2', import.meta.url).href,
  lexend: () => new URL('../../assets/fonts/Lexend.woff2', import.meta.url).href,
  literata: () => new URL('../../assets/fonts/Literata.woff2', import.meta.url).href,
  merriweather: () => new URL('../../assets/fonts/Merriweather.woff2', import.meta.url).href,
  montserrat: () => new URL('../../assets/fonts/Montserrat.woff2', import.meta.url).href,
  nunito: () => new URL('../../assets/fonts/Nunito.woff2', import.meta.url).href,
  opensans: () => new URL('../../assets/fonts/OpenSans.woff2', import.meta.url).href,
  quicksand: () => new URL('../../assets/fonts/Quicksand.woff2', import.meta.url).href,
  roboto: () => new URL('../../assets/fonts/Roboto.woff2', import.meta.url).href,
  rubik: () => new URL('../../assets/fonts/Rubik.woff2', import.meta.url).href,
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
  baloo2: 'baloo2',
  comfortaa: 'comfortaa',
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
  lexend: 'lexend',
  literata: 'literata',
  georgia: 'literata',
  palatino: 'literata',
  palatinolinotype: 'literata',
  garamond: 'literata',
  bookantiqua: 'literata',
  merriweather: 'merriweather',
  montserrat: 'montserrat',
  nunito: 'nunito',
  opensans: 'opensans',
  quicksand: 'quicksand',
  quicksandmedium: 'quicksand',
  roboto: 'roboto',
  rubik: 'rubik',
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
  syntheticScript?: 'sub' | 'sup'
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

/**
 * Readable ASCII/Carlito substitutions used ONLY when neither the primary font
 * nor Carlito has a glyph for a Unicode math operator, so operators like `∥`,
 * `∖`, `⇄`, `⇒`, `∠` are never silently dropped in headless math fallback.
 */
const MISSING_GLYPH_SUBSTITUTIONS: Record<string, string> = {
  '\u21D2': '→', // ⇒
  '\u21D0': '←', // ⇐
  '\u21D4': '↔', // ⇔
  '\u21C4': '↔', // ⇄
  '\u21CC': '↔', // ⇌
  '\u2216': '\\', // ∖
  '\u2225': '||', // ∥
  '\u221B': '³√', // ∛
  '\u223C': '~', // ∼
}

/**
 * Typographic subscript/superscript fallback map used ONLY when neither the
 * primary font nor Carlito contains a native glyph for a Unicode sub/sup
 * character (e.g. Czech physics formulas `pₕ`, `pₛ`, `pₜ`, `Eₚ`, `Eₖ`, `Uₘ`, `Iₘ`).
 * The PDF writer renders these base characters scaled down and shifted below/above
 * the baseline so they look crisp AND extract cleanly in `pdfjs-dist`.
 */
const SYNTHETIC_SCRIPT_FALLBACKS: Record<string, { base: string; script: 'sub' | 'sup' }> = {
  // Unicode subscript Latin letters
  '\u2090': { base: 'a', script: 'sub' }, // ₐ
  '\u2091': { base: 'e', script: 'sub' }, // ₑ
  '\u2092': { base: 'o', script: 'sub' }, // ₒ
  '\u2093': { base: 'x', script: 'sub' }, // ₓ
  '\u2094': { base: 'e', script: 'sub' }, // ₔ
  '\u2095': { base: 'h', script: 'sub' }, // ₕ
  '\u2096': { base: 'k', script: 'sub' }, // ₖ
  '\u2097': { base: 'l', script: 'sub' }, // ₗ
  '\u2098': { base: 'm', script: 'sub' }, // ₘ
  '\u2099': { base: 'n', script: 'sub' }, // ₙ
  '\u209A': { base: 'p', script: 'sub' }, // ₚ
  '\u209B': { base: 's', script: 'sub' }, // ₛ
  '\u209C': { base: 't', script: 'sub' }, // ₜ
  '\u1D62': { base: 'i', script: 'sub' }, // ᵢ
  '\u1D63': { base: 'r', script: 'sub' }, // ᵣ
  '\u1D64': { base: 'u', script: 'sub' }, // ᵤ
  '\u1D65': { base: 'v', script: 'sub' }, // ᵥ
  '\u2C7C': { base: 'j', script: 'sub' }, // ⱼ
  // Unicode subscript Greek letters
  '\u1D66': { base: 'β', script: 'sub' }, // ᵦ
  '\u1D67': { base: 'γ', script: 'sub' }, // ᵧ
  '\u1D68': { base: 'ρ', script: 'sub' }, // ᵨ
  '\u1D69': { base: 'φ', script: 'sub' }, // ᵩ
  '\u1D6A': { base: 'χ', script: 'sub' }, // ᵪ
  // Unicode subscript digits & operators
  '\u2080': { base: '0', script: 'sub' }, // ₀
  '\u2081': { base: '1', script: 'sub' }, // ₁
  '\u2082': { base: '2', script: 'sub' }, // ₂
  '\u2083': { base: '3', script: 'sub' }, // ₃
  '\u2084': { base: '4', script: 'sub' }, // ₄
  '\u2085': { base: '5', script: 'sub' }, // ₅
  '\u2086': { base: '6', script: 'sub' }, // ₆
  '\u2087': { base: '7', script: 'sub' }, // ₇
  '\u2088': { base: '8', script: 'sub' }, // ₈
  '\u2089': { base: '9', script: 'sub' }, // ₉
  '\u208A': { base: '+', script: 'sub' }, // ₊
  '\u208B': { base: '-', script: 'sub' }, // ₋
  '\u208C': { base: '=', script: 'sub' }, // ₌
  '\u208D': { base: '(', script: 'sub' }, // ₍
  '\u208E': { base: ')', script: 'sub' }, // ₎
  // Unicode superscript digits & operators
  '\u2070': { base: '0', script: 'sup' }, // ⁰
  '\u00B9': { base: '1', script: 'sup' }, // ¹
  '\u00B2': { base: '2', script: 'sup' }, // ²
  '\u00B3': { base: '3', script: 'sup' }, // ³
  '\u2074': { base: '4', script: 'sup' }, // ⁴
  '\u2075': { base: '5', script: 'sup' }, // ⁵
  '\u2076': { base: '6', script: 'sup' }, // ⁶
  '\u2077': { base: '7', script: 'sup' }, // ⁷
  '\u2078': { base: '8', script: 'sup' }, // ⁸
  '\u2079': { base: '9', script: 'sup' }, // ⁹
  '\u207A': { base: '+', script: 'sup' }, // ⁺
  '\u207B': { base: '-', script: 'sup' }, // ⁻
  '\u207C': { base: '=', script: 'sup' }, // ⁼
  '\u207D': { base: '(', script: 'sup' }, // ⁽
  '\u207E': { base: ')', script: 'sup' }, // ⁾
  // Unicode superscript Latin letters
  '\u2071': { base: 'i', script: 'sup' }, // ⁱ
  '\u207F': { base: 'n', script: 'sup' }, // ⁿ
  '\u1D43': { base: 'a', script: 'sup' }, // ᵃ
  '\u1D47': { base: 'b', script: 'sup' }, // ᵇ
  '\u1D9C': { base: 'c', script: 'sup' }, // ᶜ
  '\u1D48': { base: 'd', script: 'sup' }, // ᵈ
  '\u1D49': { base: 'e', script: 'sup' }, // ᵉ
  '\u1DA0': { base: 'f', script: 'sup' }, // ᶠ
  '\u1D4D': { base: 'g', script: 'sup' }, // ᵍ
  '\u02B0': { base: 'h', script: 'sup' }, // ʰ
  '\u02B2': { base: 'j', script: 'sup' }, // ʲ
  '\u1D4F': { base: 'k', script: 'sup' }, // ᵏ
  '\u02E1': { base: 'l', script: 'sup' }, // ˡ
  '\u1D50': { base: 'm', script: 'sup' }, // ᵐ
  '\u1D52': { base: 'o', script: 'sup' }, // ᵒ
  '\u1D56': { base: 'p', script: 'sup' }, // ᵖ
  '\u02B3': { base: 'r', script: 'sup' }, // ʳ
  '\u02E2': { base: 's', script: 'sup' }, // ˢ
  '\u1D57': { base: 't', script: 'sup' }, // ᵗ
  '\u1D58': { base: 'u', script: 'sup' }, // ᵘ
  '\u1D5B': { base: 'v', script: 'sup' }, // ᵛ
  '\u02B7': { base: 'w', script: 'sup' }, // ʷ
  '\u02E3': { base: 'x', script: 'sup' }, // ˣ
  '\u02B8': { base: 'y', script: 'sup' }, // ʸ
  '\u1DBB': { base: 'z', script: 'sup' }, // ᶻ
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
    // Normalize NFD/decomposed combining diacritics (e.g. `e\u0301`, `S\u030c`) into
    // precomposed NFC codepoints so bundled TrueType fonts match every Latin glyph cleanly.
    const normalized = text.normalize('NFC')
    const spec = resolvePdfFontSpec(fontFamily, bold, italic)
    const primary = await this.getFont(spec.key)
    const fallbackKey = pickCarlitoWeight(bold, italic)
    let fallback: EmbeddedFontEntry | null = spec.key === fallbackKey ? primary : null

    const segments: ShapedGlyphSegment[] = []
    let currentEntry: EmbeddedFontEntry | null = null
    let currentSynBold = false
    let currentSynItalic = false
    let currentSynScript: 'sub' | 'sup' | undefined
    let currentText = ''

    const flush = () => {
      if (currentText && currentEntry) {
        segments.push({
          text: currentText,
          entry: currentEntry,
          syntheticBold: currentSynBold,
          syntheticItalic: currentSynItalic,
          ...(currentSynScript ? { syntheticScript: currentSynScript } : {}),
        })
      }
      currentText = ''
    }

    const pushGlyph = (
      entry: EmbeddedFontEntry,
      glyph: string,
      synBold: boolean,
      synItalic: boolean,
      synScript?: 'sub' | 'sup',
    ) => {
      if (
        entry !== currentEntry
        || synBold !== currentSynBold
        || synItalic !== currentSynItalic
        || synScript !== currentSynScript
      ) {
        flush()
        currentEntry = entry
        currentSynBold = synBold
        currentSynItalic = synItalic
        currentSynScript = synScript
      }
      currentText += glyph
    }

    for (const rawChar of normalized) {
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
          const scriptFallback = SYNTHETIC_SCRIPT_FALLBACKS[ch]
          if (scriptFallback) {
            const baseCp = scriptFallback.base.codePointAt(0)
            if (baseCp !== undefined) {
              if (primary.hasGlyph(baseCp)) {
                pushGlyph(primary, scriptFallback.base, spec.syntheticBold, spec.syntheticItalic, scriptFallback.script)
                continue
              }
              if (fallback.hasGlyph(baseCp)) {
                pushGlyph(fallback, scriptFallback.base, false, false, scriptFallback.script)
                continue
              }
            }
          }
          const sub = MISSING_GLYPH_SUBSTITUTIONS[ch]
          if (sub && sub !== ch) {
            for (const subCh of sub) {
              const subCp = subCh.codePointAt(0)
              if (subCp === undefined || !fallback.hasGlyph(subCp)) continue
              pushGlyph(fallback, subCh, false, false)
            }
          }
          // Character missing from both primary and Carlito (e.g. color emoji): skip safely rather than crashing!
          continue
        }
      }

      pushGlyph(chosenEntry, ch, synBold, synItalic)
    }
    flush()
    return segments
  }
}

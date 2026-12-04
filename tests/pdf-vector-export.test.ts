import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from '@rstest/core'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFString } from '@cantoo/pdf-lib'
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { Slide, SlideTheme } from '../src/types/slides'
import type { FikaExportMetadata } from '../src/configs/exportMetadata'
import { BUNDLED_FONT_FILES, resolvePdfFontSpec, type BundledFontKey } from '../src/export/pdf/pdfFonts'
import { createVectorPdfSession, writeSlideScenePdf } from '../src/export/pdf/pdfWriter'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fontsDir = join(root, 'src/assets/fonts')
const marcelSamplesDir = '/run/media/lofcz/ssd_external/GitHub/sciobot-next/tmp/support-tickets/faea92ab-6242-4ed2-9225-743ac1f075a3/samples'

const loadFontBytes = async (_key: BundledFontKey, fileName: string): Promise<Uint8Array> => (
  new Uint8Array(readFileSync(join(fontsDir, fileName)))
)

const PNG_1X1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  c => c.charCodeAt(0),
)

const BASE_THEME: SlideTheme = {
  backgroundColor: '#ffffff',
  themeColors: ['#2563eb', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6'],
  fontColor: '#1e293b',
  fontName: 'Inter',
  outline: { width: 1, color: '#cbd5e1', style: 'solid' },
  shadow: { h: 0, v: 0, blur: 0, color: '#000000' },
}

async function extractPdfPagesText(bytes: Uint8Array): Promise<string[]> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
  })
  const pdf = await loadingTask.promise
  try {
    const pages: string[] = []
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const content = await page.getTextContent()
      const text = content.items
        .map(item => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      pages.push(text)
    }
    return pages
  }
  finally {
    await loadingTask.destroy()
  }
}

beforeAll(() => {
  if (typeof globalThis.window === 'undefined') {
    ;(globalThis as unknown as { window: unknown }).window = { location: { search: '' } }
  }
})

describe('native vector / editable-text PDF export', () => {
  it('maps Office, Google, and unknown fonts to bundled TrueType faces with correct synthetic weight flags', () => {
    expect(resolvePdfFontSpec('Calibri', false, false)).toEqual({ key: 'carlito-regular', syntheticBold: false, syntheticItalic: false })
    expect(resolvePdfFontSpec('Calibri', true, true)).toEqual({ key: 'carlito-bolditalic', syntheticBold: false, syntheticItalic: false })
    expect(resolvePdfFontSpec('Cambria', false, false)).toEqual({ key: 'caladea-regular', syntheticBold: false, syntheticItalic: false })
    expect(resolvePdfFontSpec('Cambria', true, true)).toEqual({ key: 'caladea-bolditalic', syntheticBold: false, syntheticItalic: false })
    expect(resolvePdfFontSpec('Aptos', true, false)).toEqual({ key: 'carlito-bold', syntheticBold: false, syntheticItalic: false })
    expect(resolvePdfFontSpec('Georgia', true, false)).toEqual({ key: 'literata', syntheticBold: true, syntheticItalic: false })
    expect(resolvePdfFontSpec('Times New Roman', false, true)).toEqual({ key: 'sourceserif4', syntheticBold: false, syntheticItalic: true })
    expect(resolvePdfFontSpec('Consolas', false, false)).toEqual({ key: 'jetbrainsmono', syntheticBold: false, syntheticItalic: false })
    expect(resolvePdfFontSpec('NonExistentCustomFont', false, true)).toEqual({ key: 'carlito-italic', syntheticBold: false, syntheticItalic: false })
  })

  it('embeds all 18 bundled fonts with Czech, Slovak, Polish diacritics and math fallback symbols', async () => {
    const pangram = 'Příliš žluťoučký kůň úpěl ďábelské ódy — ľĺŕôä — ąęćłńśźż — 3,14 ± 0,5'
    const mathSymbols = '≠ ≤ ≥ ≈ ∞ π ° − – — √ „“‚‘'
    const families = [
      'Carlito',
      'Calibri',
      'Caladea',
      'Cambria',
      'Inter',
      'JetBrainsMono',
      'Lato',
      'Literata',
      'Merriweather',
      'Montserrat',
      'OpenSans',
      'Roboto',
      'SourceSansPro',
      'SourceSerif4',
      'Georgia',
      'Times New Roman',
    ]

    const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
    const slide: Slide = {
      id: 'fonts-slide',
      background: { type: 'solid', color: '#ffffff' },
      elements: [
        ...families.map((family, i) => ({
          id: `txt-${i}`,
          type: 'text' as const,
          left: 20,
          top: 8 + i * 38,
          width: 1240,
          height: 34,
          rotate: 0,
          defaultFontName: family,
          defaultColor: '#111827',
          content: `<p style="font-size:15px;font-family:${family}">${i === 1 || i === 3 ? '<strong><em>' : ''}${family}: ${pangram}${i === 1 || i === 3 ? '</em></strong>' : ''}</p>`,
        })),
        {
          id: 'txt-fallback-math',
          type: 'text' as const,
          left: 20,
          top: 660,
          width: 1240,
          height: 40,
          rotate: 0,
          defaultFontName: 'Lato',
          defaultColor: '#111827',
          content: `<p style="font-size:18px;font-family:Lato">Lato math fallback: ${mathSymbols}</p>`,
        },
      ],
    }

    const scene = await buildSlideScene({
      title: 'Diacritics & Fonts',
      slides: [slide],
      theme: BASE_THEME,
      viewportSize: 1280,
      viewportRatio: 0.5625,
    })
    const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
    expect(bytes.byteLength).toBeGreaterThan(10_000)

    const [extracted] = await extractPdfPagesText(bytes)
    for (const family of families) {
      expect(extracted).toContain(`${family}: ${pangram}`)
    }
    expect(extracted).toContain('Lato math fallback:')
    expect(extracted).toContain('≠')
    expect(extracted).toContain('≤')
    expect(extracted).toContain('√')
    expect(Object.keys(BUNDLED_FONT_FILES).length).toBe(18)
  })

  it('renders vector shapes, gradients, arrows, tables (colspan/rowspan), code, links, opacity, rotation, clips, math, metadata & watermark', async () => {
    const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
    const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#10b981"/><text x="50" y="55" text-anchor="middle" font-size="20" fill="#ffffff">SVG</text></svg>')}`
    const pngDataUrl = `data:image/png;base64,${Buffer.from(PNG_1X1).toString('base64')}`

    const slide1: Slide = {
      id: 'slide-1',
      background: {
        type: 'gradient',
        gradient: {
          type: 'linear',
          rotate: 45,
          colors: [
            { pos: 0, color: '#f8fafc' },
            { pos: 50, color: '#e0f2fe' },
            { pos: 100, color: '#dbeafe' },
          ],
        },
      },
      elements: [
        {
          id: 'shape-grad',
          type: 'shape',
          left: 40,
          top: 30,
          width: 260,
          height: 110,
          rotate: 8,
          opacity: 0.85,
          viewBox: [200, 200],
          path: 'M 0 0 L 200 0 L 200 200 L 0 200 Z',
          fixedRatio: false,
          fill: '#2563eb',
          gradient: {
            type: 'radial',
            rotate: 0,
            colors: [
              { pos: 0, color: '#3b82f6' },
              { pos: 100, color: '#1d4ed8' },
            ],
          },
          outline: { width: 2, color: '#1e3a8a', style: 'dashed', radius: 0.2 },
          text: {
            content: '<p style="font-size:20px;color:#ffffff"><strong>Vektorový tvar</strong></p>',
            defaultFontName: 'Inter',
            defaultColor: '#ffffff',
            align: 'middle',
          },
          link: { type: 'web', target: 'https://sciobot.cz' },
        },
        {
          id: 'line-arrow',
          type: 'line',
          left: 330,
          top: 70,
          width: 3,
          start: [0, 0],
          end: [160, 40],
          curve: [80, -30],
          style: 'dotted',
          color: '#dc2626',
          points: ['dot', 'arrow'],
        },
        {
          id: 'table-span',
          type: 'table',
          left: 40,
          top: 170,
          width: 480,
          height: 180,
          rotate: 0,
          outline: { width: 1, color: '#94a3b8', style: 'solid' },
          theme: { color: '#2563eb', rowHeader: true, rowFooter: false, colHeader: false, colFooter: false },
          colWidths: [0.35, 0.35, 0.3],
          cellMinHeight: 45,
          data: [
            [
              { id: 'c00', colspan: 2, rowspan: 1, text: 'Sloučená hlavička', style: { bold: true, color: '#ffffff', backcolor: '#2563eb' } },
              { id: 'c01', colspan: 1, rowspan: 1, text: '' },
              { id: 'c02', colspan: 1, rowspan: 2, text: 'Svisle sloučeno', style: { align: 'center' } },
            ],
            [
              { id: 'c10', colspan: 1, rowspan: 1, text: 'Řádek 1A' },
              { id: 'c11', colspan: 1, rowspan: 1, text: 'Řádek 1B' },
              { id: 'c12', colspan: 1, rowspan: 1, text: '' },
            ],
          ],
        },
        {
          id: 'code-block',
          type: 'code',
          left: 550,
          top: 30,
          width: 340,
          height: 160,
          rotate: 0,
          code: 'const pozdrav = "Ahoj světe";\nconsole.log(pozdrav);',
          language: 'typescript',
          theme: 'github-dark',
          fontSize: 14,
          showLineNumbers: true,
        },
        {
          id: 'latex-el',
          type: 'latex',
          left: 550,
          top: 220,
          width: 340,
          height: 90,
          rotate: 0,
          latex: '\\frac{a^2 + b^2}{c} = \\sqrt{x}',
          path: '',
          color: '#0f172a',
          strokeWidth: 2,
          viewBox: [200, 80],
          fixedRatio: true,
        },
        {
          id: 'inline-math-text',
          type: 'text',
          left: 40,
          top: 390,
          width: 500,
          height: 70,
          rotate: 0,
          defaultFontName: 'Inter',
          defaultColor: '#0f172a',
          content: '<p style="font-size:18px">Rovnice <span class="fika-math" data-latex="x^2 + 1 = 0">$x^2 + 1 = 0$</span> a odkaz <a href="https://example.com">Klikni zde</a></p>',
          link: { type: 'slide', target: 'slide-2' },
        },
        {
          id: 'img-svg',
          type: 'image',
          left: 930,
          top: 30,
          width: 120,
          height: 120,
          rotate: 0,
          fixedRatio: true,
          src: svgDataUrl,
        },
        {
          id: 'img-png-clipped',
          type: 'image',
          left: 930,
          top: 180,
          width: 120,
          height: 120,
          rotate: 0,
          fixedRatio: true,
          src: pngDataUrl,
          clip: { range: [[0, 0], [100, 100]], shape: 'ellipse' },
          outline: { width: 2, color: '#0f172a', style: 'solid' },
        },
      ],
    }

    const slide2: Slide = {
      id: 'slide-2',
      background: { type: 'solid', color: '#0f172a' },
      elements: [
        {
          id: 's2-title',
          type: 'text',
          left: 60,
          top: 80,
          width: 800,
          height: 100,
          rotate: 0,
          defaultFontName: 'Montserrat',
          defaultColor: '#f8fafc',
          content: '<p style="font-size:36px"><strong>Druhý snímek — cíl odkazu</strong></p>',
        },
      ],
    }

    const metadata: FikaExportMetadata = {
      generator: 'ScioBot',
      aiGenerated: true,
      digitalSourceType: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
      statement: 'Generated by AI in ScioBot',
    }

    const scene = await buildSlideScene({
      title: 'Kompletní test',
      slides: [slide1, slide2],
      theme: BASE_THEME,
      viewportSize: 1280,
      viewportRatio: 0.5625,
    })

    const session = await createVectorPdfSession({
      title: scene.title,
      metadata,
      watermark: { image: '', widthRatio: 0.12, marginRatio: 0.02, opacity: 0.8, position: 'bottom-right' },
      watermarkLight: { bytes: PNG_1X1, mime: 'image/png', width: 1, height: 1 },
      watermarkDark: { bytes: PNG_1X1, mime: 'image/png', width: 1, height: 1 },
      loadFontBytes,
    })
    for (const p of scene.pages) await session.addPage(p)
    // Also verify per-slide raster fallback coexists in the same vector PDF!
    await session.addRasterFallbackPage({
      bytes: PNG_1X1,
      format: 'image/png',
      widthPt: 720,
      heightPt: 405,
      darkSurface: false,
    })
    const bytes = await session.save()

    // 1. Verify extracted text via pdfjs-dist
    const [p1Text, p2Text] = await extractPdfPagesText(bytes)
    expect(p1Text).toContain('Vektorový tvar')
    expect(p1Text).toContain('Sloučená hlavička')
    expect(p1Text).toContain('Svisle sloučeno')
    expect(p1Text).toContain('Řádek 1A')
    expect(p1Text).toContain('Ahoj světe')
    expect(p1Text).toContain('console.log')
    expect(p1Text).toContain('Rovnice')
    expect(p1Text).toContain('Klikni zde')
    expect(p1Text).toContain('SVG')
    expect(p2Text).toContain('Druhý snímek — cíl odkazu')

    // 2. Verify PDF structure (3 pages, metadata XMP, URI + internal GoTo annotations)
    const parsed = await PDFDocument.load(bytes)
    expect(parsed.getPageCount()).toBe(3)
    expect(parsed.getCreator()).toBe('ScioBot')
    const xmp = parsed.context.lookup(parsed.catalog.get(PDFName.of('Metadata')), PDFRawStream)
    expect(new TextDecoder().decode(xmp.contents)).toContain('Generated by AI in ScioBot')

    const page1 = parsed.getPage(0)
    const annots = page1.node.lookup(PDFName.of('Annots'), PDFArray)
    expect(annots.size()).toBeGreaterThanOrEqual(3)
    const uris: string[] = []
    let hasInternalDest = false
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i)
      const dict = ref instanceof PDFRef ? parsed.context.lookup(ref, PDFDict) : ref
      if (!(dict instanceof PDFDict)) continue
      const action = dict.lookup(PDFName.of('A'))
      if (action instanceof PDFDict) {
        const uri = action.get(PDFName.of('URI'))
        if (uri instanceof PDFString) uris.push(uri.decodeText())
      }
      if (dict.get(PDFName.of('Dest'))) hasInternalDest = true
    }
    expect(uris).toContain('https://sciobot.cz')
    expect(uris).toContain('https://example.com')
    expect(hasInternalDest).toBe(true)
  })

  it('exports Marcel’s 3 real sample presentations to compact editable-text vector PDFs', async () => {
    const samples = [
      {
        file: 'presentation_2022db01.json',
        expectedPages: 12,
        expectedSnippets: ['Funkce tangens a kotangens', 'Tangens jako podíl sinu a kosinu', 'Zdroje'],
      },
      {
        file: 'presentation_631c7966.json',
        expectedPages: 12,
        expectedSnippets: ['Tangens a kotangens', 'Jednotková kružnice', 'tg α', 'cotg α', '0,5', '1,5'],
      },
      {
        file: 'presentation_a4fde01f.json',
        expectedPages: 11,
        expectedSnippets: ['Částečné odmocňování', 'Pravda, nebo nepravda?', 'Číslo', 'Částečně odmocněné?'],
      },
    ]

    if (!existsSync(join(marcelSamplesDir, samples[0].file))) return

    const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
    for (const sample of samples) {
      const raw = JSON.parse(readFileSync(join(marcelSamplesDir, sample.file), 'utf8'))
      const doc = typeof raw.data === 'string' ? JSON.parse(raw.data) : raw.data
      const scene = await buildSlideScene({
        title: doc.title,
        slides: doc.slides,
        theme: doc.theme,
        viewportSize: doc.viewport?.size ?? 1280,
        viewportRatio: doc.viewport?.ratio ?? 0.5625,
      }, { skipRemoteImages: true, strictResources: false, locale: 'cs' })

      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      expect(bytes.byteLength).toBeGreaterThan(20_000)
      expect(bytes.byteLength).toBeLessThan(600_000)

      // Opens cleanly with @cantoo/pdf-lib
      const parsed = await PDFDocument.load(bytes)
      expect(parsed.getPageCount()).toBe(sample.expectedPages)

      // Every single slide has real extracted text via pdfjs-dist!
      const pagesText = await extractPdfPagesText(bytes)
      expect(pagesText.length).toBe(sample.expectedPages)
      for (let i = 0; i < pagesText.length; i++) {
        expect(pagesText[i].length, `${sample.file} slide ${i + 1} should have real text`).toBeGreaterThan(0)
      }
      const joined = pagesText.join('\n')
      for (const snippet of sample.expectedSnippets) {
        expect(joined, `${sample.file} should contain "${snippet}"`).toContain(snippet)
      }
    }
  })
})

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
import { latexFallbackText } from '../src/utils/inlineMathBox'
import { toHfmathLatex } from '../src/utils/latex'
import { getChartOption } from '../src/views/components/element/ChartElement/chartOption'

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

  it('embeds all 24 bundled fonts with Czech, Slovak, Polish diacritics and math fallback symbols', async () => {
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
      'Baloo2',
      'Comfortaa',
      'Lexend',
      'Nunito',
      'Quicksand',
      'Rubik',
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
          top: 8 + i * 28,
          width: 1240,
          height: 26,
          rotate: 0,
          defaultFontName: family,
          defaultColor: '#111827',
          content: `<p style="font-size:13px;font-family:${family}">${i === 1 || i === 3 ? '<strong><em>' : ''}${family}: ${pangram}${i === 1 || i === 3 ? '</em></strong>' : ''}</p>`,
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
    expect(Object.keys(BUNDLED_FONT_FILES).length).toBe(24)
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

  describe('90-day production corpus regression suite', () => {
    function assertAllFiniteNumbers(node: unknown, path = 'root'): void {
      if (node === null || node === undefined) return
      if (typeof node === 'number') {
        expect(Number.isFinite(node), `Expected finite number at ${path}, got ${node}`).toBe(true)
        return
      }
      if (typeof node !== 'object' || ArrayBuffer.isView(node)) return
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          assertAllFiniteNumbers(node[i], `${path}[${i}]`)
        }
        return
      }
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === 'bytes') continue
        assertAllFiniteNumbers(v, `${path}.${k}`)
      }
    }

    it('1. exports image with legacy object-shaped clip.range without throwing', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const pngDataUrl = `data:image/png;base64,${Buffer.from(PNG_1X1).toString('base64')}`
      const slide: Slide = {
        id: 'reg-clip-object',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'img-obj-clip',
            type: 'image',
            left: 80,
            top: 60,
            width: 320,
            height: 200,
            rotate: 0,
            fixedRatio: true,
            src: pngDataUrl,
            clip: {
              shape: 'roundRect',
              range: { top: 0, left: 0, right: 0, bottom: 0 } as unknown as [[number, number], [number, number]],
            },
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Object clip range',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const parsed = await PDFDocument.load(bytes)
      expect(parsed.getPageCount()).toBe(1)
    })

    it('2. exports shapes with missing (undefined) and negative height with finite IR and valid PDF', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const slide: Slide = {
        id: 'reg-shape-height',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'shape-undef-h',
            type: 'shape',
            left: 40,
            top: 40,
            width: 240,
            height: undefined as unknown as number,
            rotate: 0,
            viewBox: [200, 200],
            path: 'M 0 0 L 200 0 L 200 200 L 0 200 Z',
            fixedRatio: false,
            fill: '#2563eb',
          },
          {
            id: 'shape-neg-h',
            type: 'shape',
            left: 320,
            top: 120,
            width: 240,
            height: -80,
            rotate: 0,
            viewBox: [200, 200],
            path: 'M 0 0 L 200 0 L 200 200 L 0 200 Z',
            fixedRatio: false,
            fill: '#10b981',
            text: {
              content: '<p style="font-size:18px">Záporná výška tvaru</p>',
              defaultFontName: 'Inter',
              defaultColor: '#ffffff',
              align: 'middle',
            },
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Malformed shape heights',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const parsed = await PDFDocument.load(bytes)
      expect(parsed.getPageCount()).toBe(1)
    })

    it('3. exports shape text with object-shaped inset { top, left, right, bottom } cleanly with selectable Czech text', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const slide: Slide = {
        id: 'reg-shape-inset',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'shape-obj-inset',
            type: 'shape',
            left: 60,
            top: 60,
            width: 420,
            height: 160,
            rotate: 0,
            viewBox: [200, 200],
            path: 'M 0 0 L 200 0 L 200 200 L 0 200 Z',
            fixedRatio: false,
            fill: '#1e293b',
            text: {
              content: '<p style="font-size:20px;color:#ffffff">Příliš žluťoučký kůň v rámečku</p>',
              defaultFontName: 'Inter',
              defaultColor: '#ffffff',
              align: 'middle',
              inset: { top: 8, left: 14, right: 14, bottom: 8 } as unknown as [number, number, number, number],
            },
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Object shape text inset',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      expect(extracted).toContain('Příliš žluťoučký kůň v rámečku')
    })

    it('4. renders auto-height text box (height: 0, fixedHeight: undefined) without dropping Czech text', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const slide: Slide = {
        id: 'reg-auto-height',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'txt-auto-h',
            type: 'text',
            left: 50,
            top: 50,
            width: 700,
            height: 0,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#0f172a',
            content: '<p style="font-size:22px">Automatická výška textového pole s českou diakritikou: ěščřžýáíéůúťďň</p>',
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Auto-height text box',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      expect(extracted).toContain('Automatická výška textového pole s českou diakritikou: ěščřžýáíéůúťďň')
    })

    it('5. wraps long URLs (both with and without ZWSP) cleanly inside a narrow 486px column', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const urlWithZwsp = 'https://www.msmt.cz/\u200Bvzdelavani/\u200Bzakladni-vzdelavani/\u200Bramcovy-vzdelavaci-program-pro-zakladni-vzdelavani-dlouha-cesta'
      const urlNoZwsp = 'https://cs.wikipedia.org/wiki/Mezilidske_vztahy_a_efektivni_komunikace_ve_skolnim_prostredi_velmi_dlouha_adresa_bez_mezer'
      const colWidth = 486

      const slide: Slide = {
        id: 'reg-url-wrap',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'txt-url-zwsp',
            type: 'text',
            left: 40,
            top: 40,
            width: colWidth,
            height: 180,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#1d4ed8',
            content: `<p style="font-size:16px">${urlWithZwsp}</p>`,
          },
          {
            id: 'txt-url-plain',
            type: 'text',
            left: 40,
            top: 260,
            width: colWidth,
            height: 180,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#1d4ed8',
            content: `<p style="font-size:16px">${urlNoZwsp}</p>`,
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Long URL wrapping',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)

      const textLayers = scene.pages[0].layers.filter(l => l.kind === 'text')
      expect(textLayers.length).toBe(2)
      for (const layer of textLayers) {
        if (layer.kind !== 'text') continue
        const distinctBaselines = new Set(layer.runs.map(r => Math.round(r.baseline)))
        expect(distinctBaselines.size, 'Long URL should wrap across multiple lines').toBeGreaterThan(1)
        for (const run of layer.runs) {
          expect(run.x, 'Wrapped URL run must stay inside column left edge').toBeGreaterThanOrEqual(0)
          expect(run.x + run.width, 'Wrapped URL run must not overflow 486px column width').toBeLessThanOrEqual(colWidth + 16)
        }
      }

      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      const compact = extracted.replace(/\s+/g, '')
      expect(compact).toContain(urlWithZwsp.replace(/\u200B/g, ''))
      expect(compact).toContain(urlNoZwsp)
    })

    it('6. preserves 100% of diacritics for NFD-decomposed Czech/Slovak/Polish text in Carlito, Lato, and Calibri', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const nfdCzech = 'Komunikace a mezilidske\u0301 vztahy'
      const nfdSlovak = 'S\u030cta\u0301tnica a Jesen\u030c'
      const nfdPolish = 'Z\u0307o\u0301łc\u0301 a s\u0301nieg'
      const families = ['Carlito', 'Lato', 'Calibri']

      const slide: Slide = {
        id: 'reg-nfd-diacritics',
        background: { type: 'solid', color: '#ffffff' },
        elements: families.map((family, i) => ({
          id: `txt-nfd-${i}`,
          type: 'text' as const,
          left: 40,
          top: 40 + i * 90,
          width: 900,
          height: 70,
          rotate: 0,
          defaultFontName: family,
          defaultColor: '#0f172a',
          content: `<p style="font-size:20px;font-family:${family}">${family}: ${nfdCzech} | ${nfdSlovak} | ${nfdPolish}</p>`,
        })),
      }

      const scene = await buildSlideScene({
        title: 'NFD diacritics preservation',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      for (const family of families) {
        expect(extracted).toContain(`${family}: Komunikace a mezilidské vztahy | Štátnica a Jeseň | Żółć a śnieg`)
      }
    })

    it('7. extracts both paragraphs from malformed nested block-inside-inline HTML', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const slide: Slide = {
        id: 'reg-malformed-nested-p',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'txt-nested-p',
            type: 'text',
            left: 50,
            top: 50,
            width: 700,
            height: 200,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#0f172a',
            content: '<p><span><strong><p>First</p><p>Second Czech žluťoučký</p></strong></span></p>',
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Malformed nested paragraph HTML',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      expect(extracted).toContain('First')
      expect(extracted).toContain('Second Czech žluťoučký')
    })

    it('8. normalizes \\operatorname, nested \\frac/\\sqrt, and \\text macros to clean fallback text and valid vector PDF', async () => {
      expect(toHfmathLatex(String.raw`\operatorname{tg} x`)).toBe(String.raw`\mathrm{tg} x`)
      expect(toHfmathLatex(String.raw`\operatorname*{lim}_{x \to 0}`)).toBe(String.raw`\mathrm{lim}_{x \to 0}`)

      expect(latexFallbackText(String.raw`\operatorname{tg} x`)).toBe('tg x')
      expect(latexFallbackText(String.raw`\frac{\sqrt{3}}{2}`)).toBe('(√(3))/(2)')
      expect(latexFallbackText(String.raw`\text{není definován}`)).toBe('není definován')
      expect(latexFallbackText(String.raw`0{,}5 \cdot \pi \approx 90^\circ`)).toBe('0,5 · π ≈ 90°')
      expect(latexFallbackText(String.raw`\alpha \leq \beta \Rightarrow x \in \langle 0, \infty)`)).toBe('α ≤ β ⇒ x ∈ ⟨ 0, ∞)')

      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const slide: Slide = {
        id: 'reg-math-fallback',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'latex-tg',
            type: 'latex',
            left: 50,
            top: 40,
            width: 300,
            height: 70,
            rotate: 0,
            latex: String.raw`\operatorname{tg} x = \frac{\sqrt{3}}{2}`,
            path: '',
            color: '#0f172a',
            strokeWidth: 2,
            viewBox: [200, 60],
            fixedRatio: true,
          },
          {
            id: 'txt-inline-math',
            type: 'text',
            left: 50,
            top: 160,
            width: 700,
            height: 120,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#0f172a',
            content: '<p style="font-size:18px">Hodnota <span class="fika-math" data-latex="\\operatorname{tg} x">\\operatorname{tg} x</span> pro <span class="fika-math" data-latex="\\frac{\\sqrt{3}}{2}">\\frac{\\sqrt{3}}{2}</span>: <span class="fika-math" data-latex="\\text{není definován}">\\text{není definován}</span></p>',
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Math operatorname and Czech text fallback',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      expect(extracted).toContain('tg x')
      expect(extracted).toContain('(√(3))/(2)')
      expect(extracted).toContain('není definován')
    })

    it('uses ECharts 6 outerBoundsMode/outerBoundsContain without deprecated containLabel warnings', async () => {
      const option = getChartOption({
        type: 'bar',
        data: {
          labels: ['Leden', 'Únor', 'Březen'],
          legends: ['Řada 1'],
          series: [[12, 24, 18]],
        },
        themeColors: ['#2563eb', '#0ea5e9'],
        textColor: '#1e293b',
        width: 480,
        locale: 'cs',
      })
      expect(option).not.toBeNull()
      const grid = option?.grid as Record<string, unknown> | undefined
      expect(grid?.containLabel).toBeUndefined()
      expect(grid?.outerBoundsMode).toBe('same')
      expect(grid?.outerBoundsContain).toBe('axisLabel')

      const echarts = await import('echarts')
      const warnings: string[] = []
      const origWarn = console.warn
      console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
      const chart = echarts.init(null as unknown as HTMLElement, undefined, {
        renderer: 'svg',
        ssr: true,
        width: 480,
        height: 280,
      })
      try {
        chart.setOption({ ...option, animation: false })
        const svg = chart.renderToSVGString()
        expect(svg).toContain('<svg')
        expect(warnings.filter(w => /containLabel|deprecated/i.test(w))).toEqual([])
      }
      finally {
        chart.dispose()
        console.warn = origWarn
      }
    })

    it('9. renders and extracts Unicode physics subscripts/superscripts (pₕ, pₛ, pₜ, Eₚ, Eₖ, Uₘ, Iₘ) as synthetic scripts without dropping glyphs', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const { PdfFontManager } = await import('../src/export/pdf/pdfFonts')

      const doc = await PDFDocument.create()
      const fm = new PdfFontManager(doc, { loadFontBytes })
      const segs = await fm.resolveTextSegments('pₕ pₛ pₜ Eₚ Eₖ Uₘ Iₘ xᵏ aᵐ', 'Lato', false, false)
      const subSegs = segs.filter(s => s.syntheticScript === 'sub')
      expect(subSegs.map(s => s.text).join('')).toBe('hstpkmm')
      expect(segs.map(s => s.text).join('').normalize('NFKC')).toBe('ph ps pt Ep Ek Um Im xk am')

      const slide: Slide = {
        id: 'reg-physics-subscripts',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'txt-physics',
            type: 'text',
            left: 50,
            top: 60,
            width: 900,
            height: 220,
            rotate: 0,
            defaultFontName: 'Carlito',
            defaultColor: '#0f172a',
            content: '<p style="font-size:22px;font-family:Lato">Hydrostatický tlak pₕ = h · ρ · g; aerometrie: pₛ a pₜ; energie: Eₚ + Eₖ = E; střídavý proud: Uₘ a Iₘ; mocniny: xᵏ + aᵐ</p>',
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Physics Unicode subscripts',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1000,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      const compact = extracted.normalize('NFKC').replace(/\s+/g, '')
      expect(compact).toContain('ph=h·ρ·g')
      expect(compact).toContain('psapt')
      expect(compact).toContain('Ep+Ek=E')
      expect(compact).toContain('UmaIm')
      expect(compact).toContain('xk+am')
    })

    it('10. caps dense multi-line table expansion to stay inside pageHeight via shrink-to-fit while preserving all rows', async () => {
      const { buildSlideScene } = await import('../src/export/ir/buildSlideScene')
      const longCell = 'Podrobný popis technických vlastností, podpora geometrie a interaktivního renderování v reálném čase s českou diakritikou.'
      const denseRows = Array.from({ length: 7 }, (_, r) => ([
        { id: `d-${r}-0`, colspan: 1, rowspan: 1, text: r === 0 ? 'Program' : `Nástroj ${r}`, style: { bold: r === 0, fontsize: '16px' } },
        { id: `d-${r}-1`, colspan: 1, rowspan: 1, text: r === 0 ? 'Popis' : `${longCell} Řádek ${r}.`, style: { fontsize: '16px' } },
        { id: `d-${r}-2`, colspan: 1, rowspan: 1, text: r === 0 ? 'Poznámka' : `Poslední sloupec řádku ${r} — úšťěčřžýáíé.`, style: { fontsize: '16px' } },
      ]))

      const slide: Slide = {
        id: 'reg-dense-table-cap',
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'dense-table',
            type: 'table',
            left: 60,
            top: 200,
            width: 1160,
            height: 308,
            rotate: 0,
            outline: { width: 1, color: '#cbd5e1', style: 'solid' },
            theme: { color: '#1e293b', rowHeader: true, rowFooter: false, colHeader: false, colFooter: false },
            colWidths: [0.2, 0.45, 0.35],
            cellMinHeight: 44,
            data: denseRows,
          },
        ],
      }

      const scene = await buildSlideScene({
        title: 'Dense table shrink-to-fit cap',
        slides: [slide],
        theme: BASE_THEME,
        viewportSize: 1280,
        viewportRatio: 0.5625,
      })
      assertAllFiniteNumbers(scene)
      const pageHeight = scene.pages[0].heightPx
      const tableLayer = scene.pages[0].layers.find(l => l.kind === 'table')
      expect(tableLayer).toBeDefined()
      if (tableLayer?.kind === 'table') {
        const bottomEdge = (tableLayer.transform?.y ?? 0) + (tableLayer.transform?.height ?? 0)
        expect(bottomEdge).toBeLessThanOrEqual(pageHeight - 4 + 0.5)
        // Verify shrink-to-fit reduced cell font sizes below 16px so every row fits without clipping.
        const maxFont = Math.max(...tableLayer.cells.flatMap(c => c.runs.map(r => r.fontSize)))
        expect(maxFont).toBeLessThan(16)
      }

      const bytes = await writeSlideScenePdf(scene, { loadFontBytes })
      const [extracted] = await extractPdfPagesText(bytes)
      expect(extracted).toContain('Program')
      expect(extracted).toContain('Nástroj 6')
      expect(extracted).toContain('Poslední sloupec řádku 6 — úšťěčřžýáíé.')
    })
  })
})

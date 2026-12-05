import { afterEach, beforeAll, describe, expect, it, rs } from '@rstest/core'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSZip } from '@node-projects/jszip'
import { parseXml } from '@rgrove/parse-xml'
import { convertLatexToMathMl } from 'mathlive'
import { mml2omml } from 'mathml2omml-plus'
import PptxGen from 'pptxgenjs-plus'
import { woff2Decode } from 'woff-lib/woff2/decode'
import { FONT_VALUES, getFonts } from '../src/configs/font'
import { createPresentationExporter, formatHtmlForPptx } from '../src/hooks/useExport'
import { formatChartNumber, pptxChartLocaleFormatCode, usesDecimalComma } from '../src/utils/chartLocale'
import { collectEmbeddedFonts, isEmbeddableFont, preparePptxFontFamilies } from '../src/utils/exportFonts'
import { outlineRadiusToPptxRectRadius } from '../src/utils/elementOutline'
import { applyOmmlRunStyle, prepareLatexToOmml, validateOmmlFragment } from '../src/utils/latexToOmml'
import { recordPptxExport, type PptxExportCommand } from '../src/utils/pptxExportCommands'
import { parseSvgIntrinsicDimensions } from '../src/utils/pptxSvgPreview'
import { getPPTXImageCrop } from '../src/utils/pptxUnit'
import { cleanEditorHtml } from '../src/utils/prosemirror/commitEditor'
import { getChartOption } from '../src/views/components/element/ChartElement/chartOption'

// Use the real MathLive LaTeX→MathML converter without the browser-only stylesheet/keyboard loader,
// and stub browser-only SCSS UI modules pulled in by useExport.ts.
rs.mock('@/utils/math', () => ({
  MATH_CLASS: 'fika-math',
  LATEX_ELEMENT_FONT_SIZE: 36,
  ensureMathliveReady: async () => {},
  convertLatexToMathMlSync: (latex: string) => convertLatexToMathMl(latex),
}))
rs.mock('@/utils/message', () => ({
  default: { error: () => {}, warning: () => {}, info: () => {}, success: () => {} },
}))
rs.mock('@/views/components/element/ShapeElement/BaseShapeElement', () => ({
  default: () => null,
}))

const PNG_1X1 = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  c => c.charCodeAt(0),
)

const SAMPLES_DIR = '/run/media/lofcz/ssd_external/GitHub/sciobot-next/tmp/support-tickets/faea92ab-6242-4ed2-9225-743ac1f075a3/samples'
const hasCustomerSamples = existsSync(resolve(SAMPLES_DIR, 'presentation_2022db01.json'))

const nativeFetch = globalThis.fetch
const nativeWorker = globalThis.Worker

class TestExportWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  terminate() {}
  async postMessage({ id, task, data }: { id: number; task: string; data: any }) {
    try {
      let value: unknown
      if (task === 'font') {
        value = new Uint8Array(await woff2Decode(new Uint8Array(data))).buffer
      } else if (task === 'pptx') {
        const deck = new PptxGen()
        const slides: any[] = []
        for (const command of data.commands as PptxExportCommand[]) {
          const target: any = command.target === -1 ? deck : slides[command.target]
          if (command.args) {
            const result = await target[command.property](...command.args)
            if (command.slide !== undefined) slides[command.slide] = result
          } else {
            target[command.property] = command.value
          }
        }
        value = await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer
      } else {
        throw new Error(`Unsupported test worker task: ${task}`)
      }
      this.onmessage?.({ data: { id, value } })
    } catch (error) {
      this.onmessage?.({ data: { id, error: error instanceof Error ? error.message : String(error) } })
    }
  }
}

function installExportMocks() {
  globalThis.Worker = TestExportWorker as unknown as typeof Worker
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    const fontMatch = url.match(/([A-Za-z0-9_-]+\.woff2)(?:[?#].*)?$/)
    if (fontMatch) {
      const localPath = resolve('src/assets/fonts', fontMatch[1])
      if (existsSync(localPath)) {
        return new Response(readFileSync(localPath), { status: 200 })
      }
    }
    return new Response(PNG_1X1, { status: 200, headers: { 'content-type': 'image/png' } })
  }) as typeof fetch
}

beforeAll(async () => {
  await prepareLatexToOmml()
})

afterEach(() => {
  globalThis.fetch = nativeFetch
  globalThis.Worker = nativeWorker
})

describe('Point 3: applyOmmlRunStyle (Cambria Math, sz, ctrlPr, w:rPr conversion)', () => {
  it('stamps Cambria Math, sz, color, and lang onto every m:r and injects m:ctrlPr into container Pr tags', () => {
    const fracOmml = mml2omml(
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mrow><mi>sin</mi><mi>x</mi></mrow><mrow><mi>cos</mi><mi>x</mi></mrow></mfrac></math>',
    )
    const styled = applyOmmlRunStyle(fracOmml, {
      color: '#193238',
      fontSizePt: 16.875,
      lang: 'cs-CZ',
    })

    expect(validateOmmlFragment(styled)).toBeNull()
    expect(styled).not.toContain('<w:rPr')
    expect(styled).toContain('lang="cs-CZ"')
    expect(styled).toContain('sz="1688"')
    expect(styled).toContain('<a:solidFill><a:srgbClr val="193238"/></a:solidFill><a:latin typeface="Cambria Math"/><a:ea typeface="Cambria Math"/><a:cs typeface="Cambria Math"/>')
    // Fraction <m:fPr> previously had no <m:ctrlPr>; it must now contain a styled <m:ctrlPr>.
    expect(styled).toMatch(/<m:fPr>[\s\S]*?<m:ctrlPr><a:rPr[^>]*sz="1688"[^>]*>[\s\S]*?Cambria Math[\s\S]*?<\/a:rPr><\/m:ctrlPr><\/m:fPr>/)
  })

  it('converts mathml2omml-plus <w:rPr> bold/italic into DrawingML b="1"/i="1" on <a:rPr> and removes <w:rPr>', () => {
    const boldOmml = mml2omml(
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi mathvariant="bold">R</mi><mi mathvariant="bold-italic">v</mi><mi>x</mi><mi mathvariant="normal">sin</mi></math>',
    )
    expect(boldOmml).toContain('<w:rPr>')

    const styled = applyOmmlRunStyle(boldOmml, {
      color: '#222222',
      fontSizePt: 18,
    })

    expect(validateOmmlFragment(styled)).toBeNull()
    expect(styled).not.toContain('<w:rPr')
    expect(styled).not.toContain('<w:b')
    expect(styled).not.toContain('<w:i')
    expect(styled).toMatch(/<a:rPr[^>]*sz="1800"[^>]*b="1"[^>]*>[\s\S]*?Cambria Math[\s\S]*?<\/a:rPr><m:t[^>]*>R<\/m:t>/)
    expect(styled).toMatch(/<a:rPr[^>]*sz="1800"[^>]*b="1"[^>]*i="1"[^>]*>[\s\S]*?Cambria Math[\s\S]*?<\/a:rPr><m:t[^>]*>v<\/m:t>/)
    expect(styled).toMatch(/<a:rPr[^>]*sz="1800"[^>]*i="1"[^>]*>[\s\S]*?Cambria Math[\s\S]*?<\/a:rPr><m:t[^>]*>x<\/m:t>/)
    // Upright operator `sin` has neither b="1" nor i="1"
    expect(styled).toMatch(/<a:rPr sz="1800" dirty="0">[\s\S]*?<\/a:rPr><m:t[^>]*>sin<\/m:t>/)
  })

  it('injects m:ctrlPr into radPr, naryPr, sSupPr, dPr, and self-closing container Pr tags', () => {
    const radAndSum = mml2omml(
      '<math xmlns="http://www.w3.org/1998/Math/MathML"><msqrt><mn>48</mn></msqrt><munderover><mo>∑</mo><mrow><mi>i</mi><mo>=</mo><mn>1</mn></mrow><mi>n</mi></munderover><msup><mi>x</mi><mn>2</mn></msup></math>',
    )
    const synthetic = radAndSum.replace('</m:oMath>', '<m:box><m:boxPr/><m:e><m:r><m:t>z</m:t></m:r></m:e></m:box></m:oMath>')
    const styled = applyOmmlRunStyle(synthetic, { fontSizePt: 20, color: '#000000' })

    expect(validateOmmlFragment(styled)).toBeNull()
    expect(styled).toMatch(/<m:radPr>[\s\S]*?<m:ctrlPr><a:rPr[^>]*sz="2000"/)
    expect(styled).toMatch(/<m:naryPr>[\s\S]*?<m:ctrlPr><a:rPr[^>]*sz="2000"/)
    expect(styled).toMatch(/<m:sSupPr><m:ctrlPr><a:rPr[^>]*sz="2000"/)
    expect(styled).toMatch(/<m:boxPr><m:ctrlPr><a:rPr[^>]*sz="2000"/)
  })

  it('stamps Cambria Math even when no color or fontSizePt is specified', () => {
    const simple = '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>'
    const styled = applyOmmlRunStyle(simple, {})
    expect(validateOmmlFragment(styled)).toBeNull()
    expect(styled).toContain('<a:latin typeface="Cambria Math"/>')
  })
})

describe('Point 4: formatHtmlForPptx (RC1 whitespace, RC2 <br>, RC3 inline math align & size)', () => {
  const ratioPx2Pt = 1280 / 10 / 72 // 1.7778

  it('RC1: skips inter-block whitespace text nodes without dropping inline spaces', () => {
    const ulHtml = '<ul style="font-size:30px;color:#9C4620">\n<li><span style="color:#193238">First item</span></li>\n<li><span style="color:#193238">Second item</span></li>\n</ul>'
    const ulSlices = formatHtmlForPptx(ulHtml, { ratioPx2Pt, listParaSpaceBeforePt: 7.5 })
    expect(ulSlices).toHaveLength(2)
    expect(ulSlices[0].text).toBe('First item')
    expect(ulSlices[0].options?.bullet).toMatchObject({ color: '#9c4620' })
    // Paragraph 0 (`li:first-child`) has zero top spacing; paragraph >= 1 (`li + li`) gets 7.5pt
    expect(ulSlices[0].options?.paraSpaceBefore).toBe(0)
    expect(ulSlices[0].options?.breakLine).toBe(true)
    expect(ulSlices[1].text).toBe('Second item')
    expect(ulSlices[1].options?.bullet).toMatchObject({ color: '#9c4620' })
    expect(ulSlices[1].options?.paraSpaceBefore).toBe(7.5)
    expect(ulSlices[1].options?.breakLine).toBeUndefined()

    const paraHtml = '<p>Para 1</p>\n  <p>Para 2</p>'
    const paraSlices = formatHtmlForPptx(paraHtml, { ratioPx2Pt })
    expect(paraSlices.map(s => s.text)).toEqual(['Para 1', 'Para 2'])
    expect(paraSlices[0].options?.breakLine).toBe(true)

    const inlineSpaceHtml = '<p><span>Hello</span> <span>world</span></p>'
    const inlineSlices = formatHtmlForPptx(inlineSpaceHtml, { ratioPx2Pt })
    expect(inlineSlices.map(s => s.text)).toEqual(['Hello', ' ', 'world'])
    expect(inlineSlices.every(s => !s.options?.breakLine)).toBe(true)
  })

  it('RC2: skips ProseMirror-trailingBreak (except sole-child blank <p>) and trailing <br>, emits softBreakBefore for inline <br>', () => {
    // Non-only-child ProseMirror-trailingBreak ignored
    const pmTrailing = formatHtmlForPptx('<p style="text-align:left">Hello<br class="ProseMirror-trailingBreak"></p>', { ratioPx2Pt })
    expect(pmTrailing).toHaveLength(1)
    expect(pmTrailing[0].text).toBe('Hello')
    expect(pmTrailing[0].options?.breakLine).toBeUndefined()

    // Sole-child ProseMirror-trailingBreak preserves intentional blank paragraph
    const blankPara = formatHtmlForPptx(
      '<p style="text-align:center">Top</p><p style="text-align:center"><br class="ProseMirror-trailingBreak"></p><p style="text-align:center">Bottom</p>',
      { ratioPx2Pt },
    )
    expect(blankPara.map(s => s.text)).toEqual(['Top', '', 'Bottom'])
    expect(blankPara[0].options?.breakLine).toBe(true)
    expect(blankPara[1].options?.breakLine).toBe(true)
    expect(blankPara[1].options?.align).toBe('center')

    // Trailing <br> at end of <p> ignored
    const trailingBr = formatHtmlForPptx('<p>Only line<br></p>', { ratioPx2Pt })
    expect(trailingBr).toHaveLength(1)
    expect(trailingBr[0].text).toBe('Only line')

    // Inline <br> emits softBreakBefore on next run, NOT hard breakLine
    const softBr = formatHtmlForPptx('<p style="text-align:left">Line 1<br>\nLine 2</p>', { ratioPx2Pt })
    expect(softBr).toHaveLength(2)
    expect(softBr[0].text).toBe('Line 1')
    expect(softBr[0].options?.breakLine).toBeUndefined()
    expect(softBr[1].text).toBe('Line 2')
    expect(softBr[1].options?.softBreakBefore).toBe(true)
    expect(softBr[1].options?.align).toBe('left')

    // Consecutive <br><br> keeps consistent align inside one paragraph via soft breaks
    const doubleBr = formatHtmlForPptx('<p style="text-align:center">A<br><br>B</p>', { ratioPx2Pt })
    expect(doubleBr.map(s => ({ text: s.text, align: s.options?.align, soft: !!s.options?.softBreakBefore, hard: !!s.options?.breakLine }))).toEqual([
      { text: 'A', align: 'center', soft: false, hard: false },
      { text: '', align: 'center', soft: true, hard: false },
      { text: 'B', align: 'center', soft: true, hard: false },
    ])
  })

  it('RC3: inline math inherits enclosing font-size, color, align, and applies fontSizeScale + minFontSizePt', () => {
    const html = '<p style="text-align:left"><span style="font-size:30px;color:#193238">Podíl <span class="fika-math" data-latex="\\frac{\\sin x}{\\cos x}">x</span> je tangens.</span></p>'
    const slices = formatHtmlForPptx(html, {
      ratioPx2Pt,
      fontSizePt: 12,
      fontSizeScale: 0.8,
      lang: 'cs-CZ',
    })

    expect(slices).toHaveLength(3)
    // All 3 runs share identical align='left' so pptxgenjs-plus keeps them in ONE <a:p>
    expect(slices.map(s => s.options?.align)).toEqual(['left', 'left', 'left'])
    // Scaled size: 30px / 1.7778 * 0.8 = 13.5pt -> sz="1350"
    expect(slices[0].options?.fontSize).toBeCloseTo(13.5, 4)
    expect(slices[1].options?.fontSize).toBeCloseTo(13.5, 4)
    expect(slices[2].options?.fontSize).toBeCloseTo(13.5, 4)
    expect(slices[1].options?.omml).toContain('sz="1350"')
    expect(slices[1].options?.omml).toContain('Cambria Math')
    expect(slices[1].options?.omml).toContain('193238')
    expect(slices[1].options?.omml).toContain('lang="cs-CZ"')
    // Leading space right after inline OMML is preserved as NBSP (\u00A0) so Impress does not strip it
    expect(slices[2].text).toBe('\u00A0je tangens.')
  })

  it('cleanEditorHtml strips non-only-child br.ProseMirror-trailingBreak while preserving sole-child blank paragraphs', () => {
    // Lightweight DOM mock for Node environment
    const makeBr = (parent: any) => ({
      nodeType: 1,
      parentElement: parent,
      removed: false,
      remove() {
        this.removed = true
        parent.childNodes = parent.childNodes.filter((c: any) => c !== this)
      },
    })
    const pWithText: any = { childNodes: [{ nodeType: 3, textContent: 'Hello' }] }
    const brExtra = makeBr(pWithText)
    pWithText.childNodes.push(brExtra)

    const pBlank: any = { childNodes: [] }
    const brSole = makeBr(pBlank)
    pBlank.childNodes.push(brSole)

    const brs = [brExtra, brSole]
    const mockClone: any = {
      querySelectorAll(sel: string) {
        if (sel === '.ProseMirror-selectednode') return []
        if (sel === 'br.ProseMirror-trailingBreak') return brs
        return []
      },
      get innerHTML() {
        return `<p>Hello${brExtra.removed ? '' : '<br class="ProseMirror-trailingBreak">'}</p><p>${brSole.removed ? '' : '<br class="ProseMirror-trailingBreak">'}</p>`
      },
    }
    const mockDom: any = {
      querySelector: () => brExtra,
      cloneNode: () => mockClone,
    }
    const origNode = (globalThis as any).Node
    ;(globalThis as any).Node = { TEXT_NODE: 3 }
    try {
      const cleaned = cleanEditorHtml(mockDom as HTMLElement)
      expect(brExtra.removed).toBe(true)
      expect(brSole.removed).toBe(false)
      expect(cleaned).toBe('<p>Hello</p><p><br class="ProseMirror-trailingBreak"></p>')
    } finally {
      ;(globalThis as any).Node = origNode
    }
  })

  it('exports shape text honoring paragraphSpace, lineHeight, fixedHeight normAutofit, and [top,right,bottom,left] inset', async () => {
    installExportMocks()
    const slide = {
      id: 's1',
      elements: [{
        id: 'sh1',
        type: 'shape' as const,
        left: 100,
        top: 100,
        width: 400,
        height: 180,
        rotate: 0,
        viewBox: [200, 200] as [number, number],
        path: 'M 0 0 L 200 0 L 200 200 L 0 200 Z',
        fixedRatio: false,
        fill: '#EEF2F6',
        text: {
          content: '<p style="text-align:left"><span style="font-size:24px">First</span></p>\n<p style="text-align:left"><span style="font-size:24px">Second</span></p>',
          defaultFontName: 'Calibri',
          defaultColor: '#111111',
          align: 'middle' as const,
          lineHeight: 1.25,
          paragraphSpace: 16,
          inset: [1, 10, 4, 8] as [number, number, number, number],
          fixedHeight: true,
        },
      }],
    }
    const exporter = createPresentationExporter(
      {
        slides: [slide],
        theme: {
          backgroundColor: '#FFFFFF',
          themeColors: ['#1D4ED8'],
          fontColor: '#111111',
          fontName: 'Calibri',
          outline: { color: '#CCCCCC', width: 1, style: 'solid' },
          shadow: { h: 0, v: 0, blur: 0, color: '#000000' },
        },
        viewportSize: 1280,
        viewportRatio: 0.5625,
        title: 'ShapeText',
      },
      { language: 'cs' },
    )
    const blob = await exporter.exportPPTX([slide], true, true)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    // inset [1,10,4,8] px at ratioPx2Pt=1.7778 -> [1pt=12700, 5.625pt=71438, 2.25pt=28575, 4.5pt=57150]
    expect(xml).toContain('lIns="57150" tIns="12700" rIns="71438" bIns="28575"')
    // fixedHeight -> normAutofit WITHOUT vertOverflow="clip" (no clip-until-click)
    expect(xml).toContain('<a:normAutofit/>')
    expect(xml).not.toContain('vertOverflow="clip"')
    // lineHeight 1.25 -> lineSpacingMultiple = 1.25/1.25 = 1.0 -> spcPct="100000"
    expect(xml).toContain('<a:spcPct val="100000"/>')
    // paragraphSpace 16px / 1.7778 = 9pt -> spcPts="900" on paragraph >= 1 ONLY (paragraph 0 has no <a:spcBef>)
    const textShape = xml.match(/<p:sp>(?:(?!<\/p:sp>)[\s\S])*?First(?:(?!<\/p:sp>)[\s\S])*?<\/p:sp>/)![0]
    const paras = [...textShape.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
    expect(paras).toHaveLength(2)
    expect(paras[0][1]).not.toContain('<a:spcBef>')
    expect(paras[1][1]).toContain('<a:spcPts val="900"/>')
  })
})

describe('Point 5: Image cover-crop, rectRadius inches, SVG viewBox, MCE math fallbacks, and no clip-until-click', () => {
  const baseTheme = {
    backgroundColor: '#FFFFFF',
    themeColors: ['#1D4ED8'],
    fontColor: '#111111',
    fontName: 'Calibri',
    outline: { color: '#CCCCCC', width: 1, style: 'solid' as const },
    shadow: { h: 0, v: 0, blur: 0, color: '#000000' },
  }

  it('cover-cropped image keeps exact el.width × el.height in <a:ext> and emits <a:srcRect> + <a:stretch><a:fillRect/></a:stretch>', async () => {
    installExportMocks()
    const ratioPx2Inch = 128 // 1280 / 10
    const cropUnit = getPPTXImageCrop(400, 400, [[21.875, 0], [78.125, 100]], ratioPx2Inch)
    expect(cropUnit.imageWidth).toBeCloseTo(400 / 128, 6)
    expect(cropUnit.imageHeight).toBeCloseTo(400 / 128, 6)
    expect(cropUnit.crop).toEqual({ l: 21.875, t: 0, r: 21.875, b: 0 })

    const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const svgWithCharset = `data:image/svg+xml;charset=utf-8;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><rect width="240" height="120" fill="#1D4ED8"/></svg>')}`
    const slide = {
      id: 's-img',
      elements: [
        {
          id: 'img-cover',
          type: 'image' as const,
          src: pngDataUrl,
          left: 64,
          top: 64,
          width: 400,
          height: 400,
          rotate: 0,
          fixedRatio: true,
          radius: 16,
          clip: { shape: 'rect', range: [[21.875, 0], [78.125, 100]] as [[number, number], [number, number]] },
        },
        {
          id: 'img-ellipse',
          type: 'image' as const,
          src: pngDataUrl,
          left: 520,
          top: 64,
          width: 200,
          height: 200,
          rotate: 0,
          fixedRatio: true,
          radius: 16,
          clip: { shape: 'ellipse', range: [[0, 0], [100, 100]] as [[number, number], [number, number]] },
        },
        {
          id: 'img-svg-charset',
          type: 'image' as const,
          src: svgWithCharset,
          left: 760,
          top: 64,
          width: 240,
          height: 120,
          rotate: 0,
          fixedRatio: true,
        },
      ],
    }

    const exporter = createPresentationExporter(
      { slides: [slide], theme: baseTheme, viewportSize: 1280, viewportRatio: 0.5625, title: 'ImageFixes' },
      { language: 'cs' },
    )
    const blob = await exporter.exportPPTX([slide], true, true)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(() => parseXml(xml)).not.toThrow()

    const pics = [...xml.matchAll(/<p:pic>([\s\S]*?)<\/p:pic>/g)].map(m => m[1])
    expect(pics).toHaveLength(3)

    // 1) Cover-cropped image: exact 400×400px = 3.125" = 2857500 EMU (NOT inflated 1.78× to ~5080000!)
    const coverPic = pics[0]
    expect(coverPic).toContain('cx="2857500" cy="2857500"')
    expect(coverPic).toContain('<a:srcRect l="21875" t="0" r="21875" b="0"/>')
    expect(coverPic).toContain('<a:stretch><a:fillRect/></a:stretch>')
    // radius: 16px on 400px box -> 16/400 * 100000 = 4000 (accurate corner radius, NOT full pill 50000!)
    expect(coverPic).toContain('<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 4000"/></a:avLst></a:prstGeom>')

    // 2) Ellipse-clipped image with el.radius keeps prst="ellipse" (not overridden by roundRect)
    const ellipsePic = pics[1]
    expect(ellipsePic).toContain('prst="ellipse"')
    expect(ellipsePic).not.toContain('prst="roundRect"')

    // 3) SVG with ;charset=utf-8;base64, is embedded as inline SVG media (not misrouted to options.path)
    const svgPic = pics[2]
    expect(svgPic).toContain('svgBlip')
    expect(Object.keys(zip.files).some(p => /^ppt\/media\/.*\.svg$/.test(p))).toBe(true)

    // parseSvgIntrinsicDimensions reads viewBox when width/height attrs are omitted
    expect(parseSvgIntrinsicDimensions(svgWithCharset)).toEqual({ width: 240, height: 120 })
  })

  it('rectRadius in inches produces accurate adj on small rounded text boxes (not full pill)', async () => {
    installExportMocks()
    // 10px radius on 200×100 box at 128 px/in -> 10/128 in -> adj = (10/100)*100000 = 10000
    expect(outlineRadiusToPptxRectRadius(10, 200, 100, 128)).toBeCloseTo(10 / 128, 6)
    // 0.2 fraction on 200×100 box -> 0.2 * 50px = 10px -> 10/128 in -> adj = 10000
    expect(outlineRadiusToPptxRectRadius(0.2, 200, 100, 128)).toBeCloseTo(10 / 128, 6)

    const slide = {
      id: 's-round-text',
      elements: [{
        id: 'txt-round',
        type: 'text' as const,
        left: 100,
        top: 100,
        width: 200,
        height: 100,
        rotate: 0,
        content: '<p><span style="font-size:20px">Rounded card</span></p><p><span style="font-size:20px">Second para</span></p>',
        defaultFontName: 'Calibri',
        defaultColor: '#111111',
        fill: '#EEF2F6',
        outline: { color: '#CBD5E1', width: 2, style: 'solid' as const, radius: 10 },
        paragraphSpace: 14,
        fixedHeight: true,
      }],
    }
    const exporter = createPresentationExporter(
      { slides: [slide], theme: baseTheme, viewportSize: 1280, viewportRatio: 0.5625, title: 'RoundText' },
      { language: 'cs' },
    )
    const blob = await exporter.exportPPTX([slide], true, true)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(() => parseXml(xml)).not.toThrow()

    // Rounded text box emits prst="roundRect" with exact adj="val 10000" (NOT 50000 full pill!)
    expect(xml).toContain('<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 10000"/></a:avLst></a:prstGeom>')
    // fixedHeight emits normAutofit and NO vertOverflow="clip"
    expect(xml).toContain('<a:normAutofit/>')
    expect(xml).not.toContain('vertOverflow="clip"')
    // Paragraph 0 has NO <a:spcBef>; paragraph 1 has <a:spcBef>
    const paras = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
    expect(paras).toHaveLength(2)
    expect(paras[0][1]).not.toContain('<a:spcBef>')
    expect(paras[1][1]).toContain('<a:spcBef>')
  })

  it('inline math emits <mc:AlternateContent> with <m:oMathPara> + styled <mc:Fallback>, preserves bold/italic & bullet color, and ZERO &amp;ne;', async () => {
    installExportMocks()
    const slide = {
      id: 's-math-inline',
      elements: [{
        id: 'txt-math',
        type: 'text' as const,
        left: 80,
        top: 80,
        width: 640,
        height: 180,
        rotate: 0,
        content: '<ul style="font-size:28px;color:#9C4620"><li><span style="font-size:28px;color:#193238">Podmínka: <strong><span class="fika-math" data-latex="x \\neq k\\pi,\\; k \\in \\mathbb{Z}">x</span></strong></span></li></ul>',
        defaultFontName: 'Calibri',
        defaultColor: '#193238',
        paragraphSpace: 12,
        fixedHeight: true,
      }],
    }
    const exporter = createPresentationExporter(
      { slides: [slide], theme: baseTheme, viewportSize: 1280, viewportRatio: 0.5625, title: 'InlineMath' },
      { language: 'cs' },
    )
    const blob = await exporter.exportPPTX([slide], true, true)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(() => parseXml(xml)).not.toThrow()

    expect(xml).toContain('<mc:AlternateContent>')
    expect(xml).toContain('<mc:Choice Requires="a14"><a14:m><m:oMathPara')
    expect(xml).toContain('<mc:Fallback>')
    expect(xml).not.toContain('&amp;ne;')
    expect(xml).toContain('≠')
    expect(xml).toContain('∈')
    expect(xml).toContain('ℤ')
    // Enclosing <strong> propagated bold b="1" into OMML <a:rPr> and <mc:Fallback>
    const choiceMatch = xml.match(/<mc:Choice Requires="a14">([\s\S]*?)<\/mc:Choice>/)?.[1] ?? ''
    expect(choiceMatch).toMatch(/<a:rPr[^>]*\bb="1"/)
    const fallbackMatch = xml.match(/<mc:Fallback>([\s\S]*?)<\/mc:Fallback>/)?.[1] ?? ''
    expect(fallbackMatch).toMatch(/<a:rPr[^>]*\bb="1"/)
    expect(fallbackMatch).toContain('193238')
    // Bullet accent color preserved via <a:buClr>
    expect(xml).toContain('<a:buClr><a:srgbClr val="9C4620"/></a:buClr>')
    // Paragraph 0 has no <a:spcBef>
    const firstPara = xml.match(/<a:p>([\s\S]*?)<\/a:p>/)?.[1] ?? ''
    expect(firstPara).not.toContain('<a:spcBef>')
  })

  it('standalone latex emits slide-level <mc:AlternateContent> with <p:sp> Choice + centered aspect-fitted <p:pic> SVG Fallback, forwards rotate, and avoids Math.sqrt overflow', async () => {
    installExportMocks()
    const slide = {
      id: 's-latex',
      elements: [{
        id: 'lx-wide',
        type: 'latex' as const,
        left: 100,
        top: 200,
        width: 328,
        height: 120,
        rotate: 12,
        latex: '\\sqrt{75}=5\\sqrt{3} \\qquad \\sqrt[3]{24}=2\\sqrt[3]{3}',
        path: '',
        color: '#EFF4FA',
        strokeWidth: 2,
        viewBox: [638, 72] as [number, number],
        fixedRatio: true,
      }],
    }
    const exporter = createPresentationExporter(
      { slides: [slide], theme: baseTheme, viewportSize: 1280, viewportRatio: 0.5625, title: 'StandaloneLatex' },
      { language: 'cs' },
    )
    const blob = await exporter.exportPPTX([slide], true, true)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    expect(() => parseXml(xml)).not.toThrow()

    // Slide-level <mc:AlternateContent> wrapping <p:sp> Choice and <p:pic> Fallback
    const slideAc = xml.match(/<mc:AlternateContent><mc:Choice Requires="a14"><p:sp>([\s\S]*?)<\/p:sp><\/mc:Choice><mc:Fallback><p:pic>([\s\S]*?)<\/p:pic><\/mc:Fallback><\/mc:AlternateContent>/)
    expect(slideAc).toBeTruthy()
    const [, choiceSp, fallbackPic] = slideAc!

    // Exact paintScale = Math.min(328/638, 120/72) = 0.5141 -> 36 * 0.5141 / 1.7778 = 10.41pt -> sz="1041" (NO Math.sqrt oversize!)
    const szMatch = choiceSp.match(/<a:rPr[^>]*\bsz="(\d+)"/)
    expect(Number(szMatch?.[1])).toBeGreaterThanOrEqual(1000)
    expect(Number(szMatch?.[1])).toBeLessThanOrEqual(1100)
    // Rotation forwarded to BOTH <p:sp> Choice and <p:pic> Fallback (12° = 720000 60000ths)
    expect(choiceSp).toContain('rot="720000"')
    expect(fallbackPic).toContain('rot="720000"')

    // Fallback <p:pic> contains vector SVG blip and stays strictly within el.width × el.height, centered vertically
    expect(fallbackPic).toContain('svgBlip')
    const boxExt = fallbackPic.match(/<a:ext cx="(\d+)" cy="(\d+)"\/>/)
    expect(boxExt).toBeTruthy()
    const maxW = Math.round((328 / 128) * 914400)
    const maxH = Math.round((120 / 128) * 914400)
    expect(Number(boxExt![1])).toBeLessThanOrEqual(maxW + 10)
    expect(Number(boxExt![2])).toBeLessThan(maxH) // wide formula must NOT stretch vertically to full 120px height!

    // Verify embedded SVG preserves exact light color #EFF4FA (white on dark navy) and has viewBox
    const svgFile = Object.keys(zip.files).find(p => /^ppt\/media\/.*\.svg$/.test(p))
    expect(svgFile).toBeTruthy()
    const svgText = await zip.file(svgFile!)!.async('string')
    expect(svgText).toContain('viewBox="')
    expect(svgText.toLowerCase()).toContain('#eff4fa')
  })
})

describe('Point 2: MS-Office fonts, Caladea woff2, and chart locale formatting', () => {
  it('registers MS-Office fonts in FONT_VALUES and getFonts while keeping legacy fonts', () => {
    const expectedOffice = ['Aptos', 'Calibri', 'Cambria', 'Arial', 'Georgia', 'Times New Roman', 'Consolas']
    for (const font of expectedOffice) {
      expect(FONT_VALUES).toContain(font)
      expect(getFonts().some(opt => opt.value === font && opt.label === font)).toBe(true)
      expect(isEmbeddableFont(font)).toBe(false)
    }
    expect(isEmbeddableFont('Cambria Math')).toBe(false)
    // Legacy fonts retained
    for (const legacy of ['Lato', 'Inter', 'Montserrat', 'SourceSerif4', 'JetBrainsMono']) {
      expect(FONT_VALUES).toContain(legacy)
    }
  })

  it('normalizes space-stripped font names to canonical Office names matching embedded fontFace', async () => {
    installExportMocks()
    const { pptx, commands } = recordPptxExport()
    pptx.theme = { headFontFace: 'JetBrainsMono', bodyFontFace: 'SourceSerif4' }
    pptx.addSlide().addText('Test', { fontFace: 'OpenSans, Arial, sans-serif' })
    const families = preparePptxFontFamilies(commands)
    expect(families).toEqual(['JetBrains Mono', 'Source Serif 4', 'Open Sans'])

    const embedded = await collectEmbeddedFonts(families)
    expect(embedded.map(f => f.fontFace)).toEqual(['JetBrains Mono', 'Source Serif 4', 'Open Sans'])
  })

  it('bundles valid Caladea woff2 files for Cambria metric compatibility', async () => {
    for (const variant of ['Regular', 'Bold', 'Italic', 'BoldItalic']) {
      const file = resolve('src/assets/fonts', `Caladea-${variant}.woff2`)
      expect(existsSync(file)).toBe(true)
      const ttf = new Uint8Array(await woff2Decode(new Uint8Array(readFileSync(file))))
      expect(ttf.byteLength).toBeGreaterThan(20_000)
    }
  })

  it('formats chart numbers with decimal comma for cs/sk/pl and dot for en', () => {
    expect(usesDecimalComma('cs')).toBe(true)
    expect(usesDecimalComma('cs-CZ')).toBe(true)
    expect(usesDecimalComma('sk-SK')).toBe(true)
    expect(usesDecimalComma('pl')).toBe(true)
    expect(usesDecimalComma('en-US')).toBe(false)

    expect(formatChartNumber(0.577, 'cs-CZ')).toBe('0,577')
    expect(formatChartNumber(1.732, 'sk')).toBe('1,732')
    expect(formatChartNumber(1.732, 'pl-PL')).toBe('1,732')
    expect(formatChartNumber(0.577, 'en-US')).toBe('0.577')

    expect(pptxChartLocaleFormatCode('cs-CZ')).toBe('[$-405]General')
    expect(pptxChartLocaleFormatCode('sk')).toBe('[$-41B]General')
    expect(pptxChartLocaleFormatCode('pl-PL')).toBe('[$-415]General')
    expect(pptxChartLocaleFormatCode('en-US')).toBeUndefined()

    const opt = getChartOption({
      type: 'bar',
      data: { labels: ['30°', '60°'], legends: ['tg'], series: [[0.577, 1.732]] },
      themeColors: ['#336699'],
      locale: 'cs-CZ',
    })
    const yAxis = opt?.yAxis as { axisLabel?: { formatter?: (v: number) => string } }
    expect(typeof yAxis?.axisLabel?.formatter).toBe('function')
    expect(yAxis.axisLabel!.formatter!(0.577)).toBe('0,577')
  })
})

describe.skipIf(!hasCustomerSamples)('End-to-end PPTX export of customer sample presentations', () => {
  async function exportSample(fileName: string) {
    installExportMocks()
    const raw = JSON.parse(readFileSync(resolve(SAMPLES_DIR, fileName), 'utf8')).data
    const exporter = createPresentationExporter(
      {
        slides: raw.slides,
        theme: raw.theme,
        viewportSize: raw.viewport?.size ?? 1280,
        viewportRatio: raw.viewport?.ratio ?? 0.5625,
        viewportWidthInches: raw.viewport?.widthInches,
        title: raw.title || fileName,
      },
      {
        language: 'cs',
        mediaResolver: async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      },
    )
    const blob = await exporter.exportPPTX(raw.slides, true, true)
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const slideFiles = Object.keys(zip.files)
      .filter(p => /^ppt\/slides\/slide\d+\.xml$/.test(p))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))
    const slidesXml = await Promise.all(slideFiles.map(f => zip.file(f)!.async('string')))
    const chartFiles = Object.keys(zip.files).filter(p => /^ppt\/charts\/chart\d+\.xml$/.test(p))
    const chartsXml = await Promise.all(chartFiles.map(f => zip.file(f)!.async('string')))
    const presentationXml = await zip.file('ppt/presentation.xml')!.async('string')
    return { zip, slideFiles, slidesXml, chartsXml, presentationXml }
  }

  function assertCommonSlideInvariants(slidesXml: string[]) {
    let totalMathRuns = 0
    let totalCtrlPr = 0
    let inlineMathParaMatches = 0
    let emptyTextBoxParas = 0
    for (const xml of slidesXml) {
      // Every slide XML must be strictly well-formed
      expect(() => parseXml(xml)).not.toThrow()
      // Never leak WordprocessingML w:rPr into PowerPoint slides
      expect(xml).not.toContain('<w:rPr')
      // Never double-escape HTML5 math entities like &ne;
      expect(xml).not.toContain('&amp;ne;')
      // Never emit bare <a14:m> outside <mc:Choice Requires="a14"> or missing <m:oMathPara>
      for (const m of xml.matchAll(/<a14:m(?:\s[^>]*)?>/g)) {
        const prefix = xml.slice(Math.max(0, m.index! - 40), m.index!)
        expect(prefix).toContain('<mc:Choice Requires="a14">')
        const after = xml.slice(m.index!, m.index! + 80)
        expect(after).toContain('<m:oMathPara')
      }
      // Never suffer marginToEmu sub-1pt inch explosion (0.5625" = 514350 EMU) on text-box insets
      expect(xml).not.toMatch(/(?:lIns|tIns|rIns|bIns)="514350"/)

      // Every <m:r> must carry Cambria Math and an explicit sz
      const mathRuns = [...xml.matchAll(/<m:r(?:\s[^>]*)?>([\s\S]*?)<\/m:r>/g)]
      for (const m of mathRuns) {
        totalMathRuns++
        expect(m[1]).toContain('<a:latin typeface="Cambria Math"/>')
        expect(m[1]).toMatch(/<a:rPr[^>]*\bsz="\d+"/)
      }
      // Every <m:fPr> and <m:radPr> must have <m:ctrlPr> with Cambria Math
      for (const pr of xml.matchAll(/<m:(?:fPr|radPr)(?:\s[^>]*)?>([\s\S]*?)<\/m:(?:fPr|radPr)>/g)) {
        totalCtrlPr++
        expect(pr[1]).toContain('<m:ctrlPr>')
        expect(pr[1]).toContain('Cambria Math')
      }
      // Check every text shape for: (1) zero phantom blank <a:p> paragraphs, (2) inline math sz matches adjacent text sz
      for (const sp of xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)) {
        const body = sp[1]
        if (!body.includes('<a:t>') && !body.includes('<a14:m')) continue
        const paras = [...body.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
        for (const p of paras) {
          const inner = p[1]
          if (!inner.includes('<a:t>') && !inner.includes('<a14:m')) {
            emptyTextBoxParas++
          }
          if (inner.includes('<a:t>') && inner.includes('<a14:m')) {
            inlineMathParaMatches++
            const textSzs = new Set([...inner.matchAll(/<a:r><a:rPr[^>]*\bsz="(\d+)"/g)].map(m => m[1]))
            const mathSzs = [...inner.matchAll(/<m:r>(?:<m:rPr>[\s\S]*?<\/m:rPr>)?<a:rPr[^>]*\bsz="(\d+)"/g)].map(m => m[1])
            for (const mSz of mathSzs) {
              expect(textSzs.has(mSz)).toBe(true)
            }
          }
        }
      }
    }
    expect(totalMathRuns).toBeGreaterThan(0)
    expect(emptyTextBoxParas).toBe(0)
    return { totalMathRuns, totalCtrlPr, inlineMathParaMatches, emptyTextBoxParas }
  }

  it('exports presentation_2022db01.json cleanly with inline & standalone math sized properly', async () => {
    const { slidesXml } = await exportSample('presentation_2022db01.json')
    expect(slidesXml).toHaveLength(12)
    const stats = assertCommonSlideInvariants(slidesXml)
    expect(stats.totalMathRuns).toBeGreaterThan(30)
    expect(stats.totalCtrlPr).toBeGreaterThan(10)

    // Inline math sentence ("Podíl \frac{\sin x}{\cos x} ...") stays in ONE <a:p> (no sentence-splitting!)
    const podilSlide = slidesXml.find(xml => xml.includes('Podíl '))
    expect(podilSlide).toBeTruthy()
    const podilPara = podilSlide!.match(/<a:p>(?:(?!<\/a:p>)[\s\S])*?Podíl (?:(?!<\/a:p>)[\s\S])*?<\/a:p>/)?.[0]
    expect(podilPara).toBeTruthy()
    expect(podilPara).toContain('<a14:m')
    expect(podilPara).toContain('sz="1688"')

    // fixedHeight boxes get <a:normAutofit/> without vertOverflow="clip", and bullets preserve accent color
    expect(slidesXml.some(xml => xml.includes('<a:normAutofit/>'))).toBe(true)
    expect(slidesXml.every(xml => !xml.includes('vertOverflow="clip"'))).toBe(true)
    expect(slidesXml.some(xml => xml.includes('<a:buClr><a:srgbClr val="9C4620"/></a:buClr>'))).toBe(true)
  }, 30000)

  it('exports presentation_a4fde01f.json with correct margins, canonical JetBrains Mono, and readable standalone equations', async () => {
    const { slidesXml, presentationXml } = await exportSample('presentation_a4fde01f.json')
    expect(slidesXml).toHaveLength(11)
    assertCommonSlideInvariants(slidesXml)

    // Canonical spaced font face in both slide XML and embedded font table
    expect(slidesXml.some(xml => xml.includes('typeface="JetBrains Mono"'))).toBe(true)
    expect(slidesXml.every(xml => !xml.includes('typeface="JetBrainsMono"'))).toBe(true)
    expect(presentationXml).toContain('typeface="JetBrains Mono"')

    // Standalone wide equation (\sqrt{75}=5\sqrt{3} ...) uses exact Math.min(scaleW, scaleH) (no Math.sqrt overflow)
    // and emits slide-level <mc:AlternateContent> with <p:sp> Choice + centered aspect-fitted <p:pic> Fallback
    const sqrt75Slide = slidesXml.find(xml => xml.includes('<m:t xml:space="preserve">75</m:t>'))
    expect(sqrt75Slide).toBeTruthy()
    const sqrt75Ac = sqrt75Slide!.match(/<mc:AlternateContent><mc:Choice Requires="a14"><p:sp>(?:(?!<\/p:sp>)[\s\S])*?<m:t xml:space="preserve">75<\/m:t>(?:(?!<\/p:sp>)[\s\S])*?<\/p:sp><\/mc:Choice><mc:Fallback><p:pic>[\s\S]*?<\/p:pic><\/mc:Fallback><\/mc:AlternateContent>/)?.[0]
    expect(sqrt75Ac).toBeTruthy()
    const szMatch = sqrt75Ac!.match(/<a:rPr[^>]*\bsz="(\d+)"/)
    expect(Number(szMatch?.[1])).toBeGreaterThanOrEqual(1000)
    expect(Number(szMatch?.[1])).toBeLessThanOrEqual(1100)
    expect(sqrt75Ac).toContain('<a:normAutofit/>')

    // [1, 10, 0, 0] inset must map to tIns=12700 (1pt), rIns=71438 (5.625pt), bIns=0, lIns=0 — NOT swapped!
    const insetSlide = slidesXml.find(xml => xml.includes('tIns="12700"') && xml.includes('rIns="71438"'))
    expect(insetSlide).toBeTruthy()
    expect(insetSlide).toMatch(/lIns="0" tIns="12700" rIns="71438" bIns="0"/)
  }, 30000)

  it('exports presentation_631c7966.json with zero phantom blank bullet paragraphs, soft <a:br/>, inline math kept inline, and Czech chart format', async () => {
    const { slidesXml, chartsXml } = await exportSample('presentation_631c7966.json')
    expect(slidesXml).toHaveLength(12)
    assertCommonSlideInvariants(slidesXml)

    // Bullet list with `<ul>\n<li>...</li>\n<li>...</li>\n</ul>` ("Poloměr je vždy 1.") must have ZERO empty <a:p> paragraphs
    const radiusSlide = slidesXml.find(xml => xml.includes('Poloměr je vždy '))
    expect(radiusSlide).toBeTruthy()
    const radiusShape = radiusSlide!.match(/<p:sp>(?:(?!<\/p:sp>)[\s\S])*?Poloměr je vždy (?:(?!<\/p:sp>)[\s\S])*?<\/p:sp>/)?.[0]
    expect(radiusShape).toBeTruthy()
    const radiusParas = [...radiusShape!.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
    expect(radiusParas.length).toBeGreaterThanOrEqual(2)
    for (const p of radiusParas) {
      // Every paragraph in the list must contain real text or math (no phantom empty <a:p> from `\n`)
      expect(p[1]).toMatch(/<a:t>|<a14:m/)
    }

    // Inline <br> in `Bod P na kružnici...<br>\nPřímka ...` must emit soft `<a:br/>` inside ONE <a:p>
    const brSlide = slidesXml.find(xml => xml.includes('Přímka '))
    expect(brSlide).toBeTruthy()
    const brPara = brSlide!.match(/<a:p>(?:(?!<\/a:p>)[\s\S])*?Bod (?:(?!<\/a:p>)[\s\S])*?Přímka (?:(?!<\/a:p>)[\s\S])*?<\/a:p>/)?.[0]
    expect(brPara).toBeTruthy()
    expect(brPara).toContain('<a:br/>')
    expect(brPara).toContain('<a14:m')

    // Chart XML carries Czech decimal formatCode `[$-405]General`
    expect(chartsXml).toHaveLength(1)
    expect(chartsXml[0]).toContain('formatCode="[$-405]General"')
  }, 30000)
})

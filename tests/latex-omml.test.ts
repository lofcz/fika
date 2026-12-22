import { beforeAll, describe, expect, it, rs } from '@rstest/core'
import JSZip from 'jszip'
import pptxgen from 'pptxgenjs-plus'
import { convertLatexToMathMl } from 'mathlive'
import {
  applyOmmlRunStyle,
  latexToOmml,
  prepareLatexToOmml,
  stripXmlIllegalChars,
  tryLatexToOmmlSync,
  validateOmmlFragment,
} from '../src/utils/latexToOmml'
import { buildOmmlFallbackRuns } from '../src/utils/ommlFallbackRuns'
import { tableCellExportText } from '../src/utils/tableExport'

rs.mock('@/utils/math', () => ({
  ensureMathliveReady: async () => {},
  convertLatexToMathMlSync: (latex: string) => convertLatexToMathMl(latex),
}))

beforeAll(() => prepareLatexToOmml())

describe('OMML export sanitation', () => {
  it('drops characters XML 1.0 forbids but keeps tab / newline / text', () => {
    expect(stripXmlIllegalChars('\u0005ext{nA}')).toBe('ext{nA}')
    expect(stripXmlIllegalChars('a\u0000b\u001fc\uFFFEd')).toBe('abcd')
    expect(stripXmlIllegalChars('x\ty\nz\r')).toBe('x\ty\nz\r')
    expect(stripXmlIllegalChars('π ≠ 😀')).toBe('π ≠ 😀')
    expect(stripXmlIllegalChars('lone\uD83Dsurrogate')).toBe('lonesurrogate')
  })

  it('validates OMML the same way pptxgenjs does', () => {
    expect(validateOmmlFragment('<m:oMath><m:r><m:t>a&lt;b</m:t></m:r></m:oMath>')).toBeNull()
    expect(validateOmmlFragment('<m:oMath><m:r><m:t>\u0005</m:t></m:r></m:oMath>')).toMatch(/character/i)
    expect(validateOmmlFragment('<m:oMath><m:r><m:t>a<b</m:t></m:r></m:oMath>')).not.toBeNull()
  })
})

describe('LaTeX to OMML', () => {
  it('emits real Unicode (never double-escaped &amp;ne;) in OMML from MathLive', async () => {
    const formulas = [
      String.raw`x \neq k\pi`,
      String.raw`\cos\alpha \ne 0`,
      String.raw`x \neq \frac{\pi}{2} + k\pi,\; k \in \mathbb{Z}`,
      String.raw`a \leq b \geq c`,
      String.raw`x \in \mathbb{R} \setminus \{k\pi\}`,
      String.raw`\operatorname{tg}\frac{\pi}{2}\ \text{neexistuje}`,
      String.raw`\text{A < B & C > D}`,
    ]
    for (const formula of formulas) {
      const omml = await latexToOmml(formula)
      expect(validateOmmlFragment(omml)).toBeNull()
      expect(omml).not.toMatch(/&amp;(?:ne|le|ge|nbsp|minus|middot|times|pi|infin|isin|notin|Ropf|Zopf|Nopf|Qopf|setmn);/)
    }

    const neqOmml = tryLatexToOmmlSync(String.raw`x \neq k\pi`)!
    expect(neqOmml).toContain('≠')
    expect(neqOmml).toContain('π')
    expect(neqOmml).not.toContain('&amp;ne;')

    const setOmml = tryLatexToOmmlSync(String.raw`x \in \mathbb{R} \setminus \{k\pi\}`)!
    expect(setOmml).toContain('∈')
    expect(setOmml).toContain('ℝ')
    expect(setOmml).toContain('∖')

    const relOmml = tryLatexToOmmlSync(String.raw`a \leq b \geq c`)!
    expect(relOmml).toContain('≤')
    expect(relOmml).toContain('≥')
  })

  it('keeps the decimal comma, text spaces, letter styles and growing brackets', () => {
    expect(tryLatexToOmmlSync('3{,}14')).toContain('>3,14</m:t>')
    expect(tryLatexToOmmlSync(String.raw`\text{obsah je }S`)).toContain('<m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">obsah je </m:t>')
    expect(tryLatexToOmmlSync(String.raw`\mathrm{d}x`)).toContain('<m:sty m:val="p"/></m:rPr><m:t xml:space="preserve">d</m:t>')
    expect(tryLatexToOmmlSync(String.raw`\left(\frac{a}{b}\right)`)).toMatch(/<m:d><m:dPr><m:begChr m:val="\("\/><m:endChr m:val="\)"\/><\/m:dPr><m:e><m:f>/)
    expect(tryLatexToOmmlSync(String.raw`\begin{cases}x=1\\y=22\end{cases}`)).toContain('<m:mcJc m:val="left"/>')
    expect(tryLatexToOmmlSync(String.raw`\binom{n}{k}`)).toContain('<m:type m:val="noBar"/>')
    // The bar is over the letter, with no empty script in it
    expect(tryLatexToOmmlSync(String.raw`\overline{AB}`)).toMatch(/<m:bar><m:barPr><m:pos m:val="top"\/><\/m:barPr><m:e><m:r>.*AB<\/m:t><\/m:r><\/m:e><\/m:bar>/)
  })

  it('writes the lines of a formula as one equation array', () => {
    const omml = tryLatexToOmmlSync(String.raw`a=1\\b=2`)!
    expect(validateOmmlFragment(omml)).toBeNull()
    expect(omml.match(/<m:oMath[ >]/g)).toHaveLength(1)
    expect(omml.match(/<m:e>/g)).toHaveLength(2)
    expect(omml).toContain('<m:eqArr>')
  })
})

describe('applyOmmlRunStyle', () => {
  it('propagates bold/italic, preserves run-level b/i overrides, and stamps Cambria Math + fill on m:r and m:ctrlPr', () => {
    const raw = tryLatexToOmmlSync(String.raw`\frac{\mathbf{v}}{2} + x^2`)!
    const styled = applyOmmlRunStyle(raw, {
      color: '#9E4821',
      fontSizePt: 20,
      lang: 'cs-CZ',
    })
    expect(validateOmmlFragment(styled)).toBeNull()
    expect(styled).toContain('<a:solidFill><a:srgbClr val="9E4821"/></a:solidFill>')
    expect(styled).toContain('sz="2000"')
    expect(styled).toContain('lang="cs-CZ"')
    expect(styled).toContain('<a:latin typeface="Cambria Math"/><a:ea typeface="Cambria Math"/><a:cs typeface="Cambria Math"/>')
    // Run-level bold from \mathbf{v} (<w:b/>) is preserved on its <a:rPr>
    expect(styled).toMatch(/<a:rPr[^>]*\bb="1"[^>]*>[\s\S]*?<\/a:rPr><m:t[^>]*>v<\/m:t>/)
    // Container <m:fPr> and <m:sSupPr> carry styled <m:ctrlPr><a:rPr>
    expect(styled).toMatch(/<m:fPr>[\s\S]*?<m:ctrlPr><a:rPr[^>]*sz="2000"[^>]*><a:solidFill><a:srgbClr val="9E4821"\/><\/a:solidFill>/)
    expect(styled).toMatch(/<m:sSupPr>[\s\S]*?<m:ctrlPr><a:rPr[^>]*sz="2000"/)

    // Enclosing <strong>/<em> styling propagates onto every run
    const boldItalic = applyOmmlRunStyle(tryLatexToOmmlSync('x + 1')!, {
      color: '#FFFFFF',
      fontSizePt: 24,
      bold: true,
      italic: true,
      lang: 'en-US',
    })
    expect(boldItalic).toMatch(/<a:rPr[^>]*lang="en-US"[^>]*sz="2400"[^>]*b="1"[^>]*i="1"/)
    expect(boldItalic).toContain('<a:srgbClr val="FFFFFF"/>')

    // Existing <a:rPr b="1" i="1"/> override is preserved when re-styled without bold/italic
    const reStyled = applyOmmlRunStyle(
      '<m:oMath><m:r><a:rPr b="1" i="1" dirty="0"/><m:t>k</m:t></m:r></m:oMath>',
      { color: '#112233', fontSizePt: 16 },
    )
    expect(reStyled).toMatch(/<a:rPr[^>]*sz="1600"[^>]*b="1"[^>]*i="1"/)
    expect(reStyled).toContain('<a:srgbClr val="112233"/>')
  })

  it('keeps the color of a part of the formula, its signs included', () => {
    const styled = applyOmmlRunStyle(tryLatexToOmmlSync(String.raw`\textcolor{#C00000}{\frac{a}{b}}+\frac{c}{\textcolor{#0000FF}{d}}`)!, { color: '#193238' })
    expect(validateOmmlFragment(styled)).toBeNull()
    expect(styled).not.toContain('<w:')
    const colorBefore = (text: string) => styled.slice(0, styled.indexOf(`>${text}</m:t>`)).match(/srgbClr val="(\w+)"/g)!.pop()
    expect(colorBefore('a')).toContain('C00000')
    expect(colorBefore('b')).toContain('C00000')
    expect(colorBefore('+')).toContain('193238')
    expect(colorBefore('c')).toContain('193238')
    expect(colorBefore('d')).toContain('0000FF')
    const bars = [...styled.matchAll(/<m:fPr>.*?srgbClr val="(\w+)".*?<\/m:fPr>/g)].map(match => match[1])
    expect(bars).toEqual(['C00000', '193238'])
  })

  it('gives every structure properties to draw its signs with', () => {
    const styled = applyOmmlRunStyle(tryLatexToOmmlSync(String.raw`\frac{a}{b}+x^2+\sqrt[3]{y}+\left(z\right)`)!, { fontSizePt: 20 })
    for (const name of ['f', 'sSup', 'rad', 'd']) {
      expect(styled).toMatch(new RegExp(`<m:${name}><m:${name}Pr>.*?<m:ctrlPr><a:rPr sz="2000"`))
    }
  })
})

describe('buildOmmlFallbackRuns', () => {
  const joinText = (runs: ReturnType<typeof buildOmmlFallbackRuns>) => runs.map(r => r.text).join('').replace(/\u00A0/g, ' ')

  it('formats fractions, operators, and variables from 2022db01 cleanly', () => {
    const style = { color: '#2B3445', fontSize: 18, bold: false, lang: 'cs-CZ' }

    const fracRuns = buildOmmlFallbackRuns(String.raw`\frac{\sin x}{\cos x}`, style)
    expect(joinText(fracRuns)).toBe('sin x / cos x')
    expect(fracRuns.find(r => r.text.includes('sin'))?.options.italic).toBe(false)
    expect(fracRuns.find(r => r.text === 'x')?.options.italic).toBe(true)
    expect(fracRuns.find(r => r.text.includes('cos'))?.options.italic).toBe(false)
    // Run-boundary spaces use NBSP so LibreOffice Impress never trims spaces around operators/relations
    expect(fracRuns[0].text).toBe('sin\u00A0')
    expect(fracRuns[2].text).toBe('\u00A0/ cos\u00A0')
    for (const run of fracRuns) {
      expect(run.options.fontFace).toBe('Cambria')
      expect(run.options.color).toBe('2B3445')
      expect(run.options.fontSize).toBe(18)
      expect(run.options.lang).toBe('cs-CZ')
    }

    const domainRuns = buildOmmlFallbackRuns(String.raw`x \neq \frac{\pi}{2} + k\pi,\; k \in \mathbb{Z}`, style)
    expect(joinText(domainRuns)).toBe('x ≠ π/2 + kπ, k ∈ ℤ')
    expect(domainRuns[0]).toMatchObject({ text: 'x', options: { italic: true, fontFace: 'Cambria' } })
    expect(domainRuns[1].text.startsWith('\u00A0≠')).toBe(true)
    expect(domainRuns.some(r => r.text.includes('≠') && r.options.italic === false)).toBe(true)
    expect(domainRuns.some(r => r.text === '\u00A0∈\u00A0' && r.options.italic === false)).toBe(true)
    expect(domainRuns.some(r => r.text === 'ℤ' && r.options.italic === false)).toBe(true)

    const cotgRuns = buildOmmlFallbackRuns(String.raw`\operatorname{cotg} x`, { color: '#9E4821', fontSize: 28, bold: true })
    expect(joinText(cotgRuns)).toBe('cotg x')
    expect(cotgRuns[0]).toMatchObject({
      text: 'cotg\u00A0',
      options: { italic: false, bold: true, color: '9E4821', fontSize: 28, fontFace: 'Cambria' },
    })
    expect(cotgRuns[1]).toMatchObject({
      text: 'x',
      options: { italic: true, bold: true, color: '9E4821', fontSize: 28, fontFace: 'Cambria' },
    })

    const intervalRuns = buildOmmlFallbackRuns(String.raw`x \in \langle 0;\,2\pi)`, style)
    expect(joinText(intervalRuns)).toBe('x ∈ ⟨0; 2π)')
  })

  it('emits real superscript and subscript runs without dropping scripts', () => {
    const runs = buildOmmlFallbackRuns('x^2 + y_1', { color: '#111111', fontSize: 16 })
    expect(joinText(runs)).toBe('x2 + y1')
    expect(runs).toEqual([
      expect.objectContaining({ text: 'x', options: expect.objectContaining({ italic: true, fontFace: 'Cambria' }) }),
      expect.objectContaining({ text: '2', options: expect.objectContaining({ italic: false, superscript: true }) }),
      expect.objectContaining({ text: '\u00A0+\u00A0', options: expect.objectContaining({ italic: false }) }),
      expect.objectContaining({ text: 'y', options: expect.objectContaining({ italic: true }) }),
      expect.objectContaining({ text: '1', options: expect.objectContaining({ italic: false, subscript: true }) }),
    ])

    const compoundSub = buildOmmlFallbackRuns('a_{n+1}', { fontSize: 16 })
    expect(joinText(compoundSub)).toBe('an+1')
    expect(compoundSub[0]).toMatchObject({ text: 'a', options: { italic: true } })
    expect(compoundSub[1]).toMatchObject({ text: 'n', options: { italic: true, subscript: true } })
    expect(compoundSub[2]).toMatchObject({ text: '+1', options: { italic: false, subscript: true } })
  })

  it('formats radicals, nth roots, Czech decimals, degrees, and coordinates from a4fde01f & 631c7966', () => {
    const radRuns = buildOmmlFallbackRuns(String.raw`\sqrt{75} = 5\sqrt{3}`, { color: '#FFFFFF', fontSize: 20 })
    expect(joinText(radRuns)).toBe('√75 = 5√3')
    expect(radRuns.every(r => r.options.color === 'FFFFFF' && r.options.fontFace === 'Cambria')).toBe(true)

    const nthRootRuns = buildOmmlFallbackRuns(String.raw`\sqrt[3]{24} = 2\sqrt[3]{3}`, { fontSize: 18 })
    expect(nthRootRuns[0]).toMatchObject({ text: '3', options: { superscript: true, italic: false } })
    expect(nthRootRuns.some(r => r.text.includes('√24 = 2'))).toBe(true)
    expect(nthRootRuns.filter(r => r.options.superscript)).toHaveLength(2)

    const compoundRad = buildOmmlFallbackRuns(String.raw`\sqrt{a \cdot b} = \sqrt{a} \cdot \sqrt{b}`, {})
    expect(joinText(compoundRad)).toBe('√(a · b) = √a · √b')

    const pointRuns = buildOmmlFallbackRuns(String.raw`P = (\cos\alpha, \sin\alpha)`, { fontSize: 18 })
    expect(joinText(pointRuns)).toBe('P = (cos α, sin α)')
    expect(pointRuns[0]).toMatchObject({ text: 'P', options: { italic: true } })

    const approxRuns = buildOmmlFallbackRuns(String.raw`\operatorname{cotg}30^\circ=\sqrt3\approx1{,}732`, {})
    expect(joinText(approxRuns)).toBe('cotg 30° = √3 ≈ 1,732')
    expect(approxRuns.every(r => !r.options.superscript)).toBe(true)

    const sumFrac = buildOmmlFallbackRuns(String.raw`\frac{a+b}{c-d}`, {})
    expect(joinText(sumFrac)).toBe('(a + b)/(c − d)')

    const setDef = buildOmmlFallbackRuns(String.raw`D(\operatorname{tg})=\mathbb R\setminus\{90^\circ+k\cdot180^\circ\}`, {})
    expect(joinText(setDef)).toBe('D(tg) = ℝ \\ {90° + k · 180°}')

    // Slide 11 domain formula: blackboard-bold ℝ/ℤ stay isolated from `{π/2` and `\setminus` uses ASCII `\`
    const slide11Domain = buildOmmlFallbackRuns(
      String.raw`\mathbb{R} \setminus \left\{\frac{\pi}{2}+k\pi;\ k \in \mathbb{Z}\right\}`,
      { color: '#1F2933', fontSize: 16 },
    )
    expect(joinText(slide11Domain)).toBe('ℝ \\ {π/2 + kπ; k ∈ ℤ}')
    expect(slide11Domain[0]).toMatchObject({ text: 'ℝ', options: { italic: false, fontFace: 'Cambria' } })
    expect(slide11Domain[1].text).toBe('\u00A0\\ {π/2 +\u00A0')
    expect(slide11Domain.some(r => r.text === 'ℤ')).toBe(true)
  })

  it('reads the LaTeX of imported equations', () => {
    const text = (latex: string) => joinText(buildOmmlFallbackRuns(latex, {}))
    expect(text(String.raw`\left(\genfrac{}{}{0pt}{}{n}{k}\right)`)).toBe('(n; k)')
    expect(text(String.raw`\begin{array}{lr}a&b\end{array}`)).toBe('a b')
    expect(text(String.raw`\overrightarrow{v}`)).toBe('v\u20D7')
    expect(text(String.raw`\check{c}`)).toBe('c\u030C')
    expect(text(String.raw`A\xrightarrow{t}B`)).toBe('A→tB')
    // The parts of a colored numerator still need parentheses
    const colored = buildOmmlFallbackRuns(String.raw`\frac{\textcolor{#C00000}{x+1}}{2}`, { color: '#193238' })
    expect(joinText(colored)).toBe('(x + 1)/2')
    expect(colored.find(run => run.text.includes('x'))?.options.color).toBe('C00000')
    expect(colored.find(run => run.text.includes('2'))?.options.color).toBe('193238')
  })

  it('attaches styled ommlFallback to exported table cells for Impress compatibility', async () => {
    const pptx = new pptxgen()
    const cellRuns = tableCellExportText(String.raw`$\sqrt{75}$ a $x \neq k\pi$`, {
      color: '#F1F5F9',
      fontSizePt: 16,
      lang: 'cs-CZ',
    })
    pptx.addSlide().addTable([[{ text: cellRuns }]], { x: 0.5, y: 0.5, w: 6, h: 1.5 })
    const zip = await JSZip.loadAsync(await pptx.write({ outputType: 'nodebuffer' }))
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string')
    const table = xml.match(/<a:tbl>[\s\S]*?<\/a:tbl>/)![0]
    expect(table).toContain('<mc:AlternateContent>')
    expect(table).toContain('<mc:Choice Requires="a14"><a14:m><m:oMathPara')
    expect(table).toContain('<mc:Fallback>')
    expect(table).toContain('√75')
    expect(table).toContain('\u00A0≠\u00A0')
    expect(table).not.toContain('&amp;ne;')
    expect(table).toContain('typeface="Cambria Math"')
    expect(table).toContain('typeface="Cambria"')
  })
})

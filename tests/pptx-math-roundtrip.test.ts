import { beforeAll, describe, expect, it, rs } from '@rstest/core'
import { convertLatexToMathMl } from 'mathlive'
import PptxGen from 'pptxgenjs-plus'
import { parse } from 'pptxtojson/dist/index.js'
import { applyOmmlRunStyle, prepareLatexToOmml, tryLatexToOmmlSync } from '../src/utils/latexToOmml'

rs.mock('@/utils/math', () => ({
  ensureMathliveReady: async () => {},
  convertLatexToMathMlSync: (latex: string) => convertLatexToMathMl(latex),
}))

beforeAll(() => prepareLatexToOmml())

const COLOR = '193238'

/** The LaTeX and style of each equation after a PPTX export and import. */
async function roundTrip(formulas: string[]) {
  const deck = new PptxGen()
  const slide = deck.addSlide()
  for (const [index, latex] of formulas.entries()) {
    const omml = applyOmmlRunStyle(tryLatexToOmmlSync(latex)!, { color: `#${COLOR}`, fontSizePt: 20 })
    slide.addText([{ text: `${index}: `, options: { color: COLOR } }, { text: '', options: { omml } }] as never, { x: 0.5, y: 0.2 * index, w: 9, h: 0.2 })
  }
  const json = await parse(await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer, { imageMode: 'none' } as never)
  return json.slides[0].elements.map(element => {
    const match = /<span class="omml-math" data-latex="([^"]*)" style="([^"]*)"/.exec((element as { content?: string }).content ?? '')!
    return { latex: match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), style: match[2] }
  })
}

describe('equations through a PPTX', () => {
  // [formula, what comes back when it is written another way]
  const cases: [string, string?][] = [
    [String.raw`\frac{a}{b}`],
    [String.raw`\sqrt{2}+\sqrt[3]{x+1}`],
    [String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`],
    [String.raw`\begin{cases}x+y=1\\x-y=2\end{cases}`],
    [String.raw`\binom{n}{k}`],
    [String.raw`\begin{array}{lr}a&b\\c&d\end{array}`],
    [String.raw`\hat{a}+\bar{x}+\vec{v}+\check{c}+\mathring{A}+\ddot{y}`],
    [String.raw`\overline{AB}+\underline{x}+\overrightarrow{AB}+\widehat{ABC}`],
    [String.raw`\overbrace{a+b}^{n}`],
    [String.raw`\sum_{i=1}^{n}i^{2}`],
    [String.raw`3{,}14`],
    [String.raw`x\in \mathbb{R}`],
    [String.raw`5\,\mathrm{cm}`],
    [String.raw`S=12\text{ cm}^{2}`],
    [String.raw`\mathbf{v}+\boldsymbol{w}`],
    [String.raw`\varepsilon +\epsilon +\varphi +\phi`],
    [String.raw`f(x)`],
    [String.raw`\textcolor{#C00000}{x}+y`],
    [String.raw`\frac{\textcolor{#C00000}{a}}{b}`],
    [String.raw`\ce{H2O}`, String.raw`\mathrm{H}_{2}\mathrm{O}`],
  ]

  it('come back as they were written', async () => {
    const result = await roundTrip(cases.map(([latex]) => latex))
    expect(result.map(item => item.latex)).toEqual(cases.map(([latex, other]) => other ?? latex))
    // The color of the formula stays on the equation, out of its LaTeX
    for (const { style } of result) expect(style).toContain(`color: #${COLOR};`)
  })

  it('stay the same on a second trip', async () => {
    const first = (await roundTrip([
      String.raw`\lim_{x\to 0}\frac{\sin x}{x}=1`,
      String.raw`\left[\begin{array}{lr}a&b\\c&d\end{array}\right]`,
      String.raw`\cos^2 x+3{,}5\ \text{Kč}`,
      String.raw`A\xrightarrow{t}B`,
      String.raw`\left|x\right|<3`,
    ])).map(item => item.latex)
    expect((await roundTrip(first)).map(item => item.latex)).toEqual(first)
  })
})

import { describe, expect, it, rs } from '@rstest/core'
import * as actualMath from '@/utils/math' with { rstest: 'importActual' }

rs.mock('@/utils/math', () => ({
  ...actualMath,
  ensureMathliveReady: async () => {},
  texmathEngine: {
    renderToString: (value: string, options?: { displayMode?: boolean }) => `<span class="fika-math" data-latex="${value}"${options?.displayMode ? ' data-display="true"' : ''}></span>`,
  },
}))
import { applyTextRunStyle, extractDominantTextRunStyle, htmlToMarkdown, markdownToHtml } from '@/utils/markdown'

/** The slide engine's HTML for a sources list: accent markers on the list, ink text in the runs. */
const SOURCES_HTML = '<ul style="font-size:26px;color:#B45225;list-style-position:outside;padding-left:1.1em;margin:0">'
  + '<li><span style="font-size:26px;color:#2B2B33;font-family:OpenSans, sans-serif"><a href="https://cs.wikipedia.org/wiki/T%C5%99icetilet%C3%A1_v%C3%A1lka" target="_blank" rel="noopener noreferrer">Třicetiletá válka – Wikipedie</a></span></li>'
  + '<li><span style="font-size:26px;color:#2B2B33;font-family:OpenSans, sans-serif">Dějepis 8, učebnice Fraus</span></li></ul>'

const roundTrip = async (markdown: string) => htmlToMarkdown(applyTextRunStyle(await markdownToHtml(markdown), { fontSize: 24, color: '#111111' })).markdown

describe('htmlToMarkdown', () => {
  it('reads a sources list as Markdown links and the text colour, not the marker colour', () => {
    expect(htmlToMarkdown(SOURCES_HTML).markdown).toBe('- [Třicetiletá válka – Wikipedie](https://cs.wikipedia.org/wiki/T%C5%99icetilet%C3%A1_v%C3%A1lka)\n- Dějepis 8, učebnice Fraus')
    const style = extractDominantTextRunStyle(SOURCES_HTML)
    expect(style.color).toBe('#2B2B33')
    expect(style.markerColor).toBe('#B45225')
  })

  it('writes back what it read: same HTML after text.setMarkdown with the read style', async () => {
    const markdown = htmlToMarkdown(SOURCES_HTML).markdown + '\n- Dějiny zemí Koruny české, Paseka'
    const style = extractDominantTextRunStyle(SOURCES_HTML)
    const html = applyTextRunStyle(await markdownToHtml(markdown), { color: style.color, fontSize: style.fontSize, fontName: style.fontName, markerColor: style.markerColor })
    expect(html).toContain('href="https://cs.wikipedia.org/wiki/T%C5%99icetilet%C3%A1_v%C3%A1lka"')
    expect(html).toContain('<ul style="font-size:26px;color:#B45225')
    expect(htmlToMarkdown(html).markdown).toBe(markdown)
    expect(extractDominantTextRunStyle(html).color).toBe('#2B2B33')
  })

  it.each([
    '- **Příčina:** spor o víru\n- Druhá položka s *důrazem*',
    '1. první\n2. druhý\n   - vnořený',
    'První odstavec\n\nDruhý odstavec',
    'řádek\nzalomený',
    'Viz https://example.cz/a_b?x=1',
    '[odkaz se závorkou](<https://example.cz/a_(b)>)',
    '# Nadpis',
    '~~staré~~ nové',
    'Vzorec `x*y` v kódu',
    '5\\. místo a 3) bod',
    '\\- není odrážka',
    'a_b a \\_zvýraznění\\_ a 2 \\* 3',
    'Cena 5 \\$ a 6 \\$',
    '[**Tučný** odkaz](https://example.cz) a text',
  ])('round-trips %s', async (markdown) => {
    expect(await roundTrip(markdown)).toBe(markdown)
  })

  it('round-trips inline math', async () => {
    expect(await roundTrip('Plocha je $a^2$ jednotek')).toBe('Plocha je $a^2$ jednotek')
  })

  it('keeps plain text plain and drops a whole-box bold run', () => {
    expect(htmlToMarkdown('<p><span style="color:#111">Jen text</span></p>').markdown).toBe('Jen text')
    expect(htmlToMarkdown('<p><strong><span style="font-size:40px">Zdroje</span></strong></p>').markdown).toBe('Zdroje')
    expect(htmlToMarkdown('<p style="font-weight:700">Nadpis</p>').markdown).toBe('Nadpis')
  })

  it('cuts by visible text and never inside a link destination', () => {
    const read = htmlToMarkdown(SOURCES_HTML, { maxTextLength: 10 })
    expect(read.truncated).toBe(true)
    expect(read.textLength).toBe('Třicetiletá válka – Wikipedie'.length + 'Dějepis 8, učebnice Fraus'.length)
    expect(read.markdown).toBe('- [Třicetilet](https://cs.wikipedia.org/wiki/T%C5%99icetilet%C3%A1_v%C3%A1lka)')
    expect(htmlToMarkdown(SOURCES_HTML, { maxTextLength: 1000 }).truncated).toBe(false)
  })
})

/**
 * Text-fit E2E: CSS zoom shrink-to-fit against real Chromium layout, plus the
 * running editor (synthetic boxes and the Rizika PPTX when present).
 *
 *   node scripts/e2e-text-fit.mjs
 *
 * Starts `npm run dev` on :5173 if it is not already up.
 */
import { ensureDevServer } from './lib/dev-server.mjs'
import { chromium } from 'playwright'
import { RIZIKA_PPTX } from '../tests/fixtures/paths.mjs'

const SAMPLE = RIZIKA_PPTX
const CLIP_TOL = 1.5
const JUMP_TOL = 2

const failures = []
function assert(condition, message) {
  if (!condition) {
    failures.push(message)
    throw new Error(message)
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

const LIST_CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, 'Segoe UI', sans-serif; }
  .box {
    position: relative;
    overflow: hidden;
    line-height: 0.86;
    letter-spacing: 0;
    --paragraphSpace: 13px;
  }
  .host { width: 100%; min-width: 0; }
  .ProseMirror {
    outline: 0;
    font-size: 37px;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  ul {
    margin: 0;
    list-style-position: outside;
    padding-inline-start: 24px;
  }
  li {
    margin: 0;
    padding-inline-start: 0.4em;
  }
  li + li { margin-top: var(--paragraphSpace); }
`

const OBS_AH_ITEMS = [
  'ToList() - Hladovy zacatecnik + AsNoTracking',
  'Prilis mnoho parametru v selektu',
  'N+1 - loading FK relationship',
  'N+1 zanoreny',
  'Bulk insert (kdy volat SaveChanges() + AutoDetectChangesEnabled)',
  'Bulk update/delete',
  'Filtrovani - make query as simple as possible',
  'MARS',
  'Enlist',
  'Indexes, bad parametr sniffing and execution plans, skip/take lambda (too long to fit one line)',
]

function listHtml(items, fontPx = 37) {
  const lis = items.map(text =>
    `<li><p><span style="font-size: ${fontPx}px; font-family: Arial;">${text}</span></p></li>`
  ).join('')
  return `<ul style="padding-inline-start: 24px; font-size: ${fontPx}px;">${lis}</ul>`
}

function boxHtml({ width, height, padding, html }) {
  return `<!DOCTYPE html><html><head><style>${LIST_CSS}
    .box { width: ${width}px; height: ${height}px; padding: ${padding}px; }
  </style></head><body>
    <div class="box" data-fit-box>
      <div class="host" data-text-fit-host>
        <div class="ProseMirror ProseMirror-static">${html}</div>
      </div>
    </div>
  </body></html>`
}

function injectFitFns() {
  return `
    window.__fitScaleFromContentHeight = function(contentHeight, innerHeight, options) {
      var minScale = (options && options.minScale) || 0.2
      if (!(contentHeight > 0) || !(innerHeight > 0)) return 1
      if (contentHeight <= innerHeight) return 1
      return Math.round(Math.max(minScale, innerHeight / contentHeight) * 10000) / 10000
    }
    window.__measureUnzoomedScrollHeight = function(host, innerWidth) {
      var content = host.querySelector('.ProseMirror, .ProseMirror-static, .prosemirror-editor')
      var target = content || host
      var prevZoom = host.style.zoom
      var prevWidth = host.style.width
      host.style.zoom = '1'
      host.style.width = Math.max(1, innerWidth) + 'px'
      var height = Math.max(target.scrollHeight, target.offsetHeight)
      host.style.zoom = prevZoom
      host.style.width = prevWidth
      return height
    }
  `
}

async function applyDomFit(page, innerWidth, innerHeight) {
  return page.evaluate(({ innerWidth, innerHeight }) => {
    const host = document.querySelector('[data-text-fit-host]')
    const height = window.__measureUnzoomedScrollHeight(host, innerWidth)
    const scale = window.__fitScaleFromContentHeight(height, innerHeight)
    host.style.zoom = scale < 1 ? String(scale) : '1'
    return { height, scale, innerHeight }
  }, { innerWidth, innerHeight })
}

async function clipMetrics(page) {
  return page.evaluate(() => {
    const box = document.querySelector('[data-fit-box]')
    const last = box.querySelector('li:last-child, p:last-child')
    const first = box.querySelector('li:first-child, p:first-child')
    const boxRect = box.getBoundingClientRect()
    const lastRect = last.getBoundingClientRect()
    const firstRect = first.getBoundingClientRect()
    const host = document.querySelector('[data-text-fit-host]')
    return {
      clipBottom: lastRect.bottom - boxRect.bottom,
      clipTop: boxRect.top - lastRect.top,
      firstTop: firstRect.top,
      lastTop: lastRect.top,
      lastBottom: lastRect.bottom,
      lastHeight: lastRect.height,
      boxBottom: boxRect.bottom,
      zoom: host.style.zoom || '1',
      lastText: (last.textContent || '').trim().slice(0, 80),
    }
  })
}

async function runIsolated(browser) {
  const page = await browser.newPage()

  const load = async html => {
    await page.setContent(html)
    await page.addScriptTag({ content: injectFitFns() })
  }

  const pad = 8
  const width = 640
  const height = 280
  await load(boxHtml({
    width,
    height,
    padding: pad,
    html: listHtml(OBS_AH_ITEMS),
  }))
  const innerW = width - pad * 2
  const innerH = height - pad * 2
  const fit = await applyDomFit(page, innerW, innerH)
  assert(fit.scale < 1, `isolated overflow must shrink, scale=${fit.scale} height=${fit.height} inner=${fit.innerHeight}`)
  assert(fit.height * fit.scale <= innerH + 0.5, `isolated scaled height must fit (${fit.height}*${fit.scale} vs ${innerH})`)
  const overflowMetrics = await clipMetrics(page)
  assert(overflowMetrics.clipBottom <= CLIP_TOL, `isolated overflow last line clipped by ${overflowMetrics.clipBottom.toFixed(2)}px: ${overflowMetrics.lastText}`)
  assert(overflowMetrics.lastHeight > 8, 'isolated last line has a real glyph box')
  const beforeClick = overflowMetrics.lastTop
  await page.click('[data-fit-box]')
  await sleep(80)
  const afterClick = await clipMetrics(page)
  assert(Math.abs(afterClick.lastTop - beforeClick) <= JUMP_TOL, `isolated click jumped ${Math.abs(afterClick.lastTop - beforeClick).toFixed(2)}px`)
  assert(afterClick.zoom === overflowMetrics.zoom, `isolated click changed zoom ${overflowMetrics.zoom} → ${afterClick.zoom}`)

  await load(boxHtml({
    width: 640,
    height: 500,
    padding: pad,
    html: listHtml(['MARS', 'Enlist'], 28),
  }))
  const shortFit = await applyDomFit(page, 640 - pad * 2, 500 - pad * 2)
  assert(shortFit.scale === 1, `short content must stay 100%, got ${shortFit.scale}`)
  const shortMetrics = await clipMetrics(page)
  assert(shortMetrics.clipBottom <= CLIP_TOL, `short list clipped by ${shortMetrics.clipBottom.toFixed(2)}px`)

  await load(boxHtml({
    width: 320,
    height: 90,
    padding: pad,
    html: `<p><span style="font-size: 28px;">Indexes, bad parametr sniffing and execution plans, skip/take lambda (too long)</span></p>`,
  }))
  const wrapFit = await applyDomFit(page, 320 - pad * 2, 90 - pad * 2)
  const wrapMetrics = await clipMetrics(page)
  assert(wrapFit.scale <= 1, 'wrapping paragraph scale is <= 1')
  assert(wrapMetrics.clipBottom <= CLIP_TOL, `wrapping paragraph clipped by ${wrapMetrics.clipBottom.toFixed(2)}px`)

  await page.close()
  console.log('isolated layout cases passed')
}

async function runApp(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  await page.goto(url + '?locale=en', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__FIKA_SNAPSHOT__?.getState().snapshotCursor >= 0)
  await page.evaluate(({ overflowHtml, shortHtml }) => {
    const slides = window.__FIKA_SLIDES__.getState()
    const overflow = {
      id: 'e2e-fit-overflow',
      type: 'text',
      left: 40,
      top: 40,
      width: 720,
      height: 260,
      rotate: 0,
      content: overflowHtml,
      defaultFontName: 'Arial',
      defaultColor: '#111111',
      fill: '#ffffff',
      fixedHeight: true,
      lineHeight: 0.86,
      paragraphSpace: 13,
      inset: [8, 8, 8, 8],
    }
    const short = {
      id: 'e2e-fit-short',
      type: 'text',
      left: 40,
      top: 320,
      width: 400,
      height: 220,
      rotate: 0,
      content: shortHtml,
      defaultFontName: 'Arial',
      defaultColor: '#111111',
      fill: '#ffffff',
      fixedHeight: true,
      lineHeight: 1.2,
      paragraphSpace: 8,
      inset: [8, 8, 8, 8],
    }
    const auto = {
      id: 'e2e-fit-auto',
      type: 'text',
      left: 460,
      top: 320,
      width: 300,
      height: 80,
      rotate: 0,
      content: shortHtml,
      defaultFontName: 'Arial',
      defaultColor: '#111111',
      fill: '#ffffff',
      fixedHeight: false,
      lineHeight: 1.2,
      paragraphSpace: 8,
      inset: [8, 8, 8, 8],
    }
    slides.setSlides([{ id: 'test-fit', elements: [overflow, short, auto] }])
  }, {
    overflowHtml: listHtml(OBS_AH_ITEMS, 32),
    shortHtml: listHtml(['MARS', 'Enlist'], 22),
  })

  // Fika scales the rendered font sizes. Measure the live text block and
  // its inner box at the same canvas scale, without changing either one.
  const read = async root => {
    await root.locator('.ProseMirror').waitFor({ state: 'visible' })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(400)
    return root.evaluate(el => {
      const box = el.querySelector('[data-live-box]')
      const host = box.querySelector('[data-text-fit-host]')
      const content = host.querySelector('.ProseMirror')
      const scale = parseFloat(getComputedStyle(host).getPropertyValue('--text-fit-scale')) || 1
      const cs = getComputedStyle(box)
      const innerHeight = box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
      const height = Math.max(content.scrollHeight, content.offsetHeight)
      return { scale, height, overflow: height - innerHeight, items: content.querySelectorAll('li').length }
    })
  }
  const checkSelection = async (root, before) => {
    const point = await root.locator('.ProseMirror').evaluate(content => {
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue
        range.selectNodeContents(walker.currentNode)
        const rect = range.getClientRects()[0]
        if (rect?.width) return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }
      throw new Error('No text to select')
    })
    await page.mouse.dblclick(point.x, point.y)
    await root.locator('.ProseMirror-focused').waitFor({ state: 'visible', timeout: 5000 })
    const after = await read(root)
    assert(Math.abs(after.scale - before.scale) < 0.01, `click changed scale ${before.scale} → ${after.scale}`)
    assert(Math.abs(after.overflow - before.overflow) <= 4, `click changed overflow ${before.overflow} → ${after.overflow}`)
    assert(after.overflow <= 2, `text still clipped after click by ${after.overflow}px`)
    await page.keyboard.press('Escape')
  }
  const overflowBox = page.locator('#editable-element-e2e-fit-overflow')
  const overflow = await read(overflowBox)
  const short = await read(page.locator('#editable-element-e2e-fit-short'))
  const auto = await read(page.locator('#editable-element-e2e-fit-auto'))
  assert(overflow.overflow <= 2, `editor overflow clipped by ${overflow.overflow}px`)
  assert(overflow.scale < 0.999, `editor overflow must shrink, got ${overflow.scale}`)
  assert(overflow.overflow >= -20, `editor overflow over-shrunk by ${-overflow.overflow}px`)
  assert(short.overflow <= 2, `editor short list clipped by ${short.overflow}px`)
  assert(Math.abs(short.scale - 1) < 0.02, `short box should stay at 100%, got ${short.scale}`)
  assert(auto.overflow <= 2, `auto-height last line clipped by ${auto.overflow}px`)
  await checkSelection(overflowBox, overflow)

  await page.locator('input[type=file]').setInputFiles(SAMPLE)
  await page.waitForFunction(() => window.__FIKA_SLIDES__.getState().slides.length > 1)
  await page.locator('.thumbnail-item').nth(1).click()
  const body = page.locator('[id^="editable-element-"]').filter({ has: page.locator('li:nth-of-type(8)') }).first()
  const imported = await read(body)
  assert(imported.items >= 8, `Expected at least 8 imported bullets, got ${imported.items}`)
  assert(imported.overflow <= 2, `Imported list clipped by ${imported.overflow}px`)
  if (imported.scale < 0.999) assert(imported.overflow >= -20, `Imported list over-shrunk by ${-imported.overflow}px`)
  await checkSelection(body, imported)

  await page.close()
  console.log('editor cases passed')
}

const browser = await chromium.launch({ headless: true })
let child = null
try {
  await runIsolated(browser)

  const server = await ensureDevServer()
  child = server.child
  await runApp(browser, server.url)
}
finally {
  await browser.close()
  if (child) {
    child.kill()
  }
}

if (failures.length) {
  console.error('text-fit e2e failed:\n' + failures.map(f => ` - ${f}`).join('\n'))
  process.exit(1)
}
console.log('text-fit e2e passed')

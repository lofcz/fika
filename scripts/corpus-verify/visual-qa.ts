import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { extractExpectedSlideText, parseRawDeckRecord, type NormalizedDeck } from './checks'
import { verifySingleDeck } from './worker'

const DEFAULT_BASE_DIR = '/run/media/lofcz/ssd_external/GitHub/sciobot-next/tmp/prod-decks-90d'

interface CliArgs {
  ids: Set<string>
  files: string[]
  shardsDir: string
  outDir: string
  dpi: number
  cols: number
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    ids: new Set(),
    files: [],
    shardsDir: join(DEFAULT_BASE_DIR, 'shards'),
    outDir: join(DEFAULT_BASE_DIR, 'visual-qa'),
    dpi: 150,
    cols: 4,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--ids' && argv[i + 1]) {
      for (const id of argv[++i].split(',').map(s => s.trim()).filter(Boolean)) {
        args.ids.add(id)
      }
    }
    else if (a === '--ids-file' && argv[i + 1]) {
      const raw = readFileSync(resolve(argv[++i]), 'utf8').trim()
      if (raw.startsWith('[')) {
        const parsed = JSON.parse(raw) as unknown[]
        for (const item of parsed) {
          if (typeof item === 'string' && item.trim()) args.ids.add(item.trim())
        }
      }
      else {
        for (const line of raw.split(/\r?\n/)) {
          const trimmed = line.trim()
          if (trimmed && !trimmed.startsWith('#')) args.ids.add(trimmed)
        }
      }
    }
    else if (a === '--files' && argv[i + 1]) {
      for (const f of argv[++i].split(',').map(s => s.trim()).filter(Boolean)) {
        args.files.push(resolve(f))
      }
    }
    else if (a === '--file' && argv[i + 1]) {
      args.files.push(resolve(argv[++i]))
    }
    else if (a === '--shards-dir' && argv[i + 1]) {
      args.shardsDir = resolve(argv[++i])
    }
    else if (a === '--out' && argv[i + 1]) {
      args.outDir = resolve(argv[++i])
    }
    else if (a === '--dpi' && argv[i + 1]) {
      args.dpi = Math.max(72, Number(argv[++i]))
    }
    else if (a === '--cols' && argv[i + 1]) {
      args.cols = Math.max(1, Number(argv[++i]))
    }
  }
  return args
}

function sanitizeFileName(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 100)
}

async function findDecksByIds(shardsDir: string, ids: Set<string>): Promise<NormalizedDeck[]> {
  if (!ids.size) return []
  const remaining = new Set(ids)
  const found: NormalizedDeck[] = []

  if (!existsSync(shardsDir)) {
    throw new Error(`Shards directory not found: ${shardsDir}`)
  }

  const shardFiles = readdirSync(shardsDir)
    .filter(f => f.endsWith('.ndjson'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map(f => join(shardsDir, f))

  for (const shardPath of shardFiles) {
    if (!remaining.size) break
    const rl = createInterface({
      input: createReadStream(shardPath, { encoding: 'utf8', highWaterMark: 1024 * 1024 }),
      crlfDelay: Infinity,
    })
    for await (const line of rl) {
      if (!remaining.size) {
        rl.close()
        break
      }
      // Fast substring pre-filter before JSON.parse
      let maybeMatch = false
      for (const id of remaining) {
        if (line.includes(id)) {
          maybeMatch = true
          break
        }
      }
      if (!maybeMatch) continue
      try {
        const raw = JSON.parse(line)
        const deck = parseRawDeckRecord(raw, 'unknown')
        if (deck && remaining.has(deck.deckId)) {
          found.push(deck)
          remaining.delete(deck.deckId)
        }
      }
      catch {
        // Ignore malformed lines
      }
    }
  }

  if (remaining.size) {
    console.warn(`[visual-qa] Warning: ${remaining.size} deck ID(s) not found in shards: ${[...remaining].slice(0, 10).join(', ')}`)
  }
  return found
}

interface PageVisualMetric {
  page: number
  pngPath: string
  width: number
  height: number
  stdDev: number
  mean: number
  blankSuspect: boolean
  reason?: string
}

function inspectRenderedPngs(pngPaths: string[], deck: NormalizedDeck): PageVisualMetric[] {
  if (!pngPaths.length) return []

  // Run a single ImageMagick identify call across all page PNGs for blazing speed
  const stdout = execFileSync(
    'magick',
    ['identify', '-format', '%w %h %[fx:standard_deviation] %[fx:mean]\n', ...pngPaths],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
  const lines = stdout.trim().split(/\r?\n/)
  const metrics: PageVisualMetric[] = []

  for (let i = 0; i < pngPaths.length; i++) {
    const parts = (lines[i] || '').trim().split(/\s+/).map(Number)
    const width = parts[0] || 0
    const height = parts[1] || 0
    const stdDev = Number.isFinite(parts[2]) ? parts[2] : 0
    const mean = Number.isFinite(parts[3]) ? parts[3] : 0

    const slide = deck.slides[i]
    const expected = slide
      ? extractExpectedSlideText(slide, {
          widthPx: Math.max(1, deck.viewportSize),
          heightPx: Math.max(1, deck.viewportSize * deck.viewportRatio),
        })
      : { elementCount: 0, nonMathText: '', hasVisualElements: false }

    let blankSuspect = false
    let reason: string | undefined
    if (width < 100 || height < 100) {
      blankSuspect = true
      reason = `catastrophic dimensions ${width}x${height}`
    }
    else if (expected.elementCount > 0 && stdDev < 0.005) {
      blankSuspect = true
      reason = `flat/blank page (stdDev=${stdDev.toFixed(5)}) despite ${expected.elementCount} slide elements`
    }

    metrics.push({
      page: i + 1,
      pngPath: pngPaths[i],
      width,
      height,
      stdDev: Math.round(stdDev * 100000) / 100000,
      mean: Math.round(mean * 100000) / 100000,
      blankSuspect,
      reason,
    })
  }

  return metrics
}

function buildContactSheet(pngPaths: string[], outPath: string, cols: number): boolean {
  if (!pngPaths.length) return false
  try {
    const rows = Math.ceil(pngPaths.length / cols)
    execFileSync(
      'montage',
      [
        ...pngPaths,
        '-tile', `${cols}x${rows}`,
        '-geometry', '480x270+8+8',
        '-background', '#e2e8f0',
        '-bordercolor', '#94a3b8',
        '-border', '1',
        outPath,
      ],
      { stdio: 'pipe' },
    )
    return existsSync(outPath)
  }
  catch (err) {
    console.warn(`[visual-qa] montage failed for ${outPath}:`, err instanceof Error ? err.message : String(err))
    return false
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.ids.size && !args.files.length) {
    console.error('Usage: bun visual-qa.ts (--ids id1,id2 | --ids-file path | --file deck.json) [--shards-dir dir] [--out dir] [--dpi 150]')
    process.exit(1)
  }

  mkdirSync(args.outDir, { recursive: true })

  const decks: NormalizedDeck[] = []
  for (const filePath of args.files) {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'))
    const deck = parseRawDeckRecord(raw, basename(filePath, '.json'))
    if (deck) decks.push(deck)
  }
  if (args.ids.size) {
    decks.push(...await findDecksByIds(args.shardsDir, args.ids))
  }

  console.log(`[visual-qa] Rendering & inspecting ${decks.length} deck(s) at ${args.dpi} DPI -> ${args.outDir}`)

  const results: Array<{
    deckId: string
    title: string
    slides: number
    pdfBytes: number
    pdfPath: string
    contactSheetPath: string | null
    automatedDefects: number
    blankSuspectPages: number
    pages: PageVisualMetric[]
    defects: unknown[]
  }> = []

  for (const deck of decks) {
    const slug = sanitizeFileName(deck.deckId)
    const deckDir = join(args.outDir, slug)
    const pagesDir = join(deckDir, 'pages')
    mkdirSync(pagesDir, { recursive: true })

    const verified = await verifySingleDeck(deck, { keepBytes: true })
    const pdfPath = join(deckDir, 'deck.pdf')
    if (!verified.bytes) {
      console.error(`[visual-qa] FAIL ${deck.deckId}: no PDF produced (${verified.defects.map(d => d.code).join(', ')})`)
      results.push({
        deckId: deck.deckId,
        title: deck.title,
        slides: deck.slides.length,
        pdfBytes: 0,
        pdfPath,
        contactSheetPath: null,
        automatedDefects: verified.defects.length,
        blankSuspectPages: deck.slides.length,
        pages: [],
        defects: verified.defects,
      })
      continue
    }

    writeFileSync(pdfPath, verified.bytes)

    // Render all pages to PNG with pdftoppm
    const prefix = join(pagesDir, 'page')
    execFileSync('pdftoppm', ['-png', '-r', String(args.dpi), pdfPath, prefix], { stdio: 'pipe' })

    const pngPaths = readdirSync(pagesDir)
      .filter(f => f.endsWith('.png'))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map(f => join(pagesDir, f))

    const pageMetrics = inspectRenderedPngs(pngPaths, deck)
    const blankSuspectPages = pageMetrics.filter(m => m.blankSuspect).length

    const contactSheetPath = join(deckDir, 'contact-sheet.png')
    const hasSheet = buildContactSheet(pngPaths, contactSheetPath, args.cols)

    console.log(
      `[visual-qa] ${deck.deckId} (${deck.slides.length} slides, ${(verified.pdfBytes / 1024).toFixed(1)} KB): `
      + `${pngPaths.length} PNGs, blankSuspect=${blankSuspectPages}, autoDefects=${verified.defects.length}`
      + (hasSheet ? `, sheet=${contactSheetPath}` : ''),
    )

    results.push({
      deckId: deck.deckId,
      title: deck.title,
      slides: deck.slides.length,
      pdfBytes: verified.pdfBytes,
      pdfPath,
      contactSheetPath: hasSheet ? contactSheetPath : null,
      automatedDefects: verified.defects.length,
      blankSuspectPages,
      pages: pageMetrics,
      defects: verified.defects,
    })
  }

  const reportPath = join(args.outDir, 'visual-qa-report.json')
  writeFileSync(reportPath, JSON.stringify({
    generatedAt: new Date().toISOString(),
    dpi: args.dpi,
    decksInspected: results.length,
    totalBlankSuspectPages: results.reduce((s, r) => s + r.blankSuspectPages, 0),
    totalAutomatedDefects: results.reduce((s, r) => s + r.automatedDefects, 0),
    results,
  }, null, 2))
  console.log(`[visual-qa] Report written to ${reportPath}`)
}

main().catch((err) => {
  console.error('[visual-qa] fatal error:', err)
  process.exit(1)
})

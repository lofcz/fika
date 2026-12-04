import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

// Ensure browser-ish globals exist before importing Fika modules
if (typeof globalThis.window === 'undefined') {
  ;(globalThis as unknown as { window: unknown }).window = { location: { search: '' } }
}

// 1x1 opaque PNG (67 bytes) for instant offline stubbing of external http(s) images
const PNG_1X1 = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
)

const remoteDomainCounts = new Map<string, number>()
const sampleRemoteUrls = new Set<string>()
let totalRemoteFetches = 0

const origFetch = globalThis.fetch.bind(globalThis)
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.href
      : input.url
  if (/^https?:\/\//i.test(url)) {
    totalRemoteFetches++
    try {
      const host = new URL(url).hostname || 'unknown'
      remoteDomainCounts.set(host, (remoteDomainCounts.get(host) ?? 0) + 1)
    }
    catch {
      remoteDomainCounts.set('invalid-url', (remoteDomainCounts.get('invalid-url') ?? 0) + 1)
    }
    if (sampleRemoteUrls.size < 300) {
      sampleRemoteUrls.add(url)
    }
    return new Response(PNG_1X1.slice(), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    })
  }
  return origFetch(input, init)
}) as typeof fetch

import { buildSlideScene, buildSlideScenePage, type LoadedMedia } from '@/export/ir/buildSlideScene'
import { BUNDLED_FONT_FILES, type BundledFontKey } from '@/export/pdf/pdfFonts'
import { createVectorPdfSession } from '@/export/pdf/pdfWriter'
import type { SlideSceneDocument } from '@/export/ir/types'
import {
  checkIrNonFinite,
  checkIrRasterFallback,
  normalizeSignature,
  parseRawDeckRecord,
  verifyExportedPdf,
  type DeckFeatureCounts,
  type DefectCode,
  type DefectRecord,
  type NormalizedDeck,
  type OffPageAuthorWarning,
} from './checks'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fikaRoot = resolve(__dirname, '../..')
const fontsDir = join(fikaRoot, 'src/assets/fonts')

// Preload all 18 bundled WOFF2 fonts once per worker process
const preloadedFontWoff2 = new Map<string, Uint8Array>()
for (const fileName of Object.values(BUNDLED_FONT_FILES)) {
  const fullPath = join(fontsDir, fileName)
  if (existsSync(fullPath)) {
    preloadedFontWoff2.set(fileName, new Uint8Array(readFileSync(fullPath)))
  }
}

export const loadFontBytes = async (_key: BundledFontKey, fileName: string): Promise<Uint8Array> => {
  const cached = preloadedFontWoff2.get(fileName)
  if (cached) return cached
  const loaded = new Uint8Array(readFileSync(join(fontsDir, fileName)))
  preloadedFontWoff2.set(fileName, loaded)
  return loaded
}

export interface SignatureAggregate {
  signature: string
  code: DefectCode
  count: number
  affectedDecks: number
  sampleMessage: string
  sampleDeckIds: string[]
  sampleDetails: Array<{ deckId: string; slideIndex: number; message: string; detail?: Record<string, unknown> }>
}

export interface ShardReport {
  label: string
  shards: string[]
  startedAt: string
  finishedAt: string
  elapsedMs: number
  totalDecks: number
  passedDecks: number
  failedDecks: number
  skippedEmptyDecks: number
  parseErrorLines: number
  totalSlides: number
  totalPdfBytes: number
  slidesPerSec: number
  decksPerSec: number
  passRate: number
  defectsTotal: number
  defectsByCode: Record<string, number>
  decksAffectedByCode: Record<string, number>
  offPageAuthorWarningsTotal?: number
  offPageAuthorWarningsByReason?: Record<string, number>
  featureTotals: DeckFeatureCounts
  remoteImageStats: {
    totalFetches: number
    topDomains: Array<{ domain: string; count: number }>
    sampleUrls: string[]
  }
  signatures: SignatureAggregate[]
  deckSummaries?: Array<{
    deckId: string
    slides: number
    pdfBytes: number
    irMs: number
    pdfMs: number
    verifyMs: number
    defects: DefectRecord[]
  }>
}

export interface VerifySingleDeckResult {
  deckId: string
  slides: number
  pdfBytes: number
  irMs: number
  pdfMs: number
  verifyMs: number
  defects: DefectRecord[]
  offPageAuthorWarnings: Array<{ slideIndex: number; warnings: OffPageAuthorWarning[] }>
  bytes?: Uint8Array
}

export async function verifySingleDeck(
  deck: NormalizedDeck,
  opts: { keepBytes?: boolean } = {},
): Promise<VerifySingleDeckResult> {
  const defects: DefectRecord[] = []

  // Capture console.error (flagged as IR_THROW) and silence noisy library stdout/warn spam
  // (e.g. hfmath "unmapped character:" and ECharts deprecation warnings) during batch runs.
  const capturedConsoleErrors: string[] = []
  const origConsoleError = console.error
  const origConsoleLog = console.log
  const origConsoleWarn = console.warn
  console.error = (...args: unknown[]) => {
    const msg = args.map(a => (a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : String(a))).join(' ')
    capturedConsoleErrors.push(msg)
  }
  console.log = () => {}
  console.warn = () => {}

  const deckInput = {
    title: deck.title,
    slides: deck.slides,
    theme: deck.theme,
    viewportSize: deck.viewportSize,
    viewportRatio: deck.viewportRatio,
    viewportWidthInches: deck.viewportWidthInches,
  }

  const t0 = performance.now()
  let scene: SlideSceneDocument | null = null
  try {
    scene = await buildSlideScene(deckInput, {
      strictResources: false,
      timeoutMs: 5000,
      locale: deck.locale || 'cs',
    })
  }
  catch (err) {
    const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
    const stack = err instanceof Error ? err.stack?.split('\n').slice(0, 6).join('\n') : undefined

    // Pinpoint exact failing slide(s) on error path only
    let pinpointed = false
    const imageCache = new Map<string, LoadedMedia | null>()
    const slideIndexById = new Map(deck.slides.map((s, idx) => [s.id, idx]))
    for (let i = 0; i < deck.slides.length; i++) {
      try {
        await buildSlideScenePage(deckInput, i, {
          strictResources: false,
          timeoutMs: 5000,
          locale: deck.locale || 'cs',
          imageCache,
          slideIndexById,
        })
      }
      catch (slideErr) {
        pinpointed = true
        const sMsg = slideErr instanceof Error ? `${slideErr.name}: ${slideErr.message}` : String(slideErr)
        const sStack = slideErr instanceof Error ? slideErr.stack?.split('\n').slice(0, 6).join('\n') : undefined
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'IR_THROW',
          message: sMsg,
          detail: { stack: sStack },
        })
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'RASTER_FALLBACK',
          message: `Slide would fall back to raster due to IR_THROW: ${sMsg}`,
        })
      }
    }
    if (!pinpointed) {
      defects.push({
        deckId: deck.deckId,
        slideIndex: -1,
        code: 'IR_THROW',
        message: msg,
        detail: { stack },
      })
    }
  }
  finally {
    console.error = origConsoleError
    console.log = origConsoleLog
    console.warn = origConsoleWarn
  }
  const irMs = performance.now() - t0

  for (const ce of capturedConsoleErrors) {
    defects.push({
      deckId: deck.deckId,
      slideIndex: -1,
      code: 'IR_THROW',
      message: `console.error during buildSlideScene: ${ce.slice(0, 300)}`,
      detail: { consoleError: true },
    })
  }

  if (!scene) {
    return {
      deckId: deck.deckId,
      slides: deck.slides.length,
      pdfBytes: 0,
      irMs,
      pdfMs: 0,
      verifyMs: 0,
      defects,
      offPageAuthorWarnings: [],
    }
  }

  // Check 3: RASTER_FALLBACK (SVG foreignObject / fallbackRaster)
  defects.push(...checkIrRasterFallback(deck.deckId, scene))

  // Check 4: IR_NON_FINITE on every page
  for (const page of scene.pages) {
    defects.push(...checkIrNonFinite(deck.deckId, page))
  }

  // Export through REAL createVectorPdfSession
  const t1 = performance.now()
  let pdfBytes: Uint8Array | null = null
  try {
    const session = await createVectorPdfSession({
      title: scene.title,
      loadFontBytes,
    })
    for (let i = 0; i < scene.pages.length; i++) {
      try {
        await session.addPage(scene.pages[i])
      }
      catch (pageErr) {
        const pMsg = pageErr instanceof Error ? `${pageErr.name}: ${pageErr.message}` : String(pageErr)
        const pStack = pageErr instanceof Error ? pageErr.stack?.split('\n').slice(0, 6).join('\n') : undefined
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'PDF_THROW',
          message: `addPage failed: ${pMsg}`,
          detail: { stack: pStack },
        })
        defects.push({
          deckId: deck.deckId,
          slideIndex: i,
          code: 'RASTER_FALLBACK',
          message: `Slide would fall back to raster due to PDF_THROW: ${pMsg}`,
        })
        throw pageErr
      }
    }
    pdfBytes = await session.save()
  }
  catch (err) {
    if (!defects.some(d => d.code === 'PDF_THROW')) {
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      const stack = err instanceof Error ? err.stack?.split('\n').slice(0, 6).join('\n') : undefined
      defects.push({
        deckId: deck.deckId,
        slideIndex: -1,
        code: 'PDF_THROW',
        message: msg,
        detail: { stack },
      })
    }
  }
  const pdfMs = performance.now() - t1

  if (!pdfBytes) {
    return {
      deckId: deck.deckId,
      slides: deck.slides.length,
      pdfBytes: 0,
      irMs,
      pdfMs,
      verifyMs: 0,
      defects,
      offPageAuthorWarnings: [],
    }
  }

  // Checks 5-10: Reload & verify PDF with pdf-lib + pdfjs-dist (including strict in-viewport IR fidelity)
  const t2 = performance.now()
  const offPageAuthorWarnings: Array<{ slideIndex: number; warnings: OffPageAuthorWarning[] }> = []
  const pdfDefects = await verifyExportedPdf(deck, pdfBytes, scene, {
    onOffPageWarnings: (slideIndex, warnings) => {
      offPageAuthorWarnings.push({ slideIndex, warnings })
    },
  })
  defects.push(...pdfDefects)
  const verifyMs = performance.now() - t2

  return {
    deckId: deck.deckId,
    slides: deck.slides.length,
    pdfBytes: pdfBytes.byteLength,
    irMs,
    pdfMs,
    verifyMs,
    defects,
    offPageAuthorWarnings,
    bytes: opts.keepBytes ? pdfBytes : undefined,
  }
}

async function countLinesFast(filePath: string): Promise<number> {
  return new Promise((resolveCount, reject) => {
    let lines = 0
    let lastByte = 10
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 })
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      if (buf.length === 0) return
      lastByte = buf[buf.length - 1]
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 10) lines++
      }
    })
    stream.on('end', () => {
      if (lastByte !== 10) lines++
      resolveCount(lines)
    })
    stream.on('error', reject)
  })
}

function emptyFeatureTotals(): DeckFeatureCounts {
  return {
    slides: 0,
    text: 0,
    shape: 0,
    line: 0,
    table: 0,
    code: 0,
    image: 0,
    imageDataUrl: 0,
    imageRemote: 0,
    imageSvg: 0,
    chart: 0,
    mermaid: 0,
    latex: 0,
    inlineMath: 0,
    video: 0,
    audio: 0,
    links: 0,
    gradients: 0,
    rotated: 0,
  }
}

function addFeatures(target: DeckFeatureCounts, src: DeckFeatureCounts) {
  for (const k of Object.keys(target) as Array<keyof DeckFeatureCounts>) {
    target[k] += src[k]
  }
}

function sanitizeFileName(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
}

interface CliArgs {
  shards: string[]
  out?: string
  savePdfs?: string
  limit?: number
  label?: string
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { shards: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--shard' && argv[i + 1]) {
      args.shards.push(resolve(argv[++i]))
    }
    else if (a === '--out' && argv[i + 1]) {
      args.out = resolve(argv[++i])
    }
    else if (a === '--save-pdfs' && argv[i + 1]) {
      args.savePdfs = resolve(argv[++i])
    }
    else if (a === '--limit' && argv[i + 1]) {
      args.limit = Number(argv[++i])
    }
    else if (a === '--label' && argv[i + 1]) {
      args.label = argv[++i]
    }
  }
  return args
}

async function runCli() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.shards.length) {
    console.error('Usage: bun worker.ts --shard <path.ndjson|deck.json> [--shard ...] [--out report.json] [--save-pdfs dir] [--limit N] [--label name]')
    process.exit(1)
  }

  if (args.savePdfs) mkdirSync(args.savePdfs, { recursive: true })
  if (args.out) mkdirSync(dirname(args.out), { recursive: true })

  const label = args.label || basename(args.shards[0]).replace(/\.(ndjson|json)$/i, '')

  // Count expected decks for crisp progress reporting
  let estimatedTotal = 0
  for (const p of args.shards) {
    if (!existsSync(p)) {
      console.error(`[${label}] Missing input file: ${p}`)
      process.exit(1)
    }
    if (p.endsWith('.json') && !p.endsWith('.ndjson')) {
      estimatedTotal += 1
    }
    else {
      estimatedTotal += await countLinesFast(p)
    }
  }
  if (args.limit && args.limit < estimatedTotal) estimatedTotal = args.limit

  const startedAt = new Date().toISOString()
  const tStart = performance.now()

  let totalDecks = 0
  let passedDecks = 0
  let failedDecks = 0
  let skippedEmptyDecks = 0
  let parseErrorLines = 0
  let totalSlides = 0
  let totalPdfBytes = 0
  let defectsTotal = 0

  const featureTotals = emptyFeatureTotals()
  const defectsByCode: Record<string, number> = {}
  const decksAffectedByCode: Record<string, number> = {}
  let offPageAuthorWarningsTotal = 0
  const offPageAuthorWarningsByReason: Record<string, number> = {}
  const sigMap = new Map<string, {
    signature: string
    code: DefectCode
    count: number
    deckSet: Set<string>
    sampleMessage: string
    sampleDeckIds: string[]
    sampleDetails: Array<{ deckId: string; slideIndex: number; message: string; detail?: Record<string, unknown> }>
  }>()

  const keepDeckSummaries = estimatedTotal <= 50
  const deckSummaries: NonNullable<ShardReport['deckSummaries']> = []

  const processRecord = async (raw: unknown, fallbackId: string) => {
    const deck = parseRawDeckRecord(raw, fallbackId)
    if (!deck || deck.slides.length === 0) {
      skippedEmptyDecks++
      return
    }
    addFeatures(featureTotals, deck.featureCounts)

    const res = await verifySingleDeck(deck, { keepBytes: !!args.savePdfs })
    totalDecks++
    totalSlides += res.slides
    totalPdfBytes += res.pdfBytes
    for (const slideWarn of res.offPageAuthorWarnings) {
      for (const w of slideWarn.warnings) {
        offPageAuthorWarningsTotal++
        offPageAuthorWarningsByReason[w.reason] = (offPageAuthorWarningsByReason[w.reason] ?? 0) + 1
      }
    }

    if (args.savePdfs && res.bytes) {
      writeFileSync(join(args.savePdfs, `${sanitizeFileName(deck.deckId)}.pdf`), res.bytes)
    }

    if (keepDeckSummaries) {
      deckSummaries.push({
        deckId: res.deckId,
        slides: res.slides,
        pdfBytes: res.pdfBytes,
        irMs: Math.round(res.irMs * 10) / 10,
        pdfMs: Math.round(res.pdfMs * 10) / 10,
        verifyMs: Math.round(res.verifyMs * 10) / 10,
        defects: res.defects,
      })
    }

    if (res.defects.length === 0) {
      passedDecks++
    }
    else {
      failedDecks++
      const deckCodes = new Set<DefectCode>()
      for (const d of res.defects) {
        defectsTotal++
        defectsByCode[d.code] = (defectsByCode[d.code] ?? 0) + 1
        deckCodes.add(d.code)

        const sig = normalizeSignature(d.code, d.message)
        let entry = sigMap.get(sig)
        if (!entry) {
          entry = {
            signature: sig,
            code: d.code,
            count: 0,
            deckSet: new Set<string>(),
            sampleMessage: d.message,
            sampleDeckIds: [],
            sampleDetails: [],
          }
          sigMap.set(sig, entry)
        }
        entry.count++
        if (!entry.deckSet.has(d.deckId)) {
          entry.deckSet.add(d.deckId)
          if (entry.sampleDeckIds.length < 25) {
            entry.sampleDeckIds.push(d.deckId)
          }
        }
        if (entry.sampleDetails.length < 5) {
          entry.sampleDetails.push({
            deckId: d.deckId,
            slideIndex: d.slideIndex,
            message: d.message,
            detail: d.detail,
          })
        }
      }
      for (const c of deckCodes) {
        decksAffectedByCode[c] = (decksAffectedByCode[c] ?? 0) + 1
      }
    }

    if (totalDecks % 100 === 0) {
      const elapsedSec = Math.max(0.001, (performance.now() - tStart) / 1000)
      const sps = (totalSlides / elapsedSec).toFixed(1)
      console.log(`[${label}] ${totalDecks}/${estimatedTotal} decks (${totalSlides} slides), ${defectsTotal} defects (${failedDecks} failing decks), ${sps} slides/s`)
    }
  }

  let reachedLimit = false
  for (const shardPath of args.shards) {
    if (reachedLimit) break
    if (shardPath.endsWith('.json') && !shardPath.endsWith('.ndjson')) {
      const raw = JSON.parse(readFileSync(shardPath, 'utf8'))
      const fallbackId = basename(shardPath, '.json')
      if (Array.isArray(raw)) {
        for (let idx = 0; idx < raw.length; idx++) {
          if (args.limit && totalDecks >= args.limit) { reachedLimit = true; break }
          await processRecord(raw[idx], `${fallbackId}-${idx}`)
        }
      }
      else {
        if (args.limit && totalDecks >= args.limit) { reachedLimit = true; break }
        await processRecord(raw, fallbackId)
      }
    }
    else {
      const stat = statSync(shardPath)
      if (stat.size === 0) continue
      const rl = createInterface({
        input: createReadStream(shardPath, { encoding: 'utf8', highWaterMark: 1024 * 1024 }),
        crlfDelay: Infinity,
      })
      let lineNo = 0
      for await (const line of rl) {
        lineNo++
        const trimmed = line.trim()
        if (!trimmed) continue
        if (args.limit && totalDecks >= args.limit) {
          reachedLimit = true
          rl.close()
          break
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(trimmed)
        }
        catch {
          parseErrorLines++
          continue
        }
        await processRecord(parsed, `${basename(shardPath)}:${lineNo}`)
      }
    }
  }

  const elapsedMs = performance.now() - tStart
  const elapsedSec = Math.max(0.001, elapsedMs / 1000)
  const slidesPerSec = Math.round((totalSlides / elapsedSec) * 10) / 10
  const decksPerSec = Math.round((totalDecks / elapsedSec) * 10) / 10
  const passRate = totalDecks > 0 ? Math.round((passedDecks / totalDecks) * 10000) / 100 : 100

  const signatures: SignatureAggregate[] = [...sigMap.values()]
    .map(v => ({
      signature: v.signature,
      code: v.code,
      count: v.count,
      affectedDecks: v.deckSet.size,
      sampleMessage: v.sampleMessage,
      sampleDeckIds: v.sampleDeckIds,
      sampleDetails: v.sampleDetails,
    }))
    .sort((a, b) => b.affectedDecks - a.affectedDecks || b.count - a.count)

  const topDomains = [...remoteDomainCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([domain, count]) => ({ domain, count }))

  const report: ShardReport = {
    label,
    shards: args.shards,
    startedAt,
    finishedAt: new Date().toISOString(),
    elapsedMs: Math.round(elapsedMs),
    totalDecks,
    passedDecks,
    failedDecks,
    skippedEmptyDecks,
    parseErrorLines,
    totalSlides,
    totalPdfBytes,
    slidesPerSec,
    decksPerSec,
    passRate,
    defectsTotal,
    defectsByCode,
    decksAffectedByCode,
    offPageAuthorWarningsTotal,
    offPageAuthorWarningsByReason,
    featureTotals,
    remoteImageStats: {
      totalFetches: totalRemoteFetches,
      topDomains,
      sampleUrls: [...sampleRemoteUrls],
    },
    signatures,
    ...(keepDeckSummaries ? { deckSummaries } : {}),
  }

  console.log(
    `[${label}] DONE ${totalDecks} decks (${totalSlides} slides) in ${(elapsedSec).toFixed(2)}s — `
    + `${passedDecks}/${totalDecks} passed (${passRate}%), ${defectsTotal} defects, ${slidesPerSec} slides/s`,
  )

  if (args.out) {
    writeFileSync(args.out, JSON.stringify(report, null, 2))
  }
}

if (import.meta.main) {
  runCli().catch(err => {
    console.error('[worker] fatal error:', err)
    process.exit(1)
  })
}

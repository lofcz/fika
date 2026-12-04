import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DeckFeatureCounts, DefectCode } from './checks'
import type { ShardReport, SignatureAggregate } from './worker'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fikaRoot = resolve(__dirname, '../..')
const workerScript = join(__dirname, 'worker.ts')
const tsconfigPath = join(fikaRoot, 'tsconfig.app.json')

const DEFAULT_BASE_DIR = '/run/media/lofcz/ssd_external/GitHub/sciobot-next/tmp/prod-decks-90d'

interface CliArgs {
  shardsDir: string
  out: string
  concurrency: number
  limitPerShard?: number
  savePdfsDir?: string
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    shardsDir: join(DEFAULT_BASE_DIR, 'shards'),
    out: join(DEFAULT_BASE_DIR, 'audit-report.json'),
    concurrency: 12,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--shards-dir' && argv[i + 1]) args.shardsDir = resolve(argv[++i])
    else if (a === '--out' && argv[i + 1]) args.out = resolve(argv[++i])
    else if (a === '--concurrency' && argv[i + 1]) args.concurrency = Math.max(1, Number(argv[++i]))
    else if (a === '--limit-per-shard' && argv[i + 1]) args.limitPerShard = Number(argv[++i])
    else if (a === '--save-pdfs' && argv[i + 1]) args.savePdfsDir = resolve(argv[++i])
  }
  return args
}

function runWorkerProcess(
  shardPath: string,
  reportOutPath: string,
  label: string,
  opts: { limitPerShard?: number; savePdfsDir?: string },
): Promise<{ shardPath: string; reportOutPath: string; code: number }> {
  return new Promise((resolveDone) => {
    const cmdArgs = [
      '--tsconfig-override',
      tsconfigPath,
      workerScript,
      '--shard',
      shardPath,
      '--out',
      reportOutPath,
      '--label',
      label,
    ]
    if (opts.limitPerShard) {
      cmdArgs.push('--limit', String(opts.limitPerShard))
    }
    if (opts.savePdfsDir) {
      cmdArgs.push('--save-pdfs', opts.savePdfsDir)
    }

    const child = spawn(process.execPath, cmdArgs, {
      cwd: fikaRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })

    child.stdout.on('data', chunk => process.stdout.write(chunk))
    child.stderr.on('data', chunk => process.stderr.write(chunk))
    child.on('close', (code) => {
      resolveDone({ shardPath, reportOutPath, code: code ?? 1 })
    })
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

async function main() {
  const args = parseArgs(process.argv.slice(2))

  if (!existsSync(args.shardsDir)) {
    console.error(`[run-all] Shards directory does not exist: ${args.shardsDir}`)
    process.exit(1)
  }

  const shardFiles = readdirSync(args.shardsDir)
    .filter(f => /^shard-.*\.ndjson$/i.test(f) || f.endsWith('.ndjson'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map(f => join(args.shardsDir, f))

  if (!shardFiles.length) {
    console.error(`[run-all] No *.ndjson shard files found in ${args.shardsDir}`)
    process.exit(1)
  }

  const outDir = dirname(args.out)
  const shardReportsDir = join(outDir, 'shard-reports')
  mkdirSync(shardReportsDir, { recursive: true })

  const maxWorkers = Math.min(args.concurrency, shardFiles.length)
  console.log(`[run-all] Launching corpus verification on ${shardFiles.length} shards with concurrency=${maxWorkers}...`)
  console.log(`[run-all] Output report: ${args.out}`)

  const startedAt = new Date().toISOString()
  const tStart = performance.now()

  const queue = shardFiles.map(shardPath => ({
    shardPath,
    label: basename(shardPath).replace(/\.ndjson$/i, ''),
    reportOutPath: join(shardReportsDir, `${basename(shardPath).replace(/\.ndjson$/i, '')}.report.json`),
  }))

  const results: Array<{ shardPath: string; reportOutPath: string; code: number }> = []
  let nextIdx = 0

  const runner = async () => {
    while (nextIdx < queue.length) {
      const job = queue[nextIdx++]
      const res = await runWorkerProcess(job.shardPath, job.reportOutPath, job.label, {
        limitPerShard: args.limitPerShard,
        savePdfsDir: args.savePdfsDir,
      })
      results.push(res)
    }
  }

  await Promise.all(Array.from({ length: maxWorkers }, () => runner()))

  const wallElapsedMs = performance.now() - tStart
  const failedWorkers = results.filter(r => r.code !== 0)

  // Aggregate all shard reports
  let totalDecks = 0
  let passedDecks = 0
  let failedDecks = 0
  let skippedEmptyDecks = 0
  let parseErrorLines = 0
  let totalSlides = 0
  let totalPdfBytes = 0
  let defectsTotal = 0
  let totalRemoteFetches = 0

  const defectsByCode: Record<string, number> = {}
  const decksAffectedByCode: Record<string, number> = {}
  const featureTotals = emptyFeatureTotals()
  const domainMap = new Map<string, number>()
  const sampleUrls = new Set<string>()
  const sigMap = new Map<string, {
    signature: string
    code: DefectCode
    count: number
    affectedDecks: number
    sampleMessage: string
    sampleDeckIds: string[]
    sampleDetails: SignatureAggregate['sampleDetails']
  }>()

  const shardSummaries: Array<{
    label: string
    totalDecks: number
    passedDecks: number
    failedDecks: number
    totalSlides: number
    defectsTotal: number
    slidesPerSec: number
    elapsedMs: number
  }> = []

  for (const r of results) {
    if (!existsSync(r.reportOutPath)) continue
    const rep = JSON.parse(readFileSync(r.reportOutPath, 'utf8')) as ShardReport
    totalDecks += rep.totalDecks
    passedDecks += rep.passedDecks
    failedDecks += rep.failedDecks
    skippedEmptyDecks += rep.skippedEmptyDecks
    parseErrorLines += rep.parseErrorLines
    totalSlides += rep.totalSlides
    totalPdfBytes += rep.totalPdfBytes
    defectsTotal += rep.defectsTotal
    totalRemoteFetches += rep.remoteImageStats?.totalFetches ?? 0

    for (const [k, v] of Object.entries(rep.defectsByCode || {})) {
      defectsByCode[k] = (defectsByCode[k] ?? 0) + v
    }
    for (const [k, v] of Object.entries(rep.decksAffectedByCode || {})) {
      decksAffectedByCode[k] = (decksAffectedByCode[k] ?? 0) + v
    }
    for (const k of Object.keys(featureTotals) as Array<keyof DeckFeatureCounts>) {
      featureTotals[k] += rep.featureTotals?.[k] ?? 0
    }
    for (const d of rep.remoteImageStats?.topDomains || []) {
      domainMap.set(d.domain, (domainMap.get(d.domain) ?? 0) + d.count)
    }
    for (const u of rep.remoteImageStats?.sampleUrls || []) {
      if (sampleUrls.size < 500) sampleUrls.add(u)
    }

    for (const sig of rep.signatures || []) {
      let existing = sigMap.get(sig.signature)
      if (!existing) {
        existing = {
          signature: sig.signature,
          code: sig.code,
          count: 0,
          affectedDecks: 0,
          sampleMessage: sig.sampleMessage,
          sampleDeckIds: [],
          sampleDetails: [],
        }
        sigMap.set(sig.signature, existing)
      }
      existing.count += sig.count
      existing.affectedDecks += sig.affectedDecks
      for (const id of sig.sampleDeckIds) {
        if (existing.sampleDeckIds.length < 25 && !existing.sampleDeckIds.includes(id)) {
          existing.sampleDeckIds.push(id)
        }
      }
      for (const det of sig.sampleDetails) {
        if (existing.sampleDetails.length < 5) {
          existing.sampleDetails.push(det)
        }
      }
    }

    shardSummaries.push({
      label: rep.label,
      totalDecks: rep.totalDecks,
      passedDecks: rep.passedDecks,
      failedDecks: rep.failedDecks,
      totalSlides: rep.totalSlides,
      defectsTotal: rep.defectsTotal,
      slidesPerSec: rep.slidesPerSec,
      elapsedMs: rep.elapsedMs,
    })
  }

  const wallSec = Math.max(0.001, wallElapsedMs / 1000)
  const slidesPerSec = Math.round((totalSlides / wallSec) * 10) / 10
  const decksPerSec = Math.round((totalDecks / wallSec) * 10) / 10
  const passRate = totalDecks > 0 ? Math.round((passedDecks / totalDecks) * 10000) / 100 : 100

  const signatures = [...sigMap.values()]
    .sort((a, b) => b.affectedDecks - a.affectedDecks || b.count - a.count)

  const topDomains = [...domainMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([domain, count]) => ({ domain, count }))

  const auditReport = {
    startedAt,
    finishedAt: new Date().toISOString(),
    wallElapsedMs: Math.round(wallElapsedMs),
    concurrency: maxWorkers,
    shardsTotal: shardFiles.length,
    failedWorkers: failedWorkers.map(w => ({ shardPath: w.shardPath, exitCode: w.code })),
    totalDecks,
    passedDecks,
    failedDecks,
    skippedEmptyDecks,
    parseErrorLines,
    passRate,
    totalSlides,
    totalPdfBytes,
    avgPdfBytesPerDeck: totalDecks > 0 ? Math.round(totalPdfBytes / totalDecks) : 0,
    slidesPerSec,
    decksPerSec,
    defectsTotal,
    defectsByCode,
    decksAffectedByCode,
    featureTotals,
    remoteImageStats: {
      totalFetches: totalRemoteFetches,
      topDomains,
      sampleUrls: [...sampleUrls],
    },
    signatures,
    shardSummaries: shardSummaries.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
  }

  writeFileSync(args.out, JSON.stringify(auditReport, null, 2))

  // Print crisp executive dashboard
  console.log('\n' + '='.repeat(82))
  console.log('  FIKA VECTOR PDF CORPUS AUDIT — EXECUTIVE DASHBOARD')
  console.log('='.repeat(82))
  console.log(`  Shards processed : ${shardSummaries.length}/${shardFiles.length} (failed workers: ${failedWorkers.length})`)
  console.log(`  Decks verified   : ${totalDecks.toLocaleString()} (skipped empty: ${skippedEmptyDecks}, parse errors: ${parseErrorLines})`)
  console.log(`  Slides verified  : ${totalSlides.toLocaleString()}`)
  console.log(`  Pass rate        : ${passedDecks.toLocaleString()}/${totalDecks.toLocaleString()} (${passRate.toFixed(2)}%) — ${failedDecks.toLocaleString()} failing decks`)
  console.log(`  Total defects    : ${defectsTotal.toLocaleString()}`)
  console.log(`  Throughput       : ${slidesPerSec} slides/s (${decksPerSec} decks/s) in ${wallSec.toFixed(1)}s wall time`)
  console.log(`  Avg PDF size     : ${(auditReport.avgPdfBytesPerDeck / 1024).toFixed(1)} KB/deck (${(totalPdfBytes / (1024 * 1024)).toFixed(1)} MB total)`)
  console.log('-'.repeat(82))
  console.log('  DEFECTS BY CODE:')
  const codes = Object.keys(defectsByCode).sort((a, b) => (decksAffectedByCode[b] ?? 0) - (decksAffectedByCode[a] ?? 0))
  if (!codes.length) {
    console.log('    (none — 100% clean!)')
  }
  else {
    for (const c of codes) {
      const cnt = defectsByCode[c] ?? 0
      const decks = decksAffectedByCode[c] ?? 0
      console.log(`    ${c.padEnd(26)} ${String(cnt).padStart(8)} occurrences  (${String(decks).padStart(6)} decks)`)
    }
  }
  if (signatures.length) {
    console.log('-'.repeat(82))
    console.log('  TOP ROOT-CAUSE SIGNATURES (up to 20):')
    for (const sig of signatures.slice(0, 20)) {
      console.log(`    [${sig.code}] decks=${sig.affectedDecks} count=${sig.count}`)
      console.log(`      msg : ${sig.sampleMessage.slice(0, 110)}`)
      console.log(`      ids : ${sig.sampleDeckIds.slice(0, 5).join(', ')}`)
    }
  }
  console.log('='.repeat(82))
  console.log(`  Full JSON report written to: ${args.out}\n`)

  if (failedWorkers.length > 0) process.exit(2)
}

main().catch((err) => {
  console.error('[run-all] fatal error:', err)
  process.exit(1)
})

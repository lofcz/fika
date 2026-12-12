import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundleEntry } from './lib/bundle-ts-entry.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const {
  PPTX_PX_PER_INCH,
  PPTX_PX_PER_POINT,
  getPPTXImportScale,
  getPPTXImageCrop,
} = await bundleEntry(root, 'src/utils/pptxUnit.ts', 'pptxUnit.mjs')

const { pptxPathPoints, toPoints } = await bundleEntry(root, 'src/utils/svgPathParser.ts', 'pptxPath.mjs')

const failures = []
function assert(condition, message) {
  if (!condition) failures.push(message)
}

assert(PPTX_PX_PER_INCH === 96, 'PPTX_PX_PER_INCH should be 96')
assert(PPTX_PX_PER_POINT === 96 / 72, 'PPTX_PX_PER_POINT should be 96/72')
assert(getPPTXImportScale(720) === PPTX_PX_PER_POINT, 'default import scale is px/pt')
assert(getPPTXImportScale(720, 1000) === 1000 / 720, 'append/fixed viewport scale')

const crop = getPPTXImageCrop(200, 100, [[10, 20], [90, 80]], 96)
assert(crop.imageWidth === 200 / 96, 'crop retains the element width')
assert(crop.imageHeight === 100 / 96, 'crop retains the element height')
assert(crop.crop.l === 10 && crop.crop.r === 10, 'horizontal crop uses percentages')
assert(crop.crop.t === 20 && crop.crop.b === 20, 'vertical crop uses percentages')

// A repeated sweep flag in old artwork should still yield editable curves.
const orbit = 'M2 5 A4 3 30 0 1 10 5 A4 3 30 0 1 2 5 Z'
const repeatedFlag = 'M2 5 A4 3 30 0 1 1 10 5 A4 3 30 0 1 1 2 5 Z'
const equalPoints = (a, b) => JSON.stringify(a) === JSON.stringify(b)
assert(equalPoints(pptxPathPoints(repeatedFlag), toPoints(orbit)), 'recover repeated sweep flags')
const valid = 'M0 0 a5 5 0 0 1 1 4 5 5 0 0 1 1 5 z'
assert(equalPoints(pptxPathPoints(valid), toPoints(valid)), 'preserve valid implicit relative arcs')
assert(equalPoints(pptxPathPoints('M0 0 L5 5 M4 2 C 3 M8 9 L10 12'), toPoints('M0 0 L5 5 M8 9 L10 12')),
  'isolate an unrecoverable subpath between independent moves')
assert(pptxPathPoints('M1 2 Q 3').length === 0, 'skip only broken geometry when no path can be recovered')

if (failures.length) {
  console.error('pptxUnit checks failed:\n' + failures.map(f => ` - ${f}`).join('\n'))
  process.exit(1)
}
console.log('pptxUnit checks passed')

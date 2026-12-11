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

if (failures.length) {
  console.error('pptxUnit checks failed:\n' + failures.map(f => ` - ${f}`).join('\n'))
  process.exit(1)
}
console.log('pptxUnit checks passed')

import {
  importOutlineFromPptx,
  outlineRadiusToPercent,
  outlineRadiusToPptxRectRadius,
  percentToOutlineRadius,
  resolveOutlineRadiusPx,
  roundedRectArcPath,
} from './elementOutline'

const box = { width: 200, height: 100 }

if (percentToOutlineRadius(20) !== 0.2) throw new Error('20% must store as pptxgenjs rectRadius 0.2')
if (percentToOutlineRadius(100) !== 1) throw new Error('100% is maximum rounding')

if (outlineRadiusToPptxRectRadius(0.2, box.width, box.height, 96) !== 10 / 96) {
  throw new Error('fraction radius must export as rectRadius in inches (10px / 96)')
}
if (outlineRadiusToPptxRectRadius(13, box.width, box.height, 96) !== 13 / 96) {
  throw new Error('legacy px must export as rectRadius in inches (13px / 96)')
}
if (outlineRadiusToPptxRectRadius(80, box.width, box.height, 96) !== 50 / 96) {
  throw new Error('excessive px radius must clamp to min(w,h)/2 in inches')
}

if (resolveOutlineRadiusPx(0.2, box.width, box.height) !== 10) {
  throw new Error('0.2 of max rounding on a 100-tall box is 10px')
}
if (resolveOutlineRadiusPx(13, box.width, box.height) !== 13) {
  throw new Error('legacy px must paint as px')
}

if (outlineRadiusToPercent(0.2, box.width, box.height) !== 20) {
  throw new Error('0.2 must display as 20%')
}

const imported = importOutlineFromPptx({
  shapType: 'roundRect',
  keypoints: { adj: 0.334 },
  width: 200,
  height: 100,
}, 1)
if (imported.radius !== 0.334) throw new Error('pptxtojson adj / 50000 must stay a 0–1 fraction')

const pill = roundedRectArcPath(200, 100, 50)
if (!pill.includes('A 50 50')) throw new Error('100% radius must use circular arcs')
if (pill.includes('Q')) throw new Error('rounded rect must not use quadratic chamfers')
if (/L 200 50 L 200 50/.test(pill)) throw new Error('100% radius must not emit a collapsed edge')

const squareCircle = roundedRectArcPath(100, 100, 50)
if (squareCircle.includes('L 50 0 L')) throw new Error('a fully rounded square is a circle (no top edge)')

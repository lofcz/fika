import type { ImageClipDataRange } from '@/types/slides';
import { normalizeImageClipRange } from '@/utils/imageClip';

export const PPTX_PX_PER_INCH = 96;
export const PPTX_POINTS_PER_INCH = 72;
export const PPTX_PX_PER_POINT = PPTX_PX_PER_INCH / PPTX_POINTS_PER_INCH;
export const getPPTXImportScale = (sourceWidth: number, targetViewportSize?: number) => {
  if (targetViewportSize !== undefined) return targetViewportSize / sourceWidth;
  return PPTX_PX_PER_POINT;
};

/**
 * Convert editor-px crop range (percentages) into exact box dimensions (inches)
 * plus percent crop insets (`{ l, t, r, b }` in 0–100) for pptxgenjs-plus `options.crop`.
 * Keeping `imageWidth`/`imageHeight` at the exact element box prevents `<a:ext>` inflation
 * when emitting `<a:srcRect>` + `<a:stretch><a:fillRect/></a:stretch>`.
 * `pxPerInch` defaults to 96; pass the export `ratioPx2Inch` when the deck viewport is scaled.
 */
export const getPPTXImageCrop = (width: number, height: number, range: ImageClipDataRange, pxPerInch: number = PPTX_PX_PER_INCH) => {
  const [[startX, startY], [endX, endY]] = normalizeImageClipRange(range);
  const clampPct = (v: number) => Math.max(0, Math.min(100, v));
  return {
    imageWidth: width / pxPerInch,
    imageHeight: height / pxPerInch,
    crop: {
      l: clampPct(startX),
      t: clampPct(startY),
      r: clampPct(100 - endX),
      b: clampPct(100 - endY),
    },
  };
};

import { useLayoutEffect, useState } from 'react'
import {
  getCachedImageBitmap,
  getCachedPreviewImageBitmap,
  loadImageBitmap,
  loadPreviewImageBitmap,
} from '@/utils/imageBitmapCache'

export type ImageBitmapLoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

/**
 * The cache owns the bitmap and may close it as soon as a slide changes.
 * Paint a borrowed bitmap in the same turn as the lookup. Only the canvas
 * pixels and the load status survive across React commits.
 */
export function useImageBitmap(src: string, paint: (bitmap: ImageBitmap) => void): ImageBitmapLoadStatus {
  const [result, setResult] = useState<{ src: string; status: 'loaded' | 'error' }>()

  useLayoutEffect(() => {
    if (!src) return
    let cancelled = false
    const load = async () => {
      // Preview lookups also hit a cached full image. Re-read after each
      // asynchronous decode so an evicted result never crosses into a draw.
      if (!getCachedPreviewImageBitmap(src)) await loadPreviewImageBitmap(src)
      if (cancelled) return
      const full = getCachedImageBitmap(src)
      const first = full ?? getCachedPreviewImageBitmap(src)
      if (first) {
        paint(first)
        setResult({ src, status: 'loaded' })
      }
      if (full) return

      await loadImageBitmap(src)
      if (cancelled) return
      const bitmap = getCachedImageBitmap(src)
      if (bitmap) paint(bitmap)
      if (!first) setResult({ src, status: bitmap ? 'loaded' : 'error' })
    }
    void load()
    return () => { cancelled = true }
  }, [src, paint])

  if (!src) return 'idle'
  return result?.src === src ? result.status : 'loading'
}

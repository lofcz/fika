import { useCallback, useEffect, useState } from 'react'
import { selectCurrentSlide, useMainStore, useSlidesStore } from '@/store'
import type { PPTAudioElement, PPTVideoElement } from '@/types/slides'
import { isElementSelectable } from '@/utils/selection'

export default function useMediaPoster(element: PPTVideoElement | PPTAudioElement, ownerSlideId?: string) {
  const { id, type, src, poster } = element
  const color = element.type === 'audio' ? element.color : undefined
  const slideId = useSlidesStore(state => ownerSlideId ?? selectCurrentSlide(state)?.id)
  const [synthesizing, setSynthesizing] = useState(false)

  // A delayed frame or waveform belongs to the source that requested it.
  // Never replace a supplied cover or redirect a capture to a new selection.
  const persistPoster = useCallback((next: string) => {
    const store = useSlidesStore.getState()
    const slide = store.slides.find(slide => slide.id === slideId)
    const current = slide?.elements.find(item => item.id === id)
    if (!slide || current?.type !== type || current.src !== src || current.poster ||
        !isElementSelectable(current, slide.elements, useMainStore.getState().hiddenElementIdList)) return
    store.updateElement({ id, slideId, props: { poster: next } })
  }, [slideId, id, type, src])

  useEffect(() => {
    if (type !== 'audio' || !src || poster) {
      setSynthesizing(false)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    setSynthesizing(true)
    void (async () => {
      try {
        const { synthesizeMediaPoster } = await import('@/utils/mediaPoster')
        if (signal.aborted) return
        const result = await synthesizeMediaPoster({ kind: type, src, color, signal })
        if (result && !signal.aborted) persistPoster(result)
      } catch {
        // A missing waveform does not prevent playback.
      } finally {
        if (!signal.aborted) setSynthesizing(false)
      }
    })()
    return () => controller.abort()
  }, [type, src, poster, color, persistPoster])

  return { synthesizing, persistPoster }
}

import { useEffect } from 'react'
import { useSlidesStore } from '@/store'
import { syncImageBitmapsToSlides } from '@/utils/imageBitmapCache'

/** One document owns the cache, regardless of how many canvases display it. */
export function useImageBitmapCache() {
  useEffect(() => {
    syncImageBitmapsToSlides(useSlidesStore.getState().slides)
    return useSlidesStore.subscribe((state, previous) => {
      if (state.slides !== previous.slides) syncImageBitmapsToSlides(state.slides)
    })
  }, [])
}

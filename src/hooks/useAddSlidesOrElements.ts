import { frameDescendantIds } from '@/utils/nestedFrames'
import { selectInsertedElements } from '@/utils/selectInsertedElements'
import { useSlidesStore, selectCurrentSlide } from '@/store'
import type { AddSlideOptions } from '@/store/slides'
import type { PPTElement, Slide } from '@/types/slides'
import { copyElements, copySlides } from '@/utils/copySlides'
import { getElementRange } from '@/utils/element'
import useHistorySnapshot, { getHistorySnapshot } from '@/hooks/useHistorySnapshot'

export function createAddSlidesOrElements(addHistorySnapshot = getHistorySnapshot().addHistorySnapshot) {

  const addElementsFromData = (elements: PPTElement[]) => {
    const currentSlide = selectCurrentSlide(useSlidesStore.getState())
    if (!currentSlide || !elements.length) return
    const ids = frameDescendantIds(currentSlide.elements, elements.map(e => e.id))
    const missing = currentSlide.elements.filter(e => ids.includes(e.id) && !elements.some(copy => copy.id === e.id))
    const firstElement = elements[0]
    let offset = 0
    let lastSameElement: PPTElement | undefined
    do {
      lastSameElement = currentSlide.elements.find(el => {
        if (el.type !== firstElement.type) return false
        const { minX: oMinX, maxX: oMaxX, minY: oMinY, maxY: oMaxY } = getElementRange(el)
        const { minX: nMinX, maxX: nMaxX, minY: nMinY, maxY: nMaxY } = getElementRange({
          ...firstElement,
          left: firstElement.left + offset,
          top: firstElement.top + offset,
        })
        if (oMinX === nMinX && oMaxX === nMaxX && oMinY === nMinY && oMaxY === nMaxY) return true
        return false
      })
      if (lastSameElement) offset += 10
    } while (lastSameElement)
    const copy = copyElements([...elements, ...missing], [], { offset })
    useSlidesStore.getState().addElement(copy.elements)
    selectInsertedElements(copy.elements.map(el => el.id))
    addHistorySnapshot()
  }

  const addSlidesFromData = (slides: Slide[], options?: AddSlideOptions) => {
    const { slides: cloned } = copySlides(slides, { preserveExternalSlideLinks: false })
    // Workspace annotations belong to the workspace, not a pasted page.
    for (const slide of cloned) delete slide.workspaceLabels
    useSlidesStore.getState().addSlide(cloned, options)
    addHistorySnapshot()
  }

  return {
    addElementsFromData,
    addSlidesFromData,
  }
}

export default () => {
  const { addHistorySnapshot } = useHistorySnapshot()
  return createAddSlidesOrElements(addHistorySnapshot)
}

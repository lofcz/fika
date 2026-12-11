import type { PPTElement, Slide } from '@/types/slides'
import { normalizeTextBox } from './textInset'

/** Editor history and selectors rely on the identity of unchanged branches. */
function mapChanged<T>(items: T[], transform: (item: T, index: number) => T): T[] {
  let result = items
  for (let i = 0; i < items.length; i++) {
    const next = transform(items[i], i)
    if (next === items[i]) continue
    if (result === items) result = items.slice()
    result[i] = next
  }
  return result
}

/** Apply storage rules to a complete element, including after merging a patch. */
export function normalizeSlideElement(element: PPTElement): PPTElement {
  if (element.type === 'text') return normalizeTextBox(element)
  if (element.type === 'shape' && element.text) {
    const text = normalizeTextBox(element.text)
    if (text !== element.text) return { ...element, text }
  }
  return element
}

/** Only a partial source edit can make an inherited poster stale. A complete
 * document (including undo) already owns the correct poster for each source. */
export function applyElementPatch(element: PPTElement, patch: Partial<PPTElement>): PPTElement {
  const next = { ...element, ...patch } as PPTElement
  if ((next.type === 'video' || next.type === 'audio') && 'src' in element &&
      next.src !== element.src && !('poster' in patch)) {
    next.poster = ''
  }
  return normalizeSlideElement(next)
}

function normalizeSlideContent(slide: Slide): Slide {
  const elements = mapChanged(slide.elements ?? [], normalizeSlideElement)
  return elements === slide.elements ? slide : { ...slide, elements }
}

/** Text edits, layout commits and reveal frames usually keep the same owners. */
export function normalizeSlideUpdate(deck: readonly Slide[], previous: Slide, next: Slide): Slide {
  if (next.elements?.length === previous.elements.length &&
      next.elements.every((el, i) => el.id === previous.elements[i].id)) {
    return normalizeSlideContent(next)
  }
  const others = deck.filter(slide => slide !== previous)
  return normalizeSlides([next], others)[0]
}

function nextElementId(id: string, slideId: string, taken: Set<string>) {
  const base = `${id}-${slideId}`
  let next = base
  for (let n = 2; taken.has(next); n++) next = `${base}-${n}`
  taken.add(next)
  return next
}

/**
 * A deck owns its element ids. Reserve all authored ids before assigning any
 * new ones so even a later slide keeps its original id. On insertion the
 * existing slides always win, regardless of the insertion position.
 */
export function normalizeSlides(slides: Slide[], existing: readonly Slide[] = []): Slide[] {
  const taken = new Set<string>()
  for (const slide of existing) for (const el of slide.elements) taken.add(el.id)
  const conflicts = slides.map(slide => {
    let repeated: Set<number> | undefined
    slide.elements?.forEach(({ id }, index) => {
      if (taken.has(id)) (repeated ??= new Set()).add(index)
      else taken.add(id)
    })
    return repeated
  })

  return mapChanged(slides, (slide, index) => {
    const repeated = conflicts[index]
    if (!repeated) return normalizeSlideContent(slide)
    const source = slide.elements

    // References can precede their frame. Resolve them against the first
    // occurrence on this slide, even if an old file repeats an id locally.
    const local = new Map<string, string>()
    const ids = source.map(({ id }, i) => {
      const next = repeated.has(i) ? nextElementId(id, slide.id, taken) : id
      if (!local.has(id)) local.set(id, next)
      return next
    })
    const elements = mapChanged(source, (element, i) => {
      const next = normalizeSlideElement(element)
      const parentFrameId = local.get(element.parentFrameId) ?? element.parentFrameId
      if (next.id === ids[i] && next.parentFrameId === parentFrameId) return next
      return { ...next, id: ids[i], ...(parentFrameId ? { parentFrameId } : {}) }
    })
    const remap = <T extends { elId?: string }>(item: T): T => {
      const elId = local.get(item.elId)
      return elId && elId !== item.elId ? { ...item, elId } : item
    }
    return {
      ...slide, elements,
      ...(slide.animations && { animations: mapChanged(slide.animations, remap) }),
      ...(slide.notes && { notes: mapChanged(slide.notes, remap) }),
    }
  })
}

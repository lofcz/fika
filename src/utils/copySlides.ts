import { nanoid } from 'nanoid'
import type { PPTAnimation, PPTElement, Slide } from '@/types/slides'
import { clonePlain } from './clonePlain'

type IdMap = Record<string, string>
type CopyOptions = {
  createId?: (kind: string) => string
  preserveExternalSlideLinks?: boolean
}
type ElementCopyOptions = CopyOptions & {
  slideIdMap?: IdMap
  offset?: number | { left?: number; top?: number }
}

const randomId = () => nanoid(10)
const idMap = (): IdMap => Object.create(null)

function recordFirstIds(target: IdMap, source: IdMap) {
  for (const id of Object.keys(source)) target[id] ??= source[id]
}

/** Copy one group of elements. Frames and animation targets are local to it. */
export function copyElements(source: PPTElement[], animations: PPTAnimation[] = [], options: ElementCopyOptions = {}) {
  const { createId = randomId, offset, slideIdMap, preserveExternalSlideLinks = true } = options
  const dx = typeof offset === 'number' ? offset : offset?.left ?? 0
  const dy = typeof offset === 'number' ? offset : offset?.top ?? 0
  const elementIdMap = idMap()
  const groupIdMap = idMap()
  const animationIdMap = idMap()

  // Assign every copy an id before resolving forward references. If an old
  // slide repeats an id, links still point at its first occurrence.
  const elements = source.map(item => {
    const element = clonePlain(item)
    element.id = createId('el')
    elementIdMap[item.id] ??= element.id
    if (item.groupId) {
      groupIdMap[item.groupId] ??= createId('group')
      element.groupId = groupIdMap[item.groupId]
    }
    if (dx) element.left += dx
    if (dy) element.top += dy
    if (element.type === 'table') {
      for (const row of element.data) for (const cell of row) cell.id = createId('cell')
    }
    if (element.link?.type === 'slide') {
      const target = element.link.target
      if (slideIdMap && Object.hasOwn(slideIdMap, target)) element.link.target = slideIdMap[target]
      else if (!preserveExternalSlideLinks) delete element.link
    }
    return element
  })
  for (const element of elements) {
    if (!element.parentFrameId) continue
    const parent = elementIdMap[element.parentFrameId]
    if (parent) element.parentFrameId = parent
    else delete element.parentFrameId
  }
  const copiedAnimations = animations.flatMap(item => {
    const elId = elementIdMap[item.elId]
    if (!elId) return []
    const id = createId('anim')
    animationIdMap[item.id] ??= id
    return [{ ...clonePlain(item), id, elId }]
  })
  return { elements, animations: copiedAnimations, elementIdMap, groupIdMap, animationIdMap }
}

/** Copy a batch together. Only slide links and sections cross page boundaries. */
export function copySlides(source: Slide[], options: CopyOptions = {}) {
  const { createId = randomId, preserveExternalSlideLinks = true } = options
  const slideIdMap = idMap()
  const sectionIdMap = idMap()
  const elementIdMap = idMap()
  const groupIdMap = idMap()
  const animationIdMap = idMap()
  const ids = source.map(slide => {
    const id = createId('slide')
    slideIdMap[slide.id] ??= id
    return id
  })

  const slides = source.map(({ elements, animations, ...metadata }, index): Slide => {
    const copy = copyElements(elements, animations, { createId, slideIdMap, preserveExternalSlideLinks })
    const slide: Slide = { ...clonePlain(metadata), id: ids[index], elements: copy.elements }
    if (animations) slide.animations = copy.animations
    for (const note of slide.notes ?? []) {
      note.id = createId('note')
      if (note.elId) note.elId = copy.elementIdMap[note.elId]
      for (const reply of note.replies ?? []) reply.id = createId('reply')
    }
    for (const guide of slide.guides ?? []) guide.id = createId('guide')
    for (const label of slide.workspaceLabels ?? []) {
      label.id = createId('label')
      if (label.pageIds) {
        label.pageIds = label.pageIds.flatMap(id => slideIdMap[id] ?? (preserveExternalSlideLinks ? id : []))
      }
    }
    const section = slide.sectionTag
    if (section) {
      sectionIdMap[section.id] ??= createId('section')
      section.id = sectionIdMap[section.id]
    }

    // These maps describe the result to the caller. Never feed an earlier
    // slide's mapping into the next slide's copy.
    recordFirstIds(elementIdMap, copy.elementIdMap)
    recordFirstIds(groupIdMap, copy.groupIdMap)
    recordFirstIds(animationIdMap, copy.animationIdMap)
    return slide
  })
  return { slides, slideIdMap, elementIdMap, groupIdMap, animationIdMap }
}

import { describe, expect, it } from '@rstest/core'
import type { PPTElement, Slide } from '../src/types/slides'
import { normalizeSlides } from '../src/utils/slideModel'
import { copyElements, copySlides } from '../src/utils/copySlides'
import { useSlidesStore } from '../src/store'

const shape = (id: string, left: number, top = 0): PPTElement => ({
  id, type: 'shape', left, top, width: 100, height: 80, rotate: 0, viewBox: [100, 80], path: 'M0 0H100V80H0Z', fill: '#123456', fixedRatio: false,
} as PPTElement)

describe('normalizeSlides', () => {
  it('returns the same array when ids are unique', () => {
    const slides = [{ id: 's1', elements: [shape('a', 0)] }, { id: 's2', elements: [shape('b', 0)] }] as Slide[]
    expect(normalizeSlides(slides)).toBe(slides)
  })

  it('gives later repeats deterministic slide-scoped ids and remaps references', () => {
    const slides = [
      { id: 's1', elements: [shape('a', 0), shape('b', 0)] },
      { id: 's2', elements: [shape('a', 0), { ...shape('b', 0), parentFrameId: 'a' }], animations: [{ id: 'an', elId: 'a', effect: 'fadeIn', type: 'in', duration: 500, trigger: 'click' }] },
    ] as Slide[]
    const once = normalizeSlides(slides)
    const twice = normalizeSlides(slides)
    expect(once[0]).toBe(slides[0])
    expect(once[1].elements.map(el => el.id)).toEqual(['a-s2', 'b-s2'])
    expect(once[1].elements[1].parentFrameId).toBe('a-s2')
    expect(once[1].animations?.[0].elId).toBe('a-s2')
    expect(twice[1].elements.map(el => el.id)).toEqual(['a-s2', 'b-s2'])
    expect(normalizeSlides(once)).toBe(once)
  })

  it('reserves future ids and keeps forward references local to the first matching frame', () => {
    const untouched = shape('other', 0)
    const slides: Slide[] = [
      { id: 's1', elements: [shape('a', 0)] },
      { id: 's2', elements: [{ ...shape('child', 0), parentFrameId: 'a' }, shape('a', 0), shape('a', 10), untouched],
        notes: [{ id: 'note', elId: 'a', content: 'Test', time: 0, user: 'Test' }] },
      { id: 's3', elements: [shape('a-s2', 0)] },
    ]
    const saved = structuredClone(slides)
    const next = normalizeSlides(slides)
    expect(slides).toEqual(saved)
    expect(next[1].elements.map(el => el.id)).toEqual(['child', 'a-s2-2', 'a-s2-3', 'other'])
    expect(next[1].elements[0].parentFrameId).toBe('a-s2-2')
    expect(next[1].notes?.[0].elId).toBe('a-s2-2')
    expect(next[1].elements[3]).toBe(untouched)
    expect(next[2]).toBe(slides[2])
    expect(normalizeSlides(next)).toBe(next)
  })

  it('assigns ids to new elements without taking ownership away from previously stored ones', () => {
    const store = useSlidesStore.getState()
    const first = { id: 'first', elements: [shape('a', 0)] }
    store.applyDocument({ slides: [first, { id: 'page', elements: [shape('b', 1)] }], slideIndex: 0 }, { clone: false })
    const incoming = [shape('b', 10), shape('a', 20)]
    const inserted = store.addElement(incoming, { slideId: 'page', index: 0 })
    expect(inserted.map(el => el.id)).toEqual(['b-page', 'a-page'])
    expect(incoming.map(el => el.id)).toEqual(['b', 'a'])
    expect(useSlidesStore.getState().slides[1].elements.map(el => el.id)).toEqual(['b-page', 'a-page', 'b'])
    store.updateSlide({ elements: [shape('a', 30), shape('a', 25)] }, 'page')
    expect(useSlidesStore.getState().slides[1].elements.map(el => el.id)).toEqual(['a-page', 'a-page-2'])
    expect(useSlidesStore.getState().slides[0]).toBe(first)
    expect(useSlidesStore.getState().slideIndex).toBe(0)
  })

  it('preserves ownership when inserting before an existing slide or replacing a page', () => {
    const store = useSlidesStore.getState()
    const original = { id: 'old', elements: [shape('a', 0)] }
    store.setSlides([original], undefined, { clone: false })
    store.addSlide({ id: 'new', elements: [shape('a', 10)] }, { index: 0, select: false })
    expect(useSlidesStore.getState().slides[1]).toBe(original)
    expect(useSlidesStore.getState().slideIndex).toBe(1)
    expect(useSlidesStore.getState().slides[0].elements[0].id).toBe('a-new')
    store.replaceSlide({ id: 'new', elements: [shape('a-new', 20), shape('a', 0)] }, 'new')
    expect(useSlidesStore.getState().slides[0].elements.map(el => el.id)).toEqual(['a-new', 'a-new-2'])
    expect(useSlidesStore.getState().slides[1]).toBe(original)
  })
})

describe('media source updates', () => {
  it('invalidates an old cover only for a new source without its own poster, even off screen', () => {
    const store = useSlidesStore.getState()
    const base = { left: 0, top: 0, width: 200, height: 100, rotate: 0, autoplay: false, src: 'first', poster: 'cover' }
    store.setSlides([{ id: 'active', elements: [] }, { id: 'media', elements: [
      { ...base, id: 'video', type: 'video' },
      { ...base, id: 'audio', type: 'audio', fixedRatio: false, color: '#000000', loop: false },
    ] }])
    const target = { slideId: 'media', id: ['video', 'audio'] }
    const media = () => useSlidesStore.getState().slides[1].elements
    store.updateElement({ ...target, props: { src: 'first', top: 20 } })
    for (const element of media()) expect(element).toMatchObject({ src: 'first', poster: 'cover' })
    store.updateElement({ ...target, props: { src: 'second' } })
    for (const element of media()) expect(element).toMatchObject({ src: 'second', poster: '' })
    store.updateElement({ ...target, props: { src: 'third', poster: 'art' } })
    for (const element of media()) expect(element).toMatchObject({ src: 'third', poster: 'art' })
  })
})

describe('copying slides and elements', () => {
  it('scopes frame, group, note and animation ids to each page, and links to the whole batch', () => {
    const source = ['one', 'two'].map((id, i): Slide => ({
      id, elements: [
        { ...shape('child', 40), parentFrameId: 'frame', groupId: 'pair', link: { type: 'slide', target: i ? 'one' : 'two' } },
        { ...shape('frame', 10), groupId: 'pair', link: { type: 'slide', target: 'external' } },
      ],
      animations: [{ id: 'anim', elId: 'child', effect: 'fadeIn', type: 'in', duration: 500, trigger: 'click' }],
      notes: [{ id: 'note', elId: 'frame', content: 'Hello', user: 'Test', time: 0 }],
      sectionTag: { id: 'chapter' },
    }))
    const before = structuredClone(source)
    const { slides, elementIdMap, groupIdMap, animationIdMap } = copySlides(source, { preserveExternalSlideLinks: false })
    expect(elementIdMap.child).toBe(slides[0].elements[0].id)
    expect(groupIdMap.pair).toBe(slides[0].elements[0].groupId)
    expect(animationIdMap.anim).toBe(slides[0].animations?.[0].id)
    expect(source).toEqual(before)
    expect(new Set(slides.flatMap(slide => slide.elements.map(el => el.id))).size).toBe(4)
    for (const [i, slide] of slides.entries()) {
      const [child, frame] = slide.elements
      expect(child.parentFrameId).toBe(frame.id)
      expect(child.groupId).toBe(frame.groupId)
      expect(child.link?.target).toBe(slides[1 - i].id)
      expect(frame.link).toBeUndefined()
      expect(slide.notes?.[0].elId).toBe(frame.id)
      expect(slide.animations?.[0].elId).toBe(child.id)
    }
    expect(slides[0].elements[0].groupId).not.toBe(slides[1].elements[0].groupId)
    expect(slides[0].animations?.[0].id).not.toBe(slides[1].animations?.[0].id)
    expect(slides[0].sectionTag?.id).toBe(slides[1].sectionTag?.id)
    expect(slides[0].sectionTag?.id).not.toBe('chapter')
  })

  it('offsets detached copies and leaves external slide links intact by default', () => {
    const child = { ...shape('child', 7), parentFrameId: 'frame', link: { type: 'slide' as const, target: 'other' } }
    const { elements, elementIdMap } = copyElements([child], [], { offset: { left: 3, top: -4 } })
    expect(elements[0]).toMatchObject({ id: elementIdMap.child, left: 10, top: -4, link: child.link })
    expect(elements[0].parentFrameId).toBeUndefined()
    expect(child.parentFrameId).toBe('frame')
  })
})

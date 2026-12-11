import { describe, expect, it } from '@rstest/core'
import type { PPTShapeElement, PPTTextElement, Slide } from '../src/types/slides'
import { normalizeElement } from '../src/embed/agentic/helpers'
import { normalizeSlideElement, normalizeSlides } from '../src/utils/slideModel'
import { applyDocumentToStores } from '../src/embed/initialDocument'
import { useSlidesStore } from '../src/store'

const text = (inset: unknown): PPTTextElement => ({
  id: 't1', type: 'text', left: 0, top: 0, width: 300, height: 100, rotate: 0,
  content: '<p>x</p>', defaultFontName: 'Calibri', defaultColor: '#000000', inset,
} as unknown as PPTTextElement)

describe('text insets', () => {
  it('text.create stores an object inset as [top, right, bottom, left]', () => {
    const el = normalizeElement({ type: 'text', inset: { top: 1, left: 4, right: 2, bottom: 3 } } as never) as PPTTextElement
    expect(el.inset).toEqual([1, 2, 3, 4])
  })

  it('a shape text inset is stored as a tuple too', () => {
    const el = normalizeElement({ type: 'shape', viewBox: [100, 100], path: 'M0 0H100V100H0Z', fixedRatio: false, fill: '#fff', text: { content: '', defaultFontName: '', defaultColor: '#000', align: 'top', inset: 6 } } as never) as PPTShapeElement
    expect(el.text?.inset).toEqual([6, 6, 6, 6])
  })

  it('keeps stored tuples and elements without an inset as they are', () => {
    const stored = text([4, 8, 4, 8])
    const bare = text(undefined)
    expect(normalizeSlideElement(stored)).toBe(stored)
    expect(normalizeSlideElement(bare)).toBe(bare)
  })

  it('loading repairs a saved deck whose text box has an object inset', () => {
    const good = text([0, 0, 0, 0])
    const broken = { ...text({ top: 0, left: 0, right: 0, bottom: 0 }), id: 't2' }
    const slides = [
      { id: 's1', elements: [good] },
      { id: 's2', elements: [broken] },
    ] as unknown as Slide[]
    const repaired = normalizeSlides(slides)
    expect(repaired[0]).toBe(slides[0])
    expect((repaired[1].elements[0] as PPTTextElement).inset).toEqual([0, 0, 0, 0])
    expect(normalizeSlides(repaired)).toBe(repaired)
  })

  it('a mounted document reaches the editor store with tuple insets', () => {
    const broken = text({ top: 0, left: 0, right: 0, bottom: 0 })
    applyDocumentToStores({ title: 'deck', slides: [{ id: 's1', elements: [broken] }] as unknown as Slide[] })
    expect((useSlidesStore.getState().slides[0].elements[0] as PPTTextElement).inset).toEqual([0, 0, 0, 0])
  })

  it('accepts legacy input on every store write without modifying the caller', () => {
    const store = useSlidesStore.getState()
    const source = { id: 's1', elements: [text({ top: 0, right: 3, left: 7 })] }
    const original = structuredClone(source)
    const inset = () => (useSlidesStore.getState().slides[0].elements[0] as PPTTextElement).inset
    store.setSlides([source], undefined, { clone: false })
    expect(inset()).toEqual([0, 3, 10, 7])
    store.replaceSlide({ id: 's1', elements: [text([2, 4])] })
    expect(inset()).toEqual([2, 4, 2, 4])
    store.updateSlide({ elements: [text(0)] })
    expect(inset()).toEqual([0, 0, 0, 0])
    store.updateElement({ id: 't1', props: { inset: [5] } as never })
    expect(inset()).toEqual([5, 5, 5, 5])
    store.updateSlide({ elements: [] })
    store.addElement(source.elements)
    expect(inset()).toEqual([0, 3, 10, 7])
    store.setSlides([])
    store.addSlide(source)
    expect(inset()).toEqual([0, 3, 10, 7])
    expect(source).toEqual(original)
  })

  it('replaces an edited text box once and leaves the previous canvas snapshot intact', () => {
    const store = useSlidesStore.getState()
    const title = { ...text([0, 0, 0, 0]), fixedHeight: false }
    store.setSlides([{ id: 's1', elements: [title] }], undefined, { clone: false })
    const before = useSlidesStore.getState().slides[0]
    const lock = { id: title.id, props: { fixedHeight: true } }
    store.updateElement(lock)
    const after = useSlidesStore.getState().slides[0]
    expect(after.elements[0]).not.toBe(before.elements[0])
    expect(before.elements[0]).toMatchObject({ fixedHeight: false })
    expect(after.elements[0]).toMatchObject({ fixedHeight: true })
    store.updateElement(lock)
    expect(useSlidesStore.getState().slides[0]).toBe(after)
  })

  it('normalizes shape text after a partial update without changing other elements', () => {
    const store = useSlidesStore.getState()
    const shape = normalizeElement({ type: 'shape', viewBox: [100, 100], path: 'M0 0H100V100H0Z', fixedRatio: false, fill: '#fff' })
    const untouched = text([1, 2, 3, 4])
    store.setSlides([{ id: 's1', elements: [shape, untouched] }], undefined, { clone: false })
    const patch = { content: '<p>Shape</p>', inset: { top: 0, right: 6, bottom: 8, left: 4 } }
    store.updateElement({ id: shape.id, props: { text: patch } as never })
    const [changed, same] = useSlidesStore.getState().slides[0].elements
    expect((changed as PPTShapeElement).text).toEqual({ content: patch.content, inset: [0, 6, 8, 4] })
    expect(patch.inset.top).toBe(0)
    expect(same).toBe(untouched)
  })

  it('fills only missing or non-finite slots', () => {
    const sparse = [0]
    sparse[2] = NaN
    sparse[3] = 4
    expect((normalizeSlideElement(text(sparse)) as PPTTextElement).inset).toEqual([0, 10, 10, 4])
  })
})

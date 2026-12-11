import { describe, expect, it } from '@rstest/core'
import type { PPTShapeElement, PPTTextElement, Slide } from '../src/types/slides'
import { normalizeElement } from '../src/embed/agentic/helpers'
import { repairTextInsets, withStoredTextInsets } from '../src/utils/textInset'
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
    expect(withStoredTextInsets(stored)).toBe(stored)
    expect(withStoredTextInsets(bare)).toBe(bare)
  })

  it('loading repairs a saved deck whose text box has an object inset', () => {
    const good = text([0, 0, 0, 0])
    const broken = { ...text({ top: 0, left: 0, right: 0, bottom: 0 }), id: 't2' }
    const slides = [
      { id: 's1', elements: [good] },
      { id: 's2', elements: [good, broken] },
    ] as unknown as Slide[]
    const repaired = repairTextInsets(slides)
    expect(repaired[0]).toBe(slides[0])
    expect((repaired[1].elements[1] as PPTTextElement).inset).toEqual([0, 0, 0, 0])
    expect(repairTextInsets(repaired)).toBe(repaired)
  })

  it('a mounted document reaches the editor store with tuple insets', () => {
    const broken = text({ top: 0, left: 0, right: 0, bottom: 0 })
    applyDocumentToStores({ title: 'deck', slides: [{ id: 's1', elements: [broken] }] as unknown as Slide[] })
    expect((useSlidesStore.getState().slides[0].elements[0] as PPTTextElement).inset).toEqual([0, 0, 0, 0])
  })
})

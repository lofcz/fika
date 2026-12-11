import { describe, expect, it } from '@rstest/core'
import { Schema } from 'prosemirror-model'
import { EditorState } from 'prosemirror-state'
import { history, redo, undo } from 'prosemirror-history'
import { placeholderPromptSizeOf } from '@/configs/textPresets'
import { placeholderTypingStyle } from '@/utils/placeholderPaint'
import { placeholderFillPlugin } from '@/utils/prosemirror/plugins/placeholderFill'
import { schemaMarks, schemaNodes } from '@/utils/prosemirror/schema'

const schema = new Schema({ nodes: schemaNodes, marks: schemaMarks })
const title = { textType: 'title', placeholderFontSize: 66 }
const createState = (slot = title) => EditorState.create({
  schema,
  plugins: [history(), placeholderFillPlugin(() => placeholderTypingStyle(slot, '#314159'))],
})
const fontSize = (state: EditorState) => schema.marks.fontsize.isInSet(state.doc.firstChild!.firstChild!.marks)?.attrs.fontsize

describe('placeholder typography', () => {
  it('keeps prompt sizes out of the document and begins a new fill after clearing', () => {
    expect(placeholderPromptSizeOf(title)).toBe(36)
    let state = createState()
    state = state.apply(state.tr.insertText('Title'))
    expect(fontSize(state)).toBe('66px')
    state = state.apply(state.tr.addMark(1, 6, schema.marks.fontsize.create({ fontsize: '36px' })))
    expect(fontSize(state)).toBe('36px')
    state = state.apply(state.tr.delete(1, 6).setStoredMarks([]))
    state = state.apply(state.tr.insertText('Next'))
    expect(fontSize(state)).toBe('66px')
  })

  it('honors an explicit slot size, even if it matches the standard cover prompt', () => {
    for (const size of [28, 36, 44, 66]) {
      const state = createState({ ...title, placeholderFontSize: size })
      expect(fontSize(state.apply(state.tr.insertText('A')))).toBe(`${size}px`)
    }
  })

  it('retains authored marks on first paste and across undo and redo', () => {
    let state = createState()
    const size = schema.marks.fontsize.create({ fontsize: '36px' })
    const color = schema.marks.forecolor.create({ color: '#123456' })
    state = state.apply(state.tr.replaceSelectionWith(schema.text('Pasted', [size, color]), false))
    expect(fontSize(state)).toBe('36px')
    expect(schema.marks.forecolor.isInSet(state.doc.firstChild!.firstChild!.marks)?.attrs.color).toBe('#123456')
    const doc = state.doc
    expect(undo(state, tr => { state = state.apply(tr) })).toBe(true)
    expect(state.doc.textContent).toBe('')
    expect(redo(state, tr => { state = state.apply(tr) })).toBe(true)
    expect(state.doc.eq(doc)).toBe(true)
  })

  it('leaves externally loaded content as authored, including unmarked runs', () => {
    const state = createState()
    const tr = state.tr.insertText('Imported').setMeta('fikaSyncValue', true)
    const result = state.applyTransaction(tr)
    expect(result.transactions).toHaveLength(1)
    expect(result.state.doc.eq(tr.doc)).toBe(true)
  })
})

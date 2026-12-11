import type { PPTElement, Slide } from '@/types/slides'
import { isTableCellHtmlEcho, tableGridStructureEqual } from '@/views/components/element/TableElement/gridCompare'

const shallowChangedKeys = (prev: object, next: object): string[] => {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
  const changed: string[] = []
  for (const key of keys) {
    if ((prev as Record<string, unknown>)[key] !== (next as Record<string, unknown>)[key]) {
      changed.push(key)
    }
  }
  return changed
}

const isShapeTextContentOnly = (prev: PPTElement, next: PPTElement): boolean => {
  const prevText = 'text' in prev ? prev.text : undefined
  const nextText = 'text' in next ? next.text : undefined
  if (!nextText) return false
  if (!prevText) return true
  return shallowChangedKeys(prevText, nextText).every(key => key === 'content')
}

export const isContentLikeKey = (key: string, prev: PPTElement, next: PPTElement): boolean => {
  if (key === 'content') return true
  if (key === 'data') {
    if (prev.type === 'table' && next.type === 'table') return tableGridStructureEqual(prev.data, next.data) && isTableCellHtmlEcho(next.id, next.data)
    return true
  }
  if (key === 'text') return isShapeTextContentOnly(prev, next)
  return false
}

const isChromeKey = (key: string) => (
  key === 'height' || key === 'width' || key === 'fixedHeight' || key === 'vAlign'
)

export type ElementListSyncAction = 'replace' | 'skip' | 'patch-chrome'

type SlideElements = Pick<Slide, 'id' | 'elements'>

export const classifyElementListSync = (
  prev: SlideElements | undefined,
  next: SlideElements | undefined,
  editingId: string,
): ElementListSyncAction => {
  if (!next) return 'replace'
  if (!prev || prev.id !== next.id) return 'replace'
  if (prev.elements === next.elements) return 'skip'
  if (prev.elements.length !== next.elements.length) return 'replace'

  let changedIndex = -1
  for (let i = 0; i < next.elements.length; i++) {
    if (prev.elements[i].id !== next.elements[i].id) return 'replace'
    if (prev.elements[i] !== next.elements[i]) {
      if (changedIndex !== -1) return 'replace'
      changedIndex = i
    }
  }
  if (changedIndex === -1) return 'skip'

  const prevEl = prev.elements[changedIndex]
  const nextEl = next.elements[changedIndex]
  if (!editingId || nextEl.id !== editingId) return 'replace'

  const keys = shallowChangedKeys(prevEl, nextEl)
  if (keys.length === 0) return 'skip'
  if (keys.every(key => isContentLikeKey(key, prevEl, nextEl))) return 'skip'
  if (keys.every(key => isChromeKey(key) || isContentLikeKey(key, prevEl, nextEl))) return 'patch-chrome'
  return 'replace'
}

const patchEditingElementChrome = (list: PPTElement[], storeEl: PPTElement): PPTElement[] => {
  const index = list.findIndex(el => el.id === storeEl.id)
  if (index < 0) return list
  const el = list[index]
  const nextHeight = 'height' in storeEl ? storeEl.height : undefined
  const prevHeight = 'height' in el ? el.height : undefined
  const nextFixed = 'fixedHeight' in storeEl ? storeEl.fixedHeight : undefined
  const prevFixed = 'fixedHeight' in el ? el.fixedHeight : undefined
  const nextAlign = 'vAlign' in storeEl ? storeEl.vAlign : undefined
  const prevAlign = 'vAlign' in el ? el.vAlign : undefined
  if (
    el.width === storeEl.width
    && prevHeight === nextHeight
    && prevFixed === nextFixed
    && prevAlign === nextAlign
  ) return list
  const next = list.slice()
  const patched = {
    ...el,
    width: storeEl.width,
    ...(nextHeight !== undefined ? { height: nextHeight } : {}),
  } as PPTElement
  if (storeEl.type === 'text' && patched.type === 'text') {
    if (nextFixed) patched.fixedHeight = true
    else delete patched.fixedHeight
    if (nextAlign) patched.vAlign = nextAlign
    else delete patched.vAlign
  }
  next[index] = patched
  return next
}

/**
 * The active editor owns its draft. Ignore its text echoes and let geometry
 * through without feeding the draft back into ProseMirror. When ownership
 * changes, publish the complete stored element even if no further write occurs.
 */
export function createCanvasElementSelector() {
  let owner = ''
  let source: SlideElements | undefined
  let displayed: SlideElements | undefined

  return (slide: SlideElements | undefined, editingId: string) => {
    if (owner === editingId && source?.id === slide?.id && source?.elements === slide?.elements) return displayed

    const next = slide && { id: slide.id, elements: slide.elements }
    const action = owner === editingId ? classifyElementListSync(source, next, editingId) : 'replace'
    source = next
    owner = editingId

    if (action === 'replace' || !next || !displayed) displayed = next
    else if (action === 'patch-chrome') {
      const element = next.elements.find(el => el.id === editingId)
      if (element) displayed = { id: next.id, elements: patchEditingElementChrome(displayed.elements, element) }
    }
    return displayed
  }
}

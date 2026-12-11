import type { CSSPropertiesWithVars } from '@/types/css'
import type { PPTTextElement, TextAlign } from '@/types/slides'
import {
  isListPlaceholderType,
  placeholderAlignOf,
  placeholderBoxTypography,
  placeholderPromptSizeOf,
  placeholderTypedSizeOf,
  placeholderWeightOf,
} from '@/configs/textPresets'
import type { PlaceholderStyleOptions } from '@/utils/prosemirror/commands/applyPlaceholderStyles'
import { editorHtmlLooksEmpty } from '@/utils/prosemirror/commitPolicy'

export { isListPlaceholderType, placeholderAlignOf }

export const EMPTY_LIST_HTML = '<ul><li><p></p></li></ul>'
export const EMPTY_PARA_HTML = '<p></p>'

export const isEmptyRichText = (html?: string) => (
  !html || editorHtmlLooksEmpty(html)
)

export const isUnfilledPlaceholder = (el: { placeholder?: string; content?: string }) => (
  !!el.placeholder && isEmptyRichText(el.content)
)

/** Slide previews paint authored text only. Empty placeholder prompts stay on the canvas. */
export const shouldRasterPreviewText = (el: { placeholder?: string; content?: string }) => (
  !isUnfilledPlaceholder(el)
)

export const isListPlaceholder = (el: { placeholder?: string; textType?: string }) => (
  !!el.placeholder && isListPlaceholderType(el.textType)
)

const escapePromptText = (text: string) => text
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')

/**
 * Ghost prompt markup for previews that render unfilled placeholders (layout
 * picker cards). Typography mirrors the empty-phase CSS prompt: prompt size,
 * prompt weight, normal style, slot align, resolved placeholder ink.
 */
export const placeholderPromptHtml = (
  el: {
    placeholder?: string
    textType?: string
    placeholderFontSize?: number
    placeholderAlign?: TextAlign
  },
  color: string,
) => {
  const css = [
    `font-size:${placeholderPromptSizeOf(el)}px`,
    `font-weight:${placeholderWeightOf(el, true)}`,
    'font-style:normal',
    `text-align:${placeholderAlignOf(el)}`,
    `color:${color}`,
  ].join(';')
  const text = escapePromptText(el.placeholder || '')
  return isListPlaceholder(el)
    ? `<ul><li><p style="${css}">${text}</p></li></ul>`
    : `<p style="${css}">${text}</p>`
}

export const emptyPlaceholderHtml = (el: { placeholder?: string; textType?: string }) => (
  isListPlaceholder(el) ? EMPTY_LIST_HTML : EMPTY_PARA_HTML
)

export const placeholderTypingStyle = (
  el: {
    placeholderFontSize?: number
    placeholderAlign?: TextAlign
    placeholderBold?: boolean
    placeholderItalic?: boolean
    defaultFontName?: string
    textType?: string
  },
  color: string,
): PlaceholderStyleOptions => {
  return {
    fontSize: `${placeholderTypedSizeOf(el)}px`,
    align: placeholderAlignOf(el),
    color,
    fontName: el.defaultFontName || undefined,
    bold: el.textType !== 'title' && el.textType !== 'subtitle' && !!el.placeholderBold,
    italic: !!el.placeholderItalic,
  }
}

export const placeholderBoxVars = (
  el: PPTTextElement,
  empty: boolean,
  promptColor: string,
): CSSPropertiesWithVars => {
  const type = placeholderBoxTypography(el, empty)
  if (!el.placeholder) return type
  return {
    ...type,
    '--placeholder-prompt': JSON.stringify(el.placeholder),
    '--placeholder-color': promptColor,
  }
}

export const placeholderChrome = (input: {
  placeholder?: string
  empty: boolean
  editing: boolean
}) => {
  const has = !!input.placeholder
  const showPrompt = has && input.empty && !input.editing
  return {
    editorMounted: true,
    showPrompt,
    hidePrompt: !showPrompt,
  }
}

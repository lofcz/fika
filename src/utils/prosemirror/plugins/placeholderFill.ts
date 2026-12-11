import { isHistoryTransaction } from 'prosemirror-history'
import { Plugin } from 'prosemirror-state'
import type { PlaceholderStyleOptions } from '@/utils/prosemirror/commands/applyPlaceholderStyles'
import { paintFilledPlaceholderTr } from '@/utils/prosemirror/commands/applyPlaceholderStyles'

export const placeholderFillPlugin = (getOptions: () => PlaceholderStyleOptions | null) => (
  new Plugin({
    appendTransaction(transactions, oldState, newState) {
      // Only a new edit owns the transition from prompt to content. A
      // snapshot or store sync already contains the author's formatting.
      if (!transactions.some(tr => tr.docChanged && !tr.getMeta('fikaSyncValue') && !isHistoryTransaction(tr))) return null
      if (oldState.doc.textContent.trim().length > 0) return null
      if (newState.doc.textContent.trim().length === 0) return null
      const options = getOptions()
      if (!options) return null
      return paintFilledPlaceholderTr(newState.tr, newState.schema, options)
    },
  })
)

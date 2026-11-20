/** How many words the focused document's selection holds: the WORDS readout shows it as `selected / total`. */
import { create } from 'zustand'
import { wordsIn } from '@shared/counts'
import { session, useDocs } from './documents'

export const useSelection = create<{ words: number }>(() => ({ words: 0 }))

let detach: (() => void) | null = null

function follow(id: string | null): void {
  detach?.()
  detach = null
  useSelection.setState({ words: 0 })
  const s = session(id)
  if (!s) return
  const read = ({ transaction }: { transaction: { selectionSet: boolean; docChanged: boolean } }): void => {
    if (!transaction.selectionSet && !transaction.docChanged) return
    const { doc, selection } = s.editor.state
    const words = selection.empty ? 0 : wordsIn(doc.textBetween(selection.from, selection.to, ' ', ' '))
    if (words !== useSelection.getState().words) useSelection.setState({ words })
  }
  s.editor.on('transaction', read)
  detach = () => s.editor.off('transaction', read)
}

/** Follows the focused document's selection. Call once. */
export function installSelection(): void {
  follow(useDocs.getState().focused)
  useDocs.subscribe((st, prev) => {
    if (st.focused !== prev.focused) follow(st.focused)
  })
}

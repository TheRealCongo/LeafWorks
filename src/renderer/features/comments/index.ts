/** Comments: the commands (Ctrl+Alt+M adds one, Ctrl+Shift+M shows the panel) and the review store that follows the documents. */
import { installReview, addComment, showPanel, useReview } from '../../store/review'
import { setPage, usePages } from '../../store/pages'
import { useDocs } from '../../store/documents'
import { registerCommand } from '../../ui/registry'
import { focusedWord } from '../../store/words'
import { startWordComment } from '../../pages/write/WordComments'
import { installMentionRuns } from './mentionRun'

const hasDoc = (): boolean => !!useDocs.getState().focused

export function installComments(): void {
  installReview()
  installMentionRuns()
  registerCommand({
    id: 'review.addComment',
    label: 'Add a comment on the selected words',
    keys: 'Ctrl+Alt+M',
    group: 'Write',
    when: () => (hasDoc() || !!focusedWord()) && usePages.getState().page === 'write',
    why: 'Open a document on the Write page first.',
    // A Word document's comments go into the file itself (pages/write/WordComments.tsx).
    run: () => void (hasDoc() ? addComment() : startWordComment())
  })
  registerCommand({
    id: 'review.comments',
    label: 'Show or hide the Comments panel',
    keys: 'Ctrl+Shift+M',
    group: 'View',
    when: hasDoc,
    why: 'Open a document first.',
    run: () => {
      const onWrite = usePages.getState().page === 'write'
      if (!onWrite) setPage('write')
      showPanel(!onWrite || !useReview.getState().panelOpen)
    }
  })
}

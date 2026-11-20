import { MessagesSquare } from 'lucide-react'
import { CommentsPanel } from '../../features/comments/CommentsPanel'
import { useDocs } from '../../store/documents'
import { setMarkup, step, wireSuggestions } from '../../store/suggestions'
import { Pane } from '../../ui/Pane'
import { registerCommand, registerPage, registerPane } from '../../ui/registry'
import { ActivityPane } from './Activity'
import { ComparePane } from './Compare'
import { SuggestionsPane } from './Suggestions'
import './compare.css'
import './review.css'

registerPage({ id: 'review', label: 'Review', order: 30, key: 'Shift+3', icon: MessagesSquare })

/** The open document's comments, the same panel as beside the editor. */
function ThreadsPane(): JSX.Element {
  return (
    <Pane id="threads" title="Threads">
      <CommentsPanel />
    </Pane>
  )
}

registerPane({ page: 'review', id: 'threads', label: 'Threads', order: 10, width: 360, defaultVisible: true, Component: ThreadsPane })
registerPane({ page: 'review', id: 'suggestions', label: 'Suggestions', order: 15, width: 340, defaultVisible: true, Component: SuggestionsPane })
registerPane({ page: 'review', id: 'compare', label: 'Compare', order: 20, defaultVisible: true, Component: ComparePane })
registerPane({ page: 'review', id: 'activity', label: 'Activity', order: 30, width: 320, defaultVisible: true, Component: ActivityPane })

const hasDoc = (): boolean => !!useDocs.getState().focused
registerCommand({ id: 'suggestions.next', label: 'Go to the next suggestion', keys: 'Alt+F8', group: 'Write', when: hasDoc, why: 'Open a document first.', run: () => step(1) })
registerCommand({ id: 'suggestions.prev', label: 'Go to the previous suggestion', keys: 'Alt+Shift+F8', group: 'Write', when: hasDoc, why: 'Open a document first.', run: () => step(-1) })
registerCommand({ id: 'suggestions.markup.all', label: 'Suggestions: show all markup', group: 'View', run: () => setMarkup('all') })
registerCommand({ id: 'suggestions.markup.simple', label: 'Suggestions: simple markup, a bar in the margin', group: 'View', run: () => setMarkup('simple') })
registerCommand({ id: 'suggestions.markup.none', label: 'Suggestions: no markup, as if accepted', group: 'View', run: () => setMarkup('none') })
registerCommand({ id: 'suggestions.markup.original', label: 'Suggestions: original, as if rejected', group: 'View', run: () => setMarkup('original') })

wireSuggestions()

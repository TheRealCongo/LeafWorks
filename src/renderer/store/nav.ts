/** Moving around the focused document by the preflight issues: F8 and a click on ISSUES go to the next one. */
import { styleForDoc } from '@shared/styles/manifest'
import { shownFields } from '@shared/tg/cover'
import { issuesFor } from '../pages/proof/Preflight'
import { goToField } from '../pages/write/Cover'
import { COVER, currentDoc, focusDocument, info, revealBlock, session, useDocs } from './documents'
import { nextIssue } from './nextIssue'
import { notify } from './notices'

/** Focuses the next (1) or previous (-1) open document, round the ends: Ctrl+Tab, Ctrl+Shift+Tab and Ctrl+F6. */
export function cycleDocument(dir: 1 | -1): void {
  const { docs, focused } = useDocs.getState()
  if (docs.length < 2) return
  const at = Math.max(0, docs.findIndex((d) => d.id === focused))
  const id = docs[(at + dir + docs.length) % docs.length].id
  const inText = !document.activeElement || document.activeElement === document.body || !!document.activeElement.closest('.doc-surface')
  focusDocument(id)
  // The new document's editor takes the caret once the pane has shown it, if the caret was in the text before.
  if (inText) queueMicrotask(() => session(id)?.editor.view.focus())
}

/** The cover field F8 went to last, while the cover stays selected: the next F8 goes on from there. */
let coverAt: { doc: string; field: string } | null = null

/**
 * Moves the caret to the next issue and says what it is: the cover's fields first (a field typed on the cover, or one in
 * the Inspector), then the text's blocks. The issues are the ones the Preflight pane lists, in its order (source checks,
 * laid-out pages, the exported PDF; information is not counted), so F8 and the pane agree.
 */
export function goToNextIssue(): void {
  const id = useDocs.getState().focused
  const doc = id ? currentDoc(id) : null
  // Until the first preflight has run there is nothing to go to.
  if (!id || !doc || !info(id)?.issues) return
  const issues = issuesFor(id)
    .filter((i) => i.severity !== 'info')
    .map((i) => ({ at: { id: i.id ?? '', label: i.field }, message: i.message }))
  if (!issues.length) {
    notify('ok', 'No issues. Preflight found nothing to fix.')
    return
  }
  const selected = useDocs.getState().selected
  const field = selected === COVER && coverAt?.doc === id ? coverAt.field : undefined
  const next = nextIssue(issues, doc.blocks.map((b) => b.id), selected, { fields: ['style', ...shownFields(styleForDoc(doc))], field })
  if (!next) {
    notify('info', `${issues.length === 1 ? 'The issue is' : 'The issues are'} not tied to a block of the text: ${issues[0].message}`)
    return
  }
  if (next.issue.at.id === COVER) {
    coverAt = { doc: id, field: next.issue.at.label ?? '' }
    goToField(id, next.issue.at.label ?? '', next.issue.message)
  } else {
    coverAt = null
    revealBlock(next.issue.at.id, id)
  }
  notify('warn', `Issue ${next.number} of ${next.total}: ${next.issue.message}`)
}

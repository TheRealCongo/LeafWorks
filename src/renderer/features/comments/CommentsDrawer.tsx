/** The Comments panel beside the editor (Ctrl+Shift+M): the panel, under a head that closes it. */
import { X } from 'lucide-react'
import { showPanel, useReview } from '../../store/review'
import { CommentsPanel } from './CommentsPanel'

export function CommentsDrawer(): JSX.Element | null {
  const open = useReview((s) => s.panelOpen)
  if (!open) return null
  return (
    <aside className="comments-drawer" data-comments-drawer aria-label="Comments">
      <div className="drawer-head">
        <span className="cap">Comments</span>
        <button type="button" className="iconbtn" aria-label="Close the Comments panel" title="Close (Ctrl+Shift+M)" onClick={() => showPanel(false)}>
          <X />
        </button>
      </div>
      <CommentsPanel />
    </aside>
  )
}

import { X } from 'lucide-react'
import { dismiss, useNotices } from '../store/notices'

/** The notices from notify(), stacked above the status bar. */
export function Notices(): JSX.Element {
  const list = useNotices((s) => s.list)
  return (
    <div className="notices" role="status" aria-live="polite">
      {list.map((n) => (
        <div key={n.id} className={`toast ${n.kind}`} data-notice={n.kind}>
          <span className="text">{n.text}</span>
          {n.action && (
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                dismiss(n.id)
                n.action?.run()
              }}
            >
              {n.action.label}
            </button>
          )}
          <button type="button" className="iconbtn" aria-label="Dismiss" title="Dismiss" onClick={() => dismiss(n.id)}>
            <X />
          </button>
        </div>
      ))}
    </div>
  )
}

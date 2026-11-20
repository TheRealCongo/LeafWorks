import { X } from 'lucide-react'

export interface DocTab {
  id: string
  name: string
  /** Shown as the tooltip. */
  path: string | null
  dirty: boolean
}

export interface DocTabsProps {
  tabs: DocTab[]
  focused: string | null
  onFocus: (id: string) => void
  onClose: (id: string) => void
  /** What the tab strip is called for screen readers, and the attribute tests find tabs by. */
  label: string
  attr: 'data-doc-tab' | 'data-pdf-tab'
  /** The strip is hidden while fewer tabs than this are open. Write shows it from two documents, the PDF page from one. */
  from?: number
}

/** Tabs for open files, in a pane head or just under it. Shared by the Editor pane and the PDF Viewer pane. */
export function DocTabs({ tabs, focused, onFocus, onClose, label, attr, from = 2 }: DocTabsProps): JSX.Element | null {
  if (tabs.length < from) return null
  return (
    <div className="doc-tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <span key={t.id} className={t.id === focused ? 'doc-tab lit' : 'doc-tab'} role="tab" aria-selected={t.id === focused} {...{ [attr]: t.id }}>
          <button type="button" className="name" onClick={() => onFocus(t.id)} title={t.path ?? t.name}>
            {t.name}
            {t.dirty && <span className="dot" aria-label="unsaved"> ●</span>}
          </button>
          <button type="button" className="iconbtn" aria-label={`Close ${t.name}`} title="Close (Ctrl+W)" onClick={() => onClose(t.id)}>
            <X />
          </button>
        </span>
      ))}
    </div>
  )
}

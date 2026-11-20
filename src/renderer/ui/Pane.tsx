import type { ReactNode } from 'react'
import { PaneHead } from './PaneHead'

export interface PaneProps {
  /** The pane's id, as registered. */
  id: string
  title: string
  badge?: ReactNode
  /** Controls for the head's right side. */
  actions?: ReactNode
  /** Padding inside the body. */
  pad?: boolean
  children?: ReactNode
}

/** A pane: banded head, then a scrolling body. */
export function Pane({ id, title, badge, actions, pad, children }: PaneProps): JSX.Element {
  return (
    <section className="pane" data-pane={id} aria-label={title} tabIndex={-1}>
      <PaneHead title={title} badge={badge}>
        {actions}
      </PaneHead>
      <div className={pad ? 'pane-body pad' : 'pane-body'}>{children}</div>
    </section>
  )
}

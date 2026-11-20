import type { ReactNode } from 'react'

export interface PaneHeadProps {
  title: string
  /** A short value beside the title, in Spline Sans Mono (a count, a file name). */
  badge?: ReactNode
  /** Controls on the right of the head. */
  children?: ReactNode
  id?: string
}

/** A pane's banded head: the title, an optional badge, then controls on the right. */
export function PaneHead({ title, badge, children, id }: PaneHeadProps): JSX.Element {
  return (
    <div className="pane-head">
      <span className="title" id={id}>
        {title}
      </span>
      {badge !== undefined && badge !== null && <span className="badge">{badge}</span>}
      <span className="grow" />
      {children}
    </div>
  )
}

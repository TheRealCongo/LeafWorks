import type { Settings } from '@shared/api'

type Recent = Settings['recent']
export type RecentFilter = 'all' | 'doc' | 'pdf' | 'starred'

export const RECENT_FILTERS: { id: RecentFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'doc', label: 'Documents' },
  { id: 'pdf', label: 'PDFs' },
  { id: 'starred', label: 'Starred' }
]

/** The rows to show: those the filter lets through, starred ones first, each group in the order it was opened. */
export function visibleRecent(recent: Recent, filter: RecentFilter): Recent {
  const keep = recent.filter((r) => (filter === 'all' ? true : filter === 'starred' ? !!r.pinned : r.kind === filter))
  return [...keep.filter((r) => r.pinned), ...keep.filter((r) => !r.pinned)]
}

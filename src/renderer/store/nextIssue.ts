/** Anything that points at a block. */
interface Located {
  at: { id: string }
}

export interface NextIssue<T extends Located> {
  issue: T
  /** 1-based place in the walk (document order), and the number of issues listed. */
  number: number
  total: number
}

/**
 * The next issue after the block `from`, going on from the end to the first. `order` is the block ids in document
 * order. The issues may be listed in any order: they are walked in document order (the front matter first, then each
 * block's in the order given), and `number` is the place in that walk. Issues on the front matter, or on no block,
 * have nowhere to go and are skipped; null when no issue has a block.
 */
export function nextIssue<T extends Located>(issues: T[], order: string[], from: string | null): NextIssue<T> | null {
  const at = new Map(order.map((id, i) => [id, i]))
  const here = from === null ? -1 : (at.get(from) ?? -1)
  const walk = issues
    .map((issue, i) => ({ issue, i, pos: issue.at.id === 'meta' ? -1 : (at.get(issue.at.id) ?? Infinity) }))
    .sort((a, b) => (a.pos === b.pos ? a.i - b.i : a.pos < b.pos ? -1 : 1))
  const reachable = walk.filter((x) => x.pos >= 0 && x.pos < Infinity)
  if (!reachable.length) return null
  const next = reachable.find((x) => x.pos > here) ?? reachable[0]
  return { issue: next.issue, number: walk.indexOf(next) + 1, total: issues.length }
}

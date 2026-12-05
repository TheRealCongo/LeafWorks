import { META_ID } from '@shared/preflight/rules'

/** Anything that points at a block, or at a field of the cover (`at.id` 'meta', `at.label` the field). */
interface Located {
  at: { id: string; label?: string }
}

export interface NextIssue<T extends Located> {
  issue: T
  /** 1-based place in the walk (document order), and the number of issues listed. */
  number: number
  total: number
}

/** Where the walk stands on the cover: its fields in the order the cover shows them, and the one visited last. */
export interface CoverWalk {
  fields?: readonly string[]
  field?: string
}

/**
 * The next issue after `from` (a block id, 'meta' for the cover, or null), going on from the end to the first. `order`
 * is the block ids in document order. The issues may be listed in any order: they are walked in document order (the
 * cover first, field by field, then each block's in the order given), and `number` is the place in that walk. Issues
 * on a block that isn't there have nowhere to go and are skipped; null when no issue has anywhere to go.
 */
export function nextIssue<T extends Located>(issues: T[], order: string[], from: string | null, cover: CoverWalk = {}): NextIssue<T> | null {
  const at = new Map(order.map((id, i) => [id, i]))
  const fields = cover.fields ?? []
  const rank = (label: string | undefined): number => {
    const k = label === undefined ? -1 : fields.indexOf(label)
    return k < 0 ? fields.length : k
  }
  const place = (i: Located): [number, number] => (i.at.id === META_ID ? [-1, rank(i.at.label)] : [at.get(i.at.id) ?? Infinity, 0])
  const here: [number, number] =
    from === META_ID ? [-1, cover.field === undefined ? -1 : rank(cover.field)] : from !== null && at.has(from) ? [at.get(from)!, Infinity] : [-2, 0]
  const after = (p: [number, number]): boolean => p[0] > here[0] || (p[0] === here[0] && p[1] > here[1])
  const walk = issues
    .map((issue, i) => ({ issue, i, p: place(issue) }))
    .sort((a, b) => (a.p[0] === b.p[0] ? a.p[1] - b.p[1] || a.i - b.i : a.p[0] < b.p[0] ? -1 : 1))
  const reachable = walk.filter((x) => x.p[0] < Infinity)
  if (!reachable.length) return null
  const next = reachable.find((x) => after(x.p)) ?? reachable[0]
  return { issue: next.issue, number: walk.indexOf(next) + 1, total: issues.length }
}

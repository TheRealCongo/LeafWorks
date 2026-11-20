// Carry block ids from one version of a document to the next, so a reload or a merge keeps the cursor, the
// Outline's selection and anything else that names blocks by id.

import type { PressDoc } from './model'
import { contentKey } from './keys'

/**
 * `next` with ids taken from `prev` where a block has the same content, matched in document order (each prev
 * block at most once, and never out of order). Blocks with no match keep their new ids.
 */
export function carryIds(prev: PressDoc, next: PressDoc): PressDoc {
  const byKey = new Map<string, number[]>()
  prev.blocks.forEach((b, i) => {
    const k = `${b.type}\u0000${contentKey(b)}`
    const list = byKey.get(k)
    if (list) list.push(i)
    else byKey.set(k, [i])
  })
  let last = -1
  const used = new Set<string>()
  const blocks = next.blocks.map((b) => {
    const list = byKey.get(`${b.type}\u0000${contentKey(b)}`)
    if (!list) return b
    const i = list.find((x) => x > last)
    if (i === undefined) return b
    const id = prev.blocks[i].id
    if (used.has(id)) return b
    used.add(id)
    last = i
    return id === b.id ? b : { ...b, id }
  })
  return { ...next, blocks }
}

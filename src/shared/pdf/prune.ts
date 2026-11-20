// Dropping what nothing points to. pdf-lib writes every object it holds, including ones that were cut loose
// (a removed attachment, an old Info dictionary), so a tool that removes something from a file has to delete the
// objects as well, or the data stays in the bytes.

import { PDFArray, PDFDict, PDFRef, PDFStream } from 'pdf-lib'
import type { PDFDocument, PDFObject } from 'pdf-lib'

/**
 * Deletes every indirect object that can't be reached from the catalog, the Info dictionary or the Encrypt
 * dictionary. Returns how many it deleted.
 */
export function pruneUnreachable(doc: PDFDocument): number {
  const ctx = doc.context
  const seen = new Set<string>()
  const stack: PDFObject[] = []
  const trailer = ctx.trailerInfo
  for (const root of [trailer.Root, trailer.Info, trailer.Encrypt]) if (root) stack.push(root)
  while (stack.length > 0) {
    const o = stack.pop() as PDFObject
    if (o instanceof PDFRef) {
      if (seen.has(o.tag)) continue
      seen.add(o.tag)
      const target = ctx.lookup(o)
      if (target) stack.push(target)
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) stack.push(v)
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) stack.push(o.get(i))
    } else if (o instanceof PDFStream) {
      stack.push(o.dict)
    }
  }
  let removed = 0
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (seen.has(ref.tag)) continue
    ctx.delete(ref)
    removed++
  }
  return removed
}

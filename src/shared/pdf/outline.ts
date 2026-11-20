// Reading a PDF's outline (bookmarks) as a tree of titles and page numbers, through pdf.js.

import type { OutlineItem } from './finish'
import { withPdfJs, type OpenOptions } from './pdfjs'

type Dest = string | unknown[] | null | undefined
type RawItem = { title: string; dest?: Dest; items?: RawItem[] }

/**
 * The outline as pdf.js reads it. Entries whose destination can't be turned into a page are left out; their own
 * children move up a level, so nothing reachable is lost. A PDF without an outline gives an empty list.
 */
export async function readOutline(bytes: Uint8Array, opts: OpenOptions = {}): Promise<OutlineItem[]> {
  return withPdfJs(bytes, opts, async (doc) => {
    const raw = (await doc.getOutline().catch(() => null)) as RawItem[] | null
    if (!raw) return []
    const pageOf = async (dest: Dest): Promise<number> => {
      const explicit = typeof dest === 'string' ? await doc.getDestination(dest).catch(() => null) : dest
      if (!Array.isArray(explicit)) return 0
      const target = explicit[0]
      if (target && typeof target === 'object') {
        try {
          return (await doc.getPageIndex(target as Parameters<typeof doc.getPageIndex>[0])) + 1
        } catch {
          return 0
        }
      }
      return Number.isInteger(target) ? (target as number) + 1 : 0
    }
    const walk = async (items: RawItem[]): Promise<OutlineItem[]> => {
      const out: OutlineItem[] = []
      for (const it of items) {
        const kids = await walk(it.items ?? [])
        const page = await pageOf(it.dest)
        if (page > 0) out.push({ title: it.title, page, ...(kids.length ? { children: kids } : {}) })
        else out.push(...kids)
      }
      return out
    }
    return walk(raw)
  })
}

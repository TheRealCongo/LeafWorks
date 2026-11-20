// The pure parts of an export: the file name, and the bookmarks placed on the pages the render window reported.
import type { ExportOutlineItem } from '@shared/api'
import type { OutlineItem } from '@shared/pdf/finish'

/** A file name from a title: Windows' reserved characters and trailing dots or spaces removed. */
export function pdfName(title: string): string {
  const clean = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  const stem = clean && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) ? clean : 'Document'
  return `${stem}.pdf`
}

/** Bookmarks with the pages the render window reported. Entries whose page is unknown are left out. */
export function placeOutline(items: readonly ExportOutlineItem[], pages: Record<string, number>): OutlineItem[] {
  const out: OutlineItem[] = []
  for (const it of items) {
    const page = pages[it.id]
    if (!page) continue
    const children = placeOutline(it.children, pages)
    out.push(children.length ? { title: it.title, page, children } : { title: it.title, page })
  }
  return out
}

/** Every id in an outline, parents before children. */
export function flatIds(items: readonly ExportOutlineItem[]): string[] {
  return items.flatMap((i) => [i.id, ...flatIds(i.children)])
}

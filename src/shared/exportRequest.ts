// The request that exports a document to PDF (src/main/render/exportPdf.ts), built from a PressDoc. The Proof page
// (Ctrl+E), the command line and the agent tools all build it here, so they export the same thing.
import type { ExportOutlineItem, ExportRequest } from './api'
import { plainText } from './tg/inline'
import { getMeta } from './tg/model'
import type { PressDoc } from './tg/model'
import { toHtml } from './tg/html'
import { allStyles, releaseOf, styleForDoc, type StyleManifest } from './styles/manifest'
import { GENERATED_URL, generatedCss, type Sheet } from './styles/sheets'

/** Parts (front parts, chapters, appendixes) and their section bands, for the PDF's bookmarks. */
export function outlineSpec(doc: PressDoc): ExportOutlineItem[] {
  const out: ExportOutlineItem[] = []
  let part: ExportOutlineItem | null = null
  for (const b of doc.blocks) {
    if (b.type === 'front') {
      part = { id: b.id, title: b.which, children: [] }
      out.push(part)
    } else if (b.type === 'part') {
      part = { id: b.id, title: `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num} - ${b.title}`, children: [] }
      out.push(part)
    } else if (b.type === 'band') {
      const text = plainText(b.title)
      const item = { id: b.id, title: b.section && b.numeral ? `Section ${b.numeral} - ${text}` : text, children: [] }
      if (part) part.children.push(item)
      else out.push(item)
    }
  }
  return out
}

/** The style to export with: the one asked for by id, else the document's own. */
export function exportStyle(doc: PressDoc, styleId?: string): StyleManifest {
  if (!styleId) return styleForDoc(doc)
  const styles = allStyles()
  const found = styles.find((s) => s.id === styleId)
  if (!found) throw new Error(`There is no style "${styleId}". The styles are ${styles.map((s) => s.id).join(', ')}.`)
  return found
}

const A4_PT = 'size: 595.28pt 841.89pt'

export interface ExportInput {
  jobId: string
  docPath: string
  outPath?: string | null
  /** The file name without its extension: the title when the front matter has none. */
  fileStem: string
  bookmarks: boolean
  tagged: boolean
  /** Write PDF/A-2u. */
  pdfa?: boolean
  /** Paper size to print on, when it is not the style's own. */
  page?: 'letter' | 'a4'
}

/** `printCss` is the style's print.css text. */
export function buildExportRequest(doc: PressDoc, style: StyleManifest, printCss: string, input: ExportInput): ExportRequest {
  const title = getMeta(doc, 'title') ?? input.fileStem
  const sheets: Sheet[] = [
    { url: `press-res://styles/${style.id}/print.css`, text: printCss },
    { url: GENERATED_URL, text: generatedCss(style, doc) }
  ]
  if (input.page && input.page !== style.page.size) {
    sheets.push({ url: 'press-res://styles/page-size.css', text: `@page { ${input.page === 'a4' ? A4_PT : 'size: 612pt 792pt'}; }` })
  }
  return {
    jobId: input.jobId,
    docPath: input.docPath,
    ...(input.outPath ? { outPath: input.outPath } : {}),
    html: toHtml(doc, style),
    sheets,
    styleId: style.id,
    info: {
      title,
      subject: getMeta(doc, 'pdf_subject') ?? '',
      author: getMeta(doc, 'author') ?? '',
      keywords: getMeta(doc, 'keywords') ?? '',
      date: getMeta(doc, 'date') ?? null
    },
    name: title,
    outline: input.bookmarks ? outlineSpec(doc) : [],
    bookmarks: input.bookmarks,
    tagged: input.tagged,
    ...(input.pdfa ? { pdfa: true } : {}),
    unpublished: doc.blocks.flatMap((b) => (b.type === 'comment' || b.type === 'raw' ? [b.text] : [])),
    release: releaseOf(doc)
  }
}

/** Export is blocked when the style requires `release` and the document has none. The sentence says what to do. */
export function exportBlocked(doc: PressDoc, style: StyleManifest = styleForDoc(doc)): string | null {
  if (style.structure.requiredMeta.includes('release') && !getMeta(doc, 'release')) {
    return `The ${style.name} style needs a release before it can be exported: pick Public or Unit in the Inspector, under Release.`
  }
  return null
}

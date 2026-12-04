/**
 * PDF Tools › Convert to a Word document: the PDF read into Word blocks (src/shared/pdf/toWord.ts) becomes a new, unsaved
 * Word document on the Write page: Heading 1 to 3, paragraphs with bold and italic, bulleted and numbered lists, tabs
 * for columns, and each picture cut from the page drawn at 150 dpi.
 */
import type { JSONContent } from '@tiptap/core'
import { openWithPdfJs } from '@shared/pdf/pdfjs'
import { pdfToWord, type WordBlock, type WordRun } from '@shared/pdf/toWord'
import { bakedBytes, type PdfDoc } from '../../store/pdfs'
import { keepPicture, listFor, newWordDocument, pictureUrl, wordSession, type WordSession } from '../../store/words'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { runWithProgress } from '../../store/progress'
import { drawPage } from './renderPage'

const PICTURE_DPI = 150

/** A picture's pixels: the page drawn once, then the picture's box cut out of it as a PNG. */
async function cutPicture(page: { png: Uint8Array; widthPx: number; heightPt: number; widthPt: number }, rect: { x: number; y: number; w: number; h: number }): Promise<Uint8Array | null> {
  const k = page.widthPx / page.widthPt
  const sx = Math.max(0, Math.floor(rect.x * k))
  const sy = Math.max(0, Math.floor((page.heightPt - (rect.y + rect.h)) * k))
  const sw = Math.max(1, Math.ceil(rect.w * k))
  const sh = Math.max(1, Math.ceil(rect.h * k))
  const bmp = await createImageBitmap(new Blob([page.png as BlobPart], { type: 'image/png' }), sx, sy, sw, sh)
  const canvas = new OffscreenCanvas(bmp.width, bmp.height)
  canvas.getContext('2d')!.drawImage(bmp, 0, 0)
  bmp.close()
  const blob = await canvas.convertToBlob({ type: 'image/png' })
  return new Uint8Array(await blob.arrayBuffer())
}

const runs = (list: WordRun[]): JSONContent[] =>
  list.flatMap((r) => {
    const marks = [...(r.bold ? [{ type: 'bold' }] : []), ...(r.italic ? [{ type: 'italic' }] : [])]
    return [...(r.tab ? [{ type: 'wTab' }] : []), ...(r.text ? [{ type: 'text', text: r.text, ...(marks.length ? { marks } : {}) }] : [])]
  })

/** The PDF read as Word blocks, with each picture cut from its page. */
export async function readPdfForWord(bytes: Uint8Array, password?: string): Promise<{ blocks: WordBlock[]; pictures: Map<WordBlock, Uint8Array> }> {
  const found = await pdfToWord(bytes)
  const cut = new Map<WordBlock, Uint8Array>()
  const wanted = found.filter((b): b is Extract<WordBlock, { kind: 'image' }> => b.kind === 'image')
  if (wanted.length) {
    const pdf = await openWithPdfJs(bytes, { password })
    try {
      const drawn = new Map<number, Awaited<ReturnType<typeof drawPage>>>()
      for (const b of wanted) {
        if (!drawn.has(b.page)) drawn.set(b.page, await drawPage(pdf, b.page - 1, { dpi: PICTURE_DPI, annotations: false }))
        const png = await cutPicture(drawn.get(b.page)!, b.rect).catch(() => null)
        if (png) cut.set(b, png)
      }
    } finally {
      await pdf.loadingTask.destroy().catch(() => undefined)
    }
  }
  return { blocks: found, pictures: cut }
}

/** No text found: a scan, which needs OCR first. */
export const NO_TEXT = "LeafWorks found no text to convert. This PDF may be scanned pictures; the text can't be read without OCR."

export async function convertToWord(d: PdfDoc): Promise<string | null> {
  const bytes = await bakedBytes(d.id)
  if (!bytes) return null
  let blocks: WordBlock[]
  let pictures = new Map<WordBlock, Uint8Array>()
  try {
    ;({ blocks, pictures } = await runWithProgress('Converting to a Word document', () => readPdfForWord(bytes, d.password)))
  } catch (e) {
    notify('error', `LeafWorks couldn't convert ${d.name}: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
  if (!blocks.some((b) => b.kind !== 'image')) {
    notify('warn', NO_TEXT)
    return null
  }
  const id = newWordDocument(`${d.name.replace(/\.pdf$/i, '')}.docx`)
  fillWordFromPdf(wordSession(id)!, blocks, pictures)
  setPage('write')
  notify('ok', `${d.name} is now a Word document: ${blocks.filter((b) => b.kind === 'heading').length} headings, ${blocks.filter((b) => b.kind === 'para').length} paragraphs, ${pictures.size} pictures. It isn't saved yet.`)
  return id
}

/** Puts the blocks read from a PDF into a Word session (a new tab's, or a detached one an agent saves). */
export function fillWordFromPdf(s: WordSession, blocks: WordBlock[], pictures: Map<WordBlock, Uint8Array>): void {
  const bullet = listFor(s, 'bullet')
  const number = listFor(s, 'number')
  const textPx = ((s.page.width - s.page.left - s.page.right) / 1440) * 96
  const content: JSONContent[] = []
  for (const b of blocks) {
    if (b.kind === 'image') {
      const png = pictures.get(b)
      if (!png) continue
      const scale = Math.min(1, textPx / ((b.rect.w * 96) / 72))
      const width = Math.round(((b.rect.w * 96) / 72) * scale)
      const height = Math.round(((b.rect.h * 96) / 72) * scale)
      content.push({ type: 'wParagraph', content: [{ type: 'wImage', attrs: { ref: null, media: keepPicture(s, png, 'png'), src: pictureUrl(s, png, 'png'), width, height, alt: '' } }] })
    } else if (b.kind === 'heading') content.push({ type: 'wParagraph', attrs: { style: `Heading${b.level}` }, content: runs(b.runs) })
    else if (b.kind === 'bullet' || b.kind === 'number') content.push({ type: 'wParagraph', attrs: { style: 'ListParagraph', numId: b.kind === 'bullet' ? bullet : number, ilvl: 0 }, content: runs(b.runs) })
    else content.push({ type: 'wParagraph', content: runs(b.runs) })
  }
  s.editor.commands.setContent({ type: 'doc', content })
}

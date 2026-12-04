// A Word document to PDF, or to the printer: its pages laid out by the same render page and paginate() as the Pages
// pane (Paged.js: headers, footers and page numbers in the margins), in a hidden, offscreen window. Nothing shows on
// screen and the window is destroyed afterwards. Print hands that laid-out page to the system's print dialog, so the
// printer gets text and lines, not pictures of pages.
import type { WordPrintResult } from '@shared/api'
import { writeAtomic } from '../fsAtomic'
import { fsError, requirePath } from '../files'
import { printLaidOut, renderPdf, renderPdfPage, wordPageMap } from './renderWindow'
import { toPdfA } from '@shared/pdf/pdfa'

/** Where each page of a Word document starts (the page lines in the editor), and how many pages it has. */
export function wordMap(html: string, css: string): ReturnType<typeof wordPageMap> {
  check(html)
  return wordPageMap(html, sheetsOf(css))
}

const sheetsOf = (css: string): { url: string; text: string }[] => [{ url: 'word.css', text: String(css ?? '') }]

function check(html: string): void {
  if (typeof html !== 'string' || !html) throw new Error("Couldn't lay out the pages: there was no document. Try again.")
}

export async function wordPdf(html: string, css: string, outPath: string, pdfa = false): Promise<{ bytes: number; pages: number }> {
  requirePath(outPath)
  check(html)
  const r = await renderPdf(html, sheetsOf(css))
  const pdf = pdfa ? await toPdfA(new Uint8Array(r.pdf)) : r.pdf
  try {
    await writeAtomic(outPath, pdf)
  } catch (e) {
    throw fsError(e, 'save', outPath)
  }
  return { bytes: pdf.length, pages: r.pages }
}

/** One page of a Word document as a PNG, laid out as Export PDF does it (an agent's render_page). */
export async function wordPagePng(html: string, css: string, page: number, scale: number): Promise<{ png: Buffer; width: number; height: number; pages: number }> {
  check(html)
  const r = await renderPdf(html, sheetsOf(css))
  return renderPdfPage(new Uint8Array(r.pdf), page, scale)
}

let lastPrint: WordPrintResult | null = null
/** What the last Print did in a test run. */
export const lastWordPrint = (): WordPrintResult | null => lastPrint

export async function wordPrint(html: string, css: string, title: string): Promise<WordPrintResult> {
  check(html)
  const dryRun = process.env.PRESS_TEST === '1'
  const r = await printLaidOut(html, sheetsOf(css), String(title || 'Document'), dryRun)
  lastPrint = { dryRun, ...r }
  return lastPrint
}

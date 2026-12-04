// Exporting a document that is a file (the command line, export_pdf, render_page): the same request the Proof page
// builds (src/shared/exportRequest.ts), laid out and printed in the hidden render window.
import { promises as fsp } from 'fs'
import path from 'path'
import type { ExportResult } from '@shared/api'
import { newId } from '@shared/ids'
import { buildExportRequest, exportBlocked, exportStyle } from '@shared/exportRequest'
import { preflightSource, type PreflightResult } from '@shared/preflight/source'
import { parseTg } from '@shared/tg/parse'
import { styleFolder, withDocAllowed } from '../fileIpc'
import { figureStatus } from '../files'
import { exportPdf } from './exportPdf'
import { renderPdf, renderPdfPage } from './renderWindow'

export interface ExportJob {
  docPath: string
  /** The document's text (the file's, or what the window shows). */
  text: string
  outPath?: string
  styleId?: string
  page?: 'letter' | 'a4'
  /** Export even when the source checks find errors. */
  force?: boolean
  /** Write PDF/A-2u. */
  pdfa?: boolean
  signal?: AbortSignal
}

export type ExportOutcome =
  | { kind: 'blocked'; message: string; source: PreflightResult }
  | { kind: 'done'; result: ExportResult; source: PreflightResult }

const fileStem = (p: string): string => path.basename(p).replace(/\.md$/i, '')

async function printCssText(styleId: string, styleName: string): Promise<string> {
  try {
    return await fsp.readFile(path.join(styleFolder(styleId), 'print.css'), 'utf8')
  } catch {
    throw new Error(`The style ${styleName} has no page styles yet (print.css), so a document in it can't be exported or rendered.`)
  }
}

/** Checks the source, then builds the PDF and checks it. Writes the PDF only when it gets that far. */
export async function exportDocFile(job: ExportJob): Promise<ExportOutcome> {
  const doc = parseTg(job.text, job.docPath)
  const style = exportStyle(doc, job.styleId)
  const source = preflightSource(doc, { style, figures: (p) => figureStatus(job.docPath, p) })
  const blocked = exportBlocked(doc, style)
  if (blocked) return { kind: 'blocked', message: blocked, source }
  if (source.errors > 0 && !job.force) {
    return { kind: 'blocked', message: `The document has ${source.errors} error${source.errors === 1 ? '' : 's'}, so no PDF was made. Fix them, or export anyway.`, source }
  }
  const css = await printCssText(style.id, style.name)
  const req = buildExportRequest(doc, style, css, {
    jobId: newId('x_'),
    docPath: job.docPath,
    outPath: job.outPath ?? path.join(path.dirname(job.docPath), `${fileStem(job.docPath)}.pdf`),
    fileStem: fileStem(job.docPath),
    bookmarks: true,
    tagged: true,
    ...(job.pdfa ? { pdfa: true } : {}),
    ...(job.page ? { page: job.page } : {})
  })
  return { kind: 'done', result: await withDocAllowed(job.docPath, () => exportPdf(req, job.signal)), source }
}

/** One page of the paged result as a PNG, and how many pages there are. */
export async function renderDocPage(docPath: string, text: string, page: number, scale: number): Promise<{ png: Buffer; width: number; height: number; pages: number }> {
  const doc = parseTg(text, docPath)
  const style = exportStyle(doc)
  const req = buildExportRequest(doc, style, await printCssText(style.id, style.name), { jobId: newId('x_'), docPath, fileStem: fileStem(docPath), bookmarks: false, tagged: false })
  const printed = await withDocAllowed(docPath, () => renderPdf(req.html, req.sheets, []))
  return renderPdfPage(new Uint8Array(printed.pdf), page, scale)
}

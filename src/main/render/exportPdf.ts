/**
 * Export to PDF (brief 04): lay out and print in the render window, finish the file (metadata, bookmarks), check the
 * result, then write it beside the document in one atomic step. Nothing is written when any step fails or the
 * export is cancelled.
 */
import { app, ipcMain } from 'electron'
import { dirname, join } from 'path'
import { createRequire } from 'module'
import type { ExportIssue, ExportRequest, ExportResult } from '@shared/api'
import { allStyles } from '@shared/styles/manifest'
import { finishPdf } from '@shared/pdf/finish'
import { toPdfA } from '@shared/pdf/pdfa'
import { preflightPdf } from '@shared/preflight/pdf'
import { extractPdfContent } from '@shared/preflight/pdfExtract'
import { writeAtomic } from '../fsAtomic'
import { flatIds, pdfName, placeOutline } from './exportPlan'
import { renderPdf } from './renderWindow'

const running = new Map<string, AbortController>()

export function standardFonts(): string | undefined {
  // The installed program has no node_modules: electron-builder.yml puts pdf.js's fonts beside its other resources.
  if (app.isPackaged) return join(process.resourcesPath, 'resources', 'pdfjs', 'standard_fonts')
  try {
    const req = createRequire(join(app.getAppPath(), 'package.json'))
    return join(dirname(req.resolve('pdfjs-dist/package.json')), 'standard_fonts')
  } catch {
    return undefined
  }
}

function count(re: RegExp, s: string): number {
  return (s.match(re) ?? []).length
}

export async function exportPdf(req: ExportRequest, signal?: AbortSignal): Promise<ExportResult> {
  const t0 = Date.now()
  const style = allStyles().find((s) => s.id === req.styleId)
  if (!style) throw new Error(`The style "${req.styleId}" isn't installed, so the PDF can't be checked.`)
  const out = req.outPath || join(dirname(req.docPath), pdfName(req.name))
  const ids = flatIds(req.outline)
  const printed = await renderPdf(req.html, req.sheets, ids, signal)
  if (signal?.aborted) throw new Error('Cancelled.')
  const finished = await finishPdf(new Uint8Array(printed.pdf), {
    title: req.info.title,
    subject: req.info.subject,
    author: req.info.author,
    version: app.getVersion(),
    date: req.info.date,
    outline: req.bookmarks ? placeOutline(req.outline, printed.anchors) : []
  })
  const bytes = req.pdfa ? await toPdfA(finished) : finished
  const content = await extractPdfContent(bytes, { standardFontDataUrl: standardFonts() })
  const checked = preflightPdf(content, { style, release: req.release, unpublished: req.unpublished, tagged: req.tagged })
  if (signal?.aborted) throw new Error('Cancelled.')
  await writeAtomic(out, bytes)
  const issues: ExportIssue[] = [
    ...printed.layout.map((l) => ({ code: l.code, severity: l.severity, message: l.message, page: l.page, id: l.id })),
    ...checked.issues.map((i) => ({ code: i.code, severity: i.severity, message: i.message, page: i.at.page }))
  ]
  return { path: out, pages: content.pages.length, bytes: bytes.byteLength, ms: Date.now() - t0, links: count(/<a\s[^>]*href=/g, req.html), issues }
}

/** Test hook: PRESS_EXPORT_DELAY_MS (test runs only) holds the export before it starts, for the progress test. */
function testDelay(signal: AbortSignal): Promise<void> {
  const ms = process.env.PRESS_TEST === '1' ? Number(process.env.PRESS_EXPORT_DELAY_MS) || 0 : 0
  if (!ms) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => (clearTimeout(t), reject(new Error('Cancelled.'))), { once: true })
  })
}

export function registerExportIpc(): void {
  ipcMain.handle('press:export.pdf', async (_e, req: ExportRequest) => {
    if (!req || typeof req.jobId !== 'string' || typeof req.docPath !== 'string' || typeof req.html !== 'string') {
      throw new Error("Couldn't export: the request was incomplete. Try again.")
    }
    const ctl = new AbortController()
    running.set(req.jobId, ctl)
    try {
      await testDelay(ctl.signal)
      return await exportPdf(req, ctl.signal)
    } finally {
      running.delete(req.jobId)
    }
  })
  ipcMain.handle('press:export.cancel', (_e, jobId: string) => {
    running.get(jobId)?.abort()
  })
}

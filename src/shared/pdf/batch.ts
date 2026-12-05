// Saved actions (Acrobat's Action Wizard): a named list of steps run on many PDFs at once. The steps here work on bytes
// alone; reducing pictures needs a canvas, so the caller hands in the re-encoder. A password is asked for when the
// action runs and is never saved with it.
import { flattenForm } from './forms'
import { optimizePdf, type Reencode } from './optimize'
import { applyPageOps } from './pageOps'
import { sanitize } from './sanitize'
import { protectPdf } from './security'
import { stampPdf } from './stamp'
import { PdfError } from './errors'
import { keepInputClaim, type ClaimOutcome } from './pdfaConvert'
import type { BatchStep } from './batchSteps'

export * from './batchSteps'

export interface RunContext {
  /** The file's name, for {file} in page numbers. */
  fileName: string
  /** Needed by a Reduce file size step. */
  reencode?: Reencode
  /** Needed by a Protect step. */
  password?: string
}

/** Runs the steps on one PDF, in order. */
export async function runSteps(bytes: Uint8Array, steps: BatchStep[], ctx: RunContext): Promise<Uint8Array> {
  let out = bytes
  for (const s of steps) {
    if (s.op === 'reduce') {
      if (!ctx.reencode) throw new PdfError('input', 'Reduce file size needs the picture tools of the app window.')
      const r = await optimizePdf(out, { reencode: ctx.reencode })
      if (r.after < r.before) out = r.bytes
    } else if (s.op === 'sanitize') out = await sanitize(out)
    else if (s.op === 'flatten') out = await flattenForm(out)
    else if (s.op === 'rotate') out = await applyPageOps(out, [{ op: 'rotate', pages: 'all', degrees: s.degrees }])
    else if (s.op === 'pageNumbers') {
      const slot = s.place === 'footer-center' ? { footer: { center: s.text } } : s.place === 'footer-right' ? { footer: { right: s.text } } : { header: { right: s.text } }
      out = (await stampPdf(out, slot, { file: ctx.fileName })).bytes
    } else if (s.op === 'watermark') out = (await stampPdf(out, { watermark: { text: s.text } }, { file: ctx.fileName })).bytes
    else if (s.op === 'protect') {
      if (!ctx.password) throw new PdfError('input', 'Protect with a password needs a password.')
      out = await protectPdf(out, ctx.password)
    }
  }
  return out
}

/**
 * runSteps for one file of an action run. A file that claimed PDF/A comes out as PDF/A again when it still claims it
 * after the steps, or without the claim; `pdfa` says which (null when the file made no claim). A claim a step took out
 * (Remove hidden information, Protect) stays out.
 */
export async function runActionFile(bytes: Uint8Array, steps: BatchStep[], ctx: RunContext): Promise<{ bytes: Uint8Array; pdfa: ClaimOutcome | null }> {
  const r = await keepInputClaim(bytes, await runSteps(bytes, steps, ctx))
  return { bytes: r.bytes, pdfa: r.outcome }
}

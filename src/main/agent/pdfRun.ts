// The pdf_* tools and the command line's `pdf` commands, on files: read the input, call src/shared/pdf, write a NEW file.
// A tool never changes its input. Without out_path the new file is "<name> (edited).pdf" beside it, numbered when taken.
import { promises as fsp } from 'fs'
import path from 'path'
import { samePath } from '@shared/agent/outPath'
import { addAnnotations, markRedactions, type AnnotationItem, type RedactionItem } from '@shared/pdf/annotate'
import { exportComments, importComments, summarizeComments } from '@shared/pdf/commentData'
import { PdfError } from '@shared/pdf/errors'
import { fillForm, type FillValue } from '@shared/pdf/forms'
import { pdfInfo } from '@shared/pdf/info'
import { claimNote, keepInputClaim } from '@shared/pdf/pdfaConvert'
import { outputPath, outputPaths } from '@shared/pdf/outName'
import { applyPageOps, merge, split, type PageOp } from '@shared/pdf/pageOps'
import { setPdfJs } from '@shared/pdf/pdfjs'
import { extractText } from '@shared/pdf/text'
import { pdfToDraft } from '@shared/pdf/toDoc'
import type { PageSpec, Rect } from '@shared/pdf/types'
import { writeAtomic } from '../fsAtomic'

export interface RenderedPage {
  png: Buffer
  width: number
  height: number
  pages: number
}

export interface PdfEnv {
  /** Where a relative path starts: the focused document's folder for an agent, the working folder for the command line. */
  base: string | null
  /** 'agent': an out_path that already exists is refused. 'cli': -o may replace an existing file (never the input). */
  policy: 'agent' | 'cli'
  /** Who annotations are by. */
  author: string
  /** Folder of pdf.js's standard fonts. */
  standardFonts?: string
  renderPage?: (bytes: Uint8Array, page: number, scale: number) => Promise<RenderedPage>
}

type Args = Record<string, unknown>

/** pdf.js wants a folder path with forward slashes and a closing slash. */
const folder = (p: string): string => {
  const f = p.replace(/\\/g, '/')
  return f.endsWith('/') ? f : `${f}/`
}

let fontsSet: string | undefined
/** Tells pdf.js (the Node build, as used here) where its standard fonts are. Done once for a given folder. */
export function useFonts(dir: string | undefined): void {
  if (!dir || dir === fontsSet) return
  fontsSet = dir
  setPdfJs(undefined, { standardFontDataUrl: folder(dir) })
}

/** Tools that choose a file name or write one run one after another, so two calls never pick the same name. */
let queue: Promise<unknown> = Promise.resolve()
export function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn)
  queue = run.catch(() => undefined)
  return run
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fsp.access(p)
    return true
  } catch {
    return false
  }
}

export function resolvePath(p: string, base: string | null): string {
  if (path.isAbsolute(p)) return p
  if (!base) throw new PdfError('input', `"${p}" is a relative path, and there is no open document to start from. Give the full path.`)
  return path.resolve(base, p)
}

export async function readPdf(p: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await fsp.readFile(p))
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new PdfError('input', `There is no file at ${p}. Check the path.`)
    if (code === 'EISDIR') throw new PdfError('input', `${p} is a folder. Give a PDF file.`)
    throw new PdfError('input', `LeafWorks could not read ${p} (${code ?? (e as Error).message}). Check the file's permissions.`)
  }
}

/** Where to write: out_path if given (never an input), else a fresh name beside the input. */
export async function outFor(input: string, outPath: unknown, env: PdfEnv, ext = '.pdf', inputs: string[] = [input]): Promise<string> {
  if (typeof outPath !== 'string' || !outPath) {
    if (ext !== '.pdf') throw new PdfError('input', 'Give out_path, the file to write.')
    return outputPath(input, exists)
  }
  const out = resolvePath(outPath, env.base)
  if (!out.toLowerCase().endsWith(ext)) throw new PdfError('input', `out_path must end in ${ext}, but it is ${out}.`)
  if (inputs.some((i) => samePath(i, out))) {
    throw new PdfError('input', 'out_path is an input file. PDF tools never change their input; give another name, or leave out_path out.')
  }
  if (env.policy === 'agent' && (await exists(out))) {
    throw new PdfError('input', `${out} already exists. Give another out_path, or leave it out and LeafWorks picks a new name.`)
  }
  return out
}

/** A PDF's own facts, for the pdf_info tool and `pdf info`. */
export async function infoOf(file: string): Promise<Record<string, unknown>> {
  const i = await pdfInfo(await readPdf(file))
  if (i.locked) {
    return { path: file, encrypted: true, note: 'This PDF is password protected, so nothing else can be read. Ask the user to open it in LeafWorks with its password.' }
  }
  const round = (n: number): number => Math.round(n * 100) / 100
  const meta = Object.fromEntries(
    (['title', 'author', 'subject', 'keywords', 'creator', 'producer', 'created', 'modified'] as const).filter((k) => i[k] !== undefined).map((k) => [k, i[k]])
  )
  return {
    path: file,
    pages: i.pageCount,
    pageSizes: i.pages.map((p) => ({ page: p.page, width: round(p.width), height: round(p.height), rotation: p.rotation, hasText: i.hasTextLayer[p.page - 1] === true })),
    encrypted: i.encrypted,
    ...meta,
    formFields: i.fields.map((f) => ({ name: f.name, type: f.type, value: f.value, ...(f.options ? { options: f.options } : {}), ...(f.readOnly ? { readOnly: true } : {}) })),
    annotations: i.annotationCount,
    annotationTypes: i.annotationTypes
  }
}

/** Joins the inputs (each whole or limited to its pages) into one new file. */
export async function mergeFiles(inputs: { path: string; pages?: string }[], outPath: unknown, env: PdfEnv, outlines = true): Promise<{ path: string; pages: number }> {
  const files = inputs.map((i) => ({ ...i, path: resolvePath(i.path, env.base) }))
  return inTurn(async () => {
    const out = await outFor(files[0].path, outPath, env, '.pdf', files.map((f) => f.path))
    const parts: { bytes: Uint8Array; pages?: string; name: string }[] = []
    for (const f of files) parts.push({ bytes: await readPdf(f.path), ...(f.pages ? { pages: f.pages } : {}), name: path.basename(f.path).replace(/\.pdf$/i, '') })
    const bytes = await merge(parts, { outlines })
    await writeAtomic(out, bytes)
    return { path: out, pages: (await pdfInfo(bytes, { skipText: true })).pageCount }
  })
}

/** [x0, y0, x1, y1] as the tools give an area, to the x, y, width, height the PDF layer takes. */
/**
 * The edited copy of a file that claimed PDF/A, saved as PDF/A again when it can be or without its claim; `pdfa` is the
 * sentence the tool result adds to say which (nothing for a file that made no claim).
 */
export async function archived(input: Uint8Array, output: Uint8Array): Promise<{ bytes: Uint8Array; pdfa: { pdfa?: string } }> {
  const r = await keepInputClaim(input, output)
  return { bytes: r.bytes, pdfa: r.outcome ? { pdfa: claimNote(r.outcome) } : {} }
}

function toRect(r: number[]): Rect {
  const [x0, y0, x1, y1] = r
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }
}

type ToolPageOp = Exclude<PageOp, { op: 'insert_from' }> | { op: 'insert_from'; before: number; path: string; pages?: PageSpec }

/** Runs a pdf_* tool. Returns the JSON result, or an image for pdf_render_page. */
export async function runPdfTool(tool: string, a: Args, env: PdfEnv): Promise<{ json: unknown } | { image: RenderedPage }> {
  useFonts(env.standardFonts)
  switch (tool) {
    case 'pdf_info':
      return { json: await infoOf(resolvePath(String(a.path), env.base)) }
    case 'pdf_text': {
      const p = resolvePath(String(a.path), env.base)
      const pages = await extractText(await readPdf(p), typeof a.pages === 'string' && a.pages ? { pages: a.pages } : {})
      return { json: { path: p, pages } }
    }
    case 'pdf_render_page': {
      const p = resolvePath(String(a.path), env.base)
      if (!env.renderPage) throw new PdfError('input', 'Rendering a page needs the window that LeafWorks renders in, which is not available here.')
      return { image: await env.renderPage(await readPdf(p), Number(a.page), typeof a.scale === 'number' ? a.scale : 1) }
    }
    case 'pdf_merge':
      return { json: await mergeFiles(a.inputs as { path: string; pages?: string }[], a.out_path, env) }
    case 'pdf_split': {
      const p = resolvePath(String(a.path), env.base)
      const ranges = a.ranges as string[]
      const dir = typeof a.out_dir === 'string' && a.out_dir ? resolvePath(a.out_dir, env.base) : path.dirname(p)
      return inTurn(async () => {
        const parts = await split(await readPdf(p), ranges)
        const outs = await outputPaths(path.join(dir, path.basename(p)), ranges.map((r) => `pages ${r.replace(/\s+/g, '')}`), exists)
        const written: string[] = []
        try {
          for (let k = 0; k < outs.length; k++) {
            await writeAtomic(outs[k], parts[k])
            written.push(outs[k])
          }
        } catch (e) {
          for (const w of written) await fsp.rm(w, { force: true }).catch(() => undefined)
          throw e
        }
        return { json: { paths: outs } }
      })
    }
    case 'pdf_pages': {
      const p = resolvePath(String(a.path), env.base)
      const ops: PageOp[] = []
      for (const op of a.ops as ToolPageOp[]) {
        if (op.op !== 'insert_from') ops.push(op)
        else ops.push({ op: 'insert_from', before: op.before, ...(op.pages !== undefined ? { pages: op.pages } : {}), bytes: await readPdf(resolvePath(op.path, env.base)) })
      }
      return inTurn(async () => {
        const out = await outFor(p, a.out_path, env)
        const input = await readPdf(p)
        const { bytes, pdfa } = await archived(input, await applyPageOps(input, ops))
        await writeAtomic(out, bytes)
        return { json: { path: out, pages: (await pdfInfo(bytes, { skipText: true })).pageCount, ...pdfa } }
      })
    }
    case 'pdf_fill_form': {
      const p = resolvePath(String(a.path), env.base)
      const values = a.values as Record<string, FillValue>
      return inTurn(async () => {
        const out = await outFor(p, a.out_path, env)
        const input = await readPdf(p)
        const { bytes, pdfa } = await archived(input, await fillForm(input, values, { flatten: a.flatten === true }))
        await writeAtomic(out, bytes)
        return { json: { path: out, filled: Object.keys(values).length, flattened: a.flatten === true, ...pdfa } }
      })
    }
    case 'pdf_annotate':
    case 'pdf_mark_redactions': {
      const p = resolvePath(String(a.path), env.base)
      const point = (v: unknown): { x: number; y: number } | undefined => (Array.isArray(v) && v.length >= 2 ? { x: Number(v[0]), y: Number(v[1]) } : undefined)
      const items = (a.items as ({ rect?: number[]; from?: number[]; to?: number[] } & Record<string, unknown>)[]).map(({ rect, from, to, ...rest }) => ({
        ...rest,
        ...(rect ? { rect: toRect(rect) } : {}),
        ...(from ? { from: point(from) } : {}),
        ...(to ? { to: point(to) } : {})
      }))
      return inTurn(async () => {
        const out = await outFor(p, a.out_path, env)
        const input = await readPdf(p)
        const { bytes, pdfa } = await archived(
          input,
          tool === 'pdf_annotate'
            ? await addAnnotations(input, items as unknown as AnnotationItem[], { author: env.author })
            : await markRedactions(input, items as unknown as RedactionItem[], { author: env.author })
        )
        await writeAtomic(out, bytes)
        return {
          json: tool === 'pdf_annotate' ? { path: out, added: items.length, ...pdfa } : { path: out, marked: items.length, note: 'These are marks only. A person applies them in the PDF page.', ...pdfa }
        }
      })
    }
    case 'pdf_to_document': {
      const p = resolvePath(String(a.path), env.base)
      return inTurn(async () => {
        const out = await outFor(p, a.out_path, env, '.md')
        const input = await readPdf(p)
        await writeAtomic(out, await pdfToDraft(input))
        return { json: { path: out, pages: (await pdfInfo(input, { skipText: true })).pageCount, note: 'A draft: check the headings, numbers and any <!-- check: ... --> comments.' } }
      })
    }
    case 'pdf_export_comments': {
      const p = resolvePath(String(a.path), env.base)
      const format = a.format === 'fdf' ? 'fdf' : a.format === 'summary' ? 'summary' : 'xfdf'
      return inTurn(async () => {
        const out = await outFor(p, a.out_path, env, format === 'summary' ? '.pdf' : `.${format}`)
        const input = await readPdf(p)
        if (format === 'summary') {
          const bytes = await summarizeComments(input, path.basename(p))
          await writeAtomic(out, bytes)
          return { json: { path: out, pages: (await pdfInfo(bytes, { skipText: true })).pageCount } }
        }
        const { data, count } = await exportComments(input, format, path.basename(p))
        await writeAtomic(out, data)
        return { json: { path: out, comments: count } }
      })
    }
    case 'pdf_import_comments': {
      const p = resolvePath(String(a.path), env.base)
      const from = resolvePath(String(a.from), env.base)
      return inTurn(async () => {
        const out = await outFor(p, a.out_path, env, '.pdf', [p, from])
        let data: Uint8Array
        try {
          data = new Uint8Array(await fsp.readFile(from))
        } catch {
          throw new PdfError('input', `There is no comments file at ${from}. Check the path.`)
        }
        const input = await readPdf(p)
        const r = await importComments(input, data)
        const { bytes, pdfa } = await archived(input, r.bytes)
        await writeAtomic(out, bytes)
        return { json: { path: out, added: r.added, skipped: r.skipped, ...pdfa } }
      })
    }
    default:
      throw new PdfError('input', `${tool} is not a PDF tool.`)
  }
}

// The command line: `LeafWorks.exe <command> [args]` (docs/spec/agent-tools.md). main/index.ts runs this before it
// creates any window, so a command never shows one. Rendering uses the hidden render window. The Agents switch does not
// apply: these commands work on the files they are pointed at, like any command-line tool.
import { spawn } from 'child_process'
import { promises as fsp } from 'fs'
import path from 'path'
import { EXIT_FAILED, EXIT_ISSUES, EXIT_OK, PROGRAM, helpText, parseCommandLine, usageErrorText, type Command } from '@shared/cli/args'
import { checkJson, checkText, exportJson, fromPages, fromSource, reportOf, summaryLine, issueLine } from '@shared/cli/report'
import { exportStyle } from '@shared/exportRequest'
import { renumberOp } from '@shared/ops/docOps'
import { preflightPdf } from '@shared/preflight/pdf'
import { extractPdfContent } from '@shared/preflight/pdfExtract'
import { preflightSource } from '@shared/preflight/source'
import { samePath } from '@shared/agent/outPath'
import { PdfError } from '@shared/pdf/errors'
import { pdfInfo } from '@shared/pdf/info'
import { formatPageRanges, parsePageRanges } from '@shared/pdf/pageRanges'
import { sanitize } from '@shared/pdf/sanitize'
import { stampFiles } from '@shared/pdf/stamp'
import { blockLabels } from '@shared/tg/numbering'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { figureStatus, saveDocument } from './files'
import type { History } from './history'
import { archived, mergeFiles, readPdf, runPdfTool, useFonts, type PdfEnv } from './agent/pdfRun'
import { writePackage } from './packages'
import { writeAtomic } from './fsAtomic'
import { exportDocFile } from './render/exportJob'
import { renderPdfPages } from './render/renderWindow'

export interface CliEnv {
  cwd: string
  out(text: string): void
  err(text: string): void
  /** The program that runs Press. */
  exe: string
  /** The command that starts Press with no window (it keeps the --user-data-dir the command was given). */
  launch: string[]
  version: string
  /** resources/ of the app. */
  resources: string
  /** Where agent.json is. */
  userData: string
  /** pdf.js's standard fonts, if they can be found. */
  standardFonts?: string
  /** False on Linux with no X or Wayland display: rendering needs xvfb-run. */
  hasDisplay: boolean
  history: History
}

const abs = (cwd: string, p: string): string => path.resolve(cwd, p)

/** The longest side of a picture `pdf export-images` makes, in pixels (a page at 300 dpi is about 3500). */
const MAX_PICTURE_SIDE = 16000

async function readRaw(file: string): Promise<Buffer> {
  try {
    return await fsp.readFile(file)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') throw new PdfError('input', `There is no file at ${file}. Check the path.`)
    if (code === 'EISDIR') throw new PdfError('input', `${file} is a folder, not a file.`)
    throw new PdfError('input', `LeafWorks could not read ${file} (${code ?? (e as Error).message}). Check the file's permissions.`)
  }
}

const readText = async (file: string): Promise<string> => (await readRaw(file)).toString('utf8')
const readBytes = async (file: string): Promise<Uint8Array> => new Uint8Array(await readRaw(file))

async function readJson(file: string, what: string): Promise<unknown> {
  const text = await readText(file)
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new PdfError('input', `${file} is not valid JSON, so LeafWorks can't read ${what} from it. Check for a missing comma or quote.`)
  }
}

/**
 * Asks a running Press (agent.json, then its tools) whether it has `file` open with unsaved changes. Best effort: it
 * never fails or waits long. The command line does not route through a running Press; it works on disk and warns.
 */
async function openWithChanges(env: CliEnv, file: string): Promise<boolean> {
  try {
    const ep = JSON.parse(await fsp.readFile(path.join(env.userData, 'agent.json'), 'utf8')) as { port?: number; token?: string }
    if (!ep.port || !ep.token) return false
    const base = `http://127.0.0.1:${ep.port}`
    const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(1500) })
    if (!health.ok) return false
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ep.token}`, 'X-Works-Client': 'Command line' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_documents', arguments: {} } })
    })
    const j = (await res.json()) as { result?: { content?: { text?: string }[] } }
    const docs = (JSON.parse(j.result?.content?.[0]?.text ?? '{}') as { documents?: { path: string | null; dirty: boolean }[] }).documents ?? []
    const want = path.resolve(file).toLowerCase()
    return docs.some((d) => d.dirty && d.path && path.resolve(d.path).toLowerCase() === want)
  } catch {
    return false
  }
}

async function warnIfOpen(env: CliEnv, file: string): Promise<void> {
  if (await openWithChanges(env, file)) {
    env.err(`Warning: ${path.basename(file)} is open in LeafWorks with changes that are not saved. This used the file on disk, so those changes are not included.\n`)
  }
}

// ---------------------------------------------------------------- commands

async function check(c: Extract<Command, { command: 'check' }>, env: CliEnv): Promise<number> {
  const file = abs(env.cwd, c.file)
  if (c.kind === 'pdf') {
    const bytes = await readBytes(file)
    const style = c.style ? exportStyle(parseTg('', null), c.style) : undefined
    const content = await extractPdfContent(bytes, { standardFontDataUrl: env.standardFonts })
    const checked = preflightPdf(content, { ...(style ? { style } : {}) })
    const report = reportOf(
      checked.issues.map((i) => ({ code: i.code, severity: i.severity, message: i.message, at: { page: i.at.page, ...(i.at.label ? { label: i.at.label } : {}) } }))
    )
    env.out(c.json ? checkJson(report) + '\n' : checkText(path.basename(file), report))
    return report.ok ? EXIT_OK : EXIT_ISSUES
  }
  await warnIfOpen(env, file)
  const doc = parseTg(await readText(file), file)
  const style = exportStyle(doc, c.style)
  const result = preflightSource(doc, { style, figures: (p) => figureStatus(file, p) })
  const report = reportOf(fromSource(result.issues))
  env.out(c.json ? checkJson(report) + '\n' : checkText(path.basename(file), report))
  return report.ok ? EXIT_OK : EXIT_ISSUES
}

async function exportCmd(c: Extract<Command, { command: 'export' }>, env: CliEnv): Promise<number> {
  const file = abs(env.cwd, c.doc)
  const out = c.out ? abs(env.cwd, c.out) : undefined
  if (out && !/\.pdf$/i.test(out)) throw new PdfError('input', `The output file must end in .pdf, but it is ${out}.`)
  if (!env.hasDisplay) {
    throw new PdfError('input', 'Making a PDF needs a display, and this session has none. On Linux, run the command under xvfb-run, for example: xvfb-run -a LeafWorks export doc.md')
  }
  await warnIfOpen(env, file)
  const o = await exportDocFile({ docPath: file, text: await readText(file), ...(out ? { outPath: out } : {}), ...(c.style ? { styleId: c.style } : {}), ...(c.page ? { page: c.page } : {}), force: c.force })
  const issues = [...fromSource(o.source.issues), ...(o.kind === 'done' ? fromPages(o.result.issues) : [])]
  const report = reportOf(issues)
  if (o.kind === 'blocked') {
    if (c.json) env.out(exportJson(report, { ok: false, path: null, pages: null, blocked: o.message }) + '\n')
    else env.out(`${o.message}\n${report.issues.filter((i) => i.severity === 'error').map(issueLine).join('\n')}\n`)
    return EXIT_ISSUES
  }
  // With --force the source errors do not fail the run; the PDF's own checks still can.
  const pdfErrors = o.result.issues.filter((i) => i.severity === 'error').length
  const ok = pdfErrors === 0
  if (c.json) env.out(exportJson(report, { ok, path: o.result.path, pages: o.result.pages }) + '\n')
  else {
    env.out(`Wrote ${o.result.path} (${o.result.pages} pages). ${summaryLine(report)}.\n`)
    const shown = report.issues.filter((i) => i.severity !== 'info')
    if (shown.length) env.out(shown.map(issueLine).join('\n') + '\n')
  }
  return ok ? EXIT_OK : EXIT_ISSUES
}

async function renumber(c: Extract<Command, { command: 'renumber' }>, env: CliEnv): Promise<number> {
  const file = abs(env.cwd, c.doc)
  await warnIfOpen(env, file)
  const text = await readText(file)
  const doc = parseTg(text, file)
  const r = renumberOp(doc)
  const before = blockLabels(doc)
  const after = blockLabels(r.doc)
  const map = [...after].filter(([id, label]) => before.get(id) !== undefined && before.get(id) !== label).map(([id, label]) => `${before.get(id)} -> ${label}`)
  if (!r.changed.length && !map.length) {
    env.out(`${path.basename(file)} is already numbered correctly.\n`)
    return EXIT_OK
  }
  if (c.dryRun) {
    env.out(`${map.length} label${map.length === 1 ? '' : 's'} would change in ${path.basename(file)}:\n${map.join('\n')}\n`)
    return EXIT_OK
  }
  await env.history.snapshot(file, text, 'before-save').catch(() => {})
  await saveDocument(file, serializeTg(r.doc))
  env.out(`Renumbered ${path.basename(file)}: ${map.length} label${map.length === 1 ? '' : 's'} changed.\n`)
  return EXIT_OK
}

/**
 * `package`: the document, its review file and every file it refers to, in one .leafworks file. The document is read from
 * disk. A figure the document names that is not on disk stays out of the package and is listed, and the exit code is 1:
 * the package was written, but it is not complete.
 */
async function packageCmd(c: Extract<Command, { command: 'package' }>, env: CliEnv): Promise<number> {
  const r = await writePackage({ docPath: abs(env.cwd, c.doc), createdBy: 'Command line', app: env.version }, abs(env.cwd, c.out))
  env.out(`Wrote ${r.path} (${r.files} file${r.files === 1 ? '' : 's'}, ${r.figures} figure${r.figures === 1 ? '' : 's'}).\n`)
  for (const w of r.warnings) env.err(`Warning: ${w}\n`)
  if (!r.missing.length) return EXIT_OK
  env.err(`${r.missing.length === 1 ? 'A file' : `${r.missing.length} files`} the document refers to ${r.missing.length === 1 ? 'is' : 'are'} not on disk, so the package is incomplete:\n${r.missing.map((m) => `  ${m}`).join('\n')}\n`)
  return EXIT_ISSUES
}

const pagesWord = (n: number): string => `${n} page${n === 1 ? '' : 's'}`

/** Where a stamped file goes: `-o` for one file, a file of the same name in the `-o` folder for several. */
function stampTargets(files: string[], out: string): string[] {
  const targets = files.length === 1 ? [out] : files.map((f) => path.join(out, path.basename(f)))
  targets.forEach((t, i) => {
    if (samePath(t, files[i])) throw new PdfError('input', `${path.basename(files[i])} would be replaced by the stamped copy. Pick another file or folder with -o; LeafWorks never changes its input.`)
  })
  const seen = new Set<string>()
  for (const t of targets) {
    if (seen.has(t.toLowerCase())) throw new PdfError('input', `Two of the files would be named ${path.basename(t)} in the folder. Stamp them in separate runs.`)
    seen.add(t.toLowerCase())
  }
  return targets
}

async function pdfCmd(c: Extract<Command, { command: `pdf ${string}` }>, env: CliEnv): Promise<number> {
  const pdfEnv: PdfEnv = { base: env.cwd, policy: 'cli', author: 'Command line', standardFonts: env.standardFonts }
  useFonts(env.standardFonts)
  const jsonOf = async (tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await runPdfTool(tool, args, pdfEnv)
    if (!('json' in r)) throw new PdfError('input', 'That command gave a picture instead of text.')
    return r.json as Record<string, unknown>
  }
  switch (c.command) {
    case 'pdf merge': {
      const r = await mergeFiles(c.inputs.map((i) => ({ path: abs(env.cwd, i.path), ...(i.pages ? { pages: i.pages } : {}) })), abs(env.cwd, c.out), pdfEnv, c.outlines)
      env.out(`Wrote ${r.path} (${pagesWord(r.pages)}).\n`)
      return EXIT_OK
    }
    case 'pdf split': {
      const r = await jsonOf('pdf_split', { path: abs(env.cwd, c.input), ranges: c.ranges, ...(c.outDir ? { out_dir: abs(env.cwd, c.outDir) } : {}) })
      env.out((r.paths as string[]).map((p) => `Wrote ${p}`).join('\n') + '\n')
      return EXIT_OK
    }
    case 'pdf pages': {
      const ops = await readJson(abs(env.cwd, c.ops), 'the page operations')
      if (!Array.isArray(ops)) throw new PdfError('input', `${c.ops} must hold a list of page operations, such as [{"op": "rotate", "pages": "1-2", "degrees": 90}].`)
      const r = await jsonOf('pdf_pages', { path: abs(env.cwd, c.input), ops, out_path: abs(env.cwd, c.out) })
      env.out(`Wrote ${String(r.path)} (${pagesWord(Number(r.pages))}).\n`)
      return EXIT_OK
    }
    case 'pdf text': {
      const r = await jsonOf('pdf_text', { path: abs(env.cwd, c.input), ...(c.pages ? { pages: c.pages } : {}) })
      env.out((r.pages as { page: number; text: string }[]).map((p) => `--- Page ${p.page} ---\n${p.text}\n`).join('\n'))
      return EXIT_OK
    }
    case 'pdf fill': {
      const values = await readJson(abs(env.cwd, c.values), 'the form values')
      if (typeof values !== 'object' || values === null || Array.isArray(values)) throw new PdfError('input', `${c.values} must hold an object of field names and values, such as {"Name": "A. Smith"}.`)
      const r = await jsonOf('pdf_fill_form', { path: abs(env.cwd, c.input), values, flatten: c.flatten, out_path: abs(env.cwd, c.out) })
      env.out(`Wrote ${String(r.path)}.\n`)
      return EXIT_OK
    }
    case 'pdf info': {
      const r = await jsonOf('pdf_info', { path: abs(env.cwd, c.input) })
      if (c.json) {
        env.out(JSON.stringify(r) + '\n')
        return EXIT_OK
      }
      if (r.pages === undefined) {
        env.out(`File: ${String(r.path)}\nEncrypted: yes (nothing else can be read without the password)\n`)
        return EXIT_OK
      }
      const sizes = r.pageSizes as { page: number; width: number; height: number; hasText: boolean }[]
      const fields = r.formFields as { name: string; type: string }[]
      const noText = sizes.filter((p) => !p.hasText).map((p) => p.page)
      const kinds = Object.entries(r.annotationTypes as Record<string, number>).map(([k, n]) => `${k} ${n}`)
      env.out(
        [
          `File: ${String(r.path)}`,
          `Pages: ${String(r.pages)}${sizes[0] ? ` (${sizes[0].width.toFixed(0)} x ${sizes[0].height.toFixed(0)} pt on page 1)` : ''}`,
          `Encrypted: ${r.encrypted ? 'yes' : 'no'}`,
          `Title: ${String(r.title ?? '-')}`,
          `Author: ${String(r.author ?? '-')}`,
          `Text layer: ${noText.length === 0 ? 'all pages' : noText.length === sizes.length ? 'none (scanned pictures?)' : `missing on ${formatPageRanges(noText)}`}`,
          `Form fields: ${fields.length ? fields.map((f) => `${f.name} (${f.type})`).join(', ') : 'none'}`,
          `Annotations: ${String(r.annotations)}${kinds.length ? ` (${kinds.join(', ')})` : ''}`
        ].join('\n') + '\n'
      )
      return EXIT_OK
    }
    case 'pdf stamp': {
      const files = c.inputs.map((p) => abs(env.cwd, p))
      const targets = stampTargets(files, abs(env.cwd, c.out))
      const inputs = await Promise.all(files.map(async (f) => ({ name: path.basename(f), bytes: await readPdf(f) })))
      const stamped = await stampFiles(inputs, c.marks)
      for (let i = 0; i < targets.length; i++) {
        // A file that claimed PDF/A is written as PDF/A again, or without its claim; the line says which.
        const { bytes, pdfa } = await archived(inputs[i].bytes, stamped[i])
        await writeAtomic(targets[i], bytes)
        env.out(`Wrote ${targets[i]}${pdfa.pdfa ? `. ${pdfa.pdfa}` : ''}\n`)
      }
      return EXIT_OK
    }
    case 'pdf sanitize': {
      const file = abs(env.cwd, c.input)
      const out = abs(env.cwd, c.out)
      if (samePath(out, file)) throw new PdfError('input', 'The output is the input file. LeafWorks never changes its input; give another name with -o.')
      // With --keep info a PDF/A file keeps its claim and is written as PDF/A again; otherwise the claim goes with the XMP.
      const input = await readPdf(file)
      const { bytes, pdfa } = await archived(input, await sanitize(input, c.options))
      await writeAtomic(out, bytes)
      env.out(`Wrote ${out}${pdfa.pdfa ? `. ${pdfa.pdfa}` : ''}\n`)
      return EXIT_OK
    }
    case 'pdf export-images': {
      if (!env.hasDisplay) {
        throw new PdfError('input', 'Making pictures needs a display, and this session has none. On Linux, run the command under xvfb-run, for example: xvfb-run -a LeafWorks pdf export-images doc.pdf')
      }
      const file = abs(env.cwd, c.input)
      const bytes = await readPdf(file)
      const info = await pdfInfo(bytes, { skipText: true })
      if (info.locked) throw new PdfError('encrypted', `${path.basename(file)} is password protected; open it in LeafWorks with its password first.`)
      const pages = c.pages ? parsePageRanges(c.pages, info.pageCount) : Array.from({ length: info.pageCount }, (_, i) => i + 1)
      const dir = c.outDir ? abs(env.cwd, c.outDir) : path.dirname(file)
      const stem = path.basename(file).replace(/\.pdf$/i, '')
      await renderPdfPages(
        bytes,
        pages,
        c.dpi / 72,
        async (n, image) => {
          const target = path.join(dir, `${stem} (page ${n}).png`)
          await writeAtomic(target, image.png)
          env.out(`Wrote ${target}\n`)
        },
        MAX_PICTURE_SIDE
      )
      return EXIT_OK
    }
  }
}

/** `mcp`: runs the stdio shim as Node, so it needs none of the app. It ends when the AI app closes the pipe. */
function mcp(env: CliEnv): Promise<number> {
  const shim = path.join(env.resources, 'mcp', 'leafworks-mcp.cjs')
  return fsp.access(shim).then(
    () =>
      new Promise<number>((resolve) => {
        const child = spawn(env.exe, [shim], {
          stdio: 'inherit',
          windowsHide: true,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PRESS_AGENT_FILE: path.join(env.userData, 'agent.json'), PRESS_LAUNCH: JSON.stringify(env.launch) }
        })
        child.on('error', (e) => {
          env.err(`LeafWorks could not start the bridge: ${e.message}\n`)
          resolve(EXIT_FAILED)
        })
        child.on('close', (code) => resolve(code ?? EXIT_FAILED))
      }),
    () => {
      env.err(`The bridge file ${shim} is missing. Reinstall LeafWorks, or run "npm run build" in the source folder.\n`)
      return EXIT_FAILED
    }
  )
}

/** Runs one command line (`argv` is process.argv's CLI part, without the program). Returns the exit code. */
export async function runCli(args: string[], env: CliEnv): Promise<number> {
  const parsed = parseCommandLine(args)
  if (!parsed.ok) {
    env.err(usageErrorText(parsed) + '\n')
    return EXIT_FAILED
  }
  const c = parsed.command
  try {
    switch (c.command) {
      case 'help':
        env.out(helpText(c.topic) + '\n')
        return EXIT_OK
      case 'version':
        env.out(`${PROGRAM} ${env.version}\n`)
        return EXIT_OK
      case 'mcp':
        return await mcp(env)
      case 'package':
        return await packageCmd(c, env)
      case 'check':
        return await check(c, env)
      case 'export':
        return await exportCmd(c, env)
      case 'renumber':
        return await renumber(c, env)
      default:
        return await pdfCmd(c, env)
    }
  } catch (e) {
    env.err(`${e instanceof Error ? e.message : String(e)}\n`)
    return EXIT_FAILED
  }
}

// What happens to a tool call: validate the arguments, ask the Agents switch (gate.ts), then run it where the document
// is. A document open in the window is run by the window (src/renderer/features/agent/executor.ts) so edits are
// undoable and reads see unsaved changes; any other file is run here, headless. Files and PDFs are main's own.
import { promises as fsp } from 'fs'
import path from 'path'
import type { AgentCallMeta, AgentToolResult } from '@shared/api'
import { agentAuthor } from '@shared/agent/author'
import { gate, refusalText } from '@shared/agent/gate'
import { kitContext, withKitTemplates } from '@shared/agent/kitDocs'
import { errorResult, textResult, type McpHost, type ToolContent } from '@shared/agent/mcpProtocol'
import { samePath } from '@shared/agent/outPath'
import { TEMPLATES } from '@shared/agent/templates'
import { INSTRUCTIONS, SERVER_NAME, TOOLS, TOOL_BY_NAME, type ToolDef } from '@shared/agent/tools'
import { validateArgs } from '@shared/agent/validate'
import { newId } from '@shared/ids'
import type { Kit } from '@shared/kits'
import { allStyles, isBuiltinStyle } from '@shared/styles/manifest'
import { mergeChanges, type Sidecar } from '@shared/review/sidecar'
import { exportDocFile, renderDocPage } from '../render/exportJob'
import { standardFonts } from '../render/exportPdf'
import { renderPdfPage } from '../render/renderWindow'
import { wordPagePng, wordPdf } from '../render/wordPdf'
import type { SettingsStore } from '../settings'
import type { SidecarStore } from '../review'
import type { Bridge } from './bridge'
import { createDocument } from './createDoc'
import type { HeadlessDocs } from './headless'
import { exists, readPdf, resolvePath, runPdfTool } from './pdfRun'
import type { CallMeta } from './server'

export interface HostDeps {
  settings: SettingsStore
  bridge: Bridge
  headless: HeadlessDocs
  sidecars: SidecarStore
  /** The writing kits that loaded (docs/spec/kits.md); create_document starts documents from their types. */
  kits: () => Promise<readonly Kit[]>
  /** Sends a message to the main window (activity). */
  send: (channel: string, payload: unknown) => void
  version: string
  exe: string
  /** Brings the window to the front (open_document shows the user the file). */
  reveal: () => void
}

interface OpenDoc { id: string; kind?: 'tg' | 'word' | 'pdf'; path: string | null; name: string; style?: string; dirty: boolean; focused: boolean }
interface WindowContext { documents: OpenDoc[]; focused: string | null; selection: unknown }

/** A TG document open in the window or only on disk, or a Word document (open: with its id; on disk: without). */
type Target =
  | { kind: 'open'; id: string; path: string | null; name: string }
  | { kind: 'file'; path: string }
  | { kind: 'word'; id: string | null; path: string | null; name: string }

/** Tools that only make sense for a TG document, said plainly when they're given a Word document. */
const TG_ONLY: Record<string, string> = {
  preflight: 'preflight checks TG documents. For a Word document, read it with read_document and look at it with render_page.',
  renumber: 'renumber is for TG documents; Word numbers its own lists and headings.',
  set_meta: "set_meta sets a TG document's front matter. A Word document has none."
}

const IMAGE_EXT = /\.(png|jpe?g|gif|bmp)$/i

/** Calls from one AI app that follow each other closely are one run (one undo step) when it names no run itself. */
const RUN_IDLE_MS = 90_000

const DOC_TOOLS = new Set([
  'get_outline', 'read_document', 'find', 'preflight', 'get_comments', 'insert_markdown', 'replace_blocks', 'replace_text', 'delete_blocks',
  'move_blocks', 'set_meta', 'insert_figure', 'insert_table', 'renumber', 'add_comment', 'reply', 'resolve_thread', 'suggest_edit', 'decide_changes'
])

/** A message for the agent from any error: one sentence, no stack, no wrapper text from IPC. */
export function plainMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').split('\n')[0]
}

function fold(args: Record<string, unknown>): string {
  const s = JSON.stringify(args)
  return s.length > 160 ? `${s.slice(0, 157)}...` : s
}

function summary(res: AgentToolResult): string {
  const t = res.content.find((c): c is Extract<ToolContent, { type: 'text' }> => c.type === 'text')
  return (t ? t.text.replace(/\s+/g, ' ') : 'image').slice(0, 160)
}

export function createAgentHost(d: HostDeps): McpHost<CallMeta> {
  const lastRun = new Map<string, { id: string; at: number }>()
  const runFor = (meta: CallMeta): string => {
    if (meta.runId) return meta.runId
    const now = Date.now()
    const last = lastRun.get(meta.client)
    if (last && now - last.at < RUN_IDLE_MS) {
      last.at = now
      return last.id
    }
    const id = `r_${newId()}`
    lastRun.set(meta.client, { id, at: now })
    return id
  }

  /** What the window has open. When the window is not up, nothing is open and every document is a file. */
  async function windowContext(cm: AgentCallMeta): Promise<WindowContext> {
    if (!(await d.bridge.whenReady(15_000))) return { documents: [], focused: null, selection: null }
    const r = await d.bridge.call('context', {}, cm)
    if (r.isError) throw new Error(summary(r))
    return JSON.parse((r.content[0] as { text: string }).text) as WindowContext
  }

  /** An open file as a target: a TG or Word document. A PDF is for the pdf_ tools. */
  const asTarget = (x: OpenDoc): Target => {
    if (x.kind === 'pdf') throw new Error(`${x.name} is a PDF. Use the pdf_ tools with its path${x.path ? ` (${x.path})` : ''}; changes not saved in the viewer aren't in the file yet.`)
    return x.kind === 'word' ? { kind: 'word', id: x.id, path: x.path, name: x.name } : { kind: 'open', id: x.id, path: x.path, name: x.name }
  }

  async function targetOf(arg: unknown, cm: AgentCallMeta): Promise<{ target: Target; ctx: WindowContext }> {
    const ctx = await windowContext(cm)
    const focused = ctx.documents.find((x) => x.id === ctx.focused) ?? null
    if (typeof arg !== 'string' || !arg) {
      if (!focused) throw new Error('No document is open in LeafWorks. Give doc: a path, or an id from get_context.')
      return { target: asTarget(focused), ctx }
    }
    const byId = ctx.documents.find((x) => x.id === arg)
    if (byId) return { target: asTarget(byId), ctx }
    const base = focused?.path ? path.dirname(focused.path) : null
    if (!path.isAbsolute(arg) && !base) throw new Error(`"${arg}" is a relative path and no saved document is focused to start from. Give the full path, or an id from get_context.`)
    const full = path.isAbsolute(arg) ? arg : path.resolve(base!, arg)
    const open = ctx.documents.find((x) => x.path && samePath(x.path, full))
    if (open) return { target: asTarget(open), ctx }
    if (/\.docx$/i.test(full)) return { target: { kind: 'word', id: null, path: full, name: path.basename(full) }, ctx }
    if (!/\.md$/i.test(full)) throw new Error(`${full} is not a .md or .docx document. Use the pdf_ tools for PDFs.`)
    return { target: { kind: 'file', path: full }, ctx }
  }

  /** Runs a tool on a Word document in the window (src/renderer/word/agentTools.ts), one call at a time per file. */
  async function wordCall(t: Extract<Target, { kind: 'word' }>, body: Record<string, unknown>, cm: AgentCallMeta): Promise<AgentToolResult> {
    if (!t.id) {
      if (!(await exists(t.path!))) throw new Error(`There is no file at ${t.path}. Check the path, or create it with create_document.`)
    }
    if (!(await d.bridge.whenReady(15_000))) throw new Error('The LeafWorks window is not ready, and Word documents are read there. Try again in a moment.')
    const call = (): Promise<AgentToolResult> => d.bridge.call('word', { ...body, ...(t.id ? { docId: t.id } : { path: t.path }) }, cm, 120_000)
    return t.path ? d.sidecars.lock(t.path, call) : call()
  }

  async function wordTool(def: ToolDef, a: Record<string, unknown>, t: Extract<Target, { kind: 'word' }>, cm: AgentCallMeta): Promise<AgentToolResult> {
    if (TG_ONLY[def.name]) throw new Error(TG_ONLY[def.name])
    let image: { bytes: Uint8Array; ext: string; name: string } | undefined
    if (def.name === 'insert_figure') {
      const p = String(a.image_path)
      const full = path.isAbsolute(p) ? p : t.path ? path.resolve(path.dirname(t.path), p) : null
      if (!full) throw new Error(`"${p}" is a relative path and the document has no folder yet. Give the full path.`)
      if (!IMAGE_EXT.test(full)) throw new Error(`${path.basename(full)} isn't a PNG, JPEG, GIF or BMP picture.`)
      try {
        image = { bytes: new Uint8Array(await fsp.readFile(full)), ext: path.extname(full).slice(1).toLowerCase().replace('jpeg', 'jpg'), name: path.basename(full) }
      } catch {
        throw new Error(`There is no picture at ${full}. Check the path.`)
      }
    }
    return wordCall(t, { tool: def.name, args: a, ...(image ? { image } : {}) }, cm)
  }

  const baseOf = (ctx: WindowContext): string | null => {
    const f = ctx.documents.find((x) => x.id === ctx.focused)
    return f?.path ? path.dirname(f.path) : null
  }

  /** The text of a document: what the window shows for an open one, else the file. */
  async function textOf(t: Target, cm: AgentCallMeta): Promise<{ path: string; text: string }> {
    if (t.kind === 'file') return { path: t.path, text: (await d.headless.load(t.path)).text }
    if (!t.path) throw new Error('Save the document first: this needs a file to sit beside.')
    const r = await d.bridge.call('text', { docId: t.id }, cm)
    if (r.isError) throw new Error(summary(r))
    return { path: t.path, text: (JSON.parse((r.content[0] as { text: string }).text) as { text: string }).text }
  }

  async function docTool(def: ToolDef, a: Record<string, unknown>, cm: AgentCallMeta): Promise<AgentToolResult> {
    const { target } = await targetOf(a.doc, cm)
    if (target.kind === 'word') return wordTool(def, a, target, cm)
    if (def.name === 'decide_changes') throw new Error('decide_changes is for the tracked changes in a Word document. In a TG document, suggestions are decided in Review.')
    const settings = await d.settings.load()
    const author = agentAuthor(cm.client, settings.profile.name)
    const wantsSidecar = def.group === 'review' || (def.group === 'write' && cm.gate === 'suggest')
    if (wantsSidecar && target.kind === 'open' && !target.path) {
      throw new Error('Save the document first: comments and suggestions are kept in a file beside it.')
    }
    if (target.kind === 'file') {
      const out = await d.headless.run(def.name, a, target.path, { gate: cm.gate, author, runId: cm.runId, now: new Date().toISOString(), newId: () => newId() })
      return textResult(out)
    }
    const inWindow = async (): Promise<AgentToolResult> => {
      const sidecar: Sidecar | null = target.path ? await d.sidecars.read(target.path) : null
      const r = await d.bridge.call('doc', { tool: def.name, args: a, docId: target.id, sidecar }, cm)
      if (r.isError) return r
      const body = JSON.parse((r.content[0] as { text: string }).text) as { result: unknown; sidecar?: Sidecar }
      // Only what the tool added or changed: a thread or decision written meanwhile stays.
      if (body.sidecar && target.path) await d.sidecars.update(target.path, (cur) => mergeChanges(sidecar!, body.sidecar!, cur))
      return textResult(body.result)
    }
    return target.path ? d.sidecars.lock(target.path, inWindow) : inWindow()
  }

  async function run(def: ToolDef, a: Record<string, unknown>, cm: AgentCallMeta): Promise<AgentToolResult> {
    const name = def.name
    if (DOC_TOOLS.has(name)) return docTool(def, a, cm)
    if (name === 'pdf_to_word') {
      const ctx = await windowContext(cm)
      const p = resolvePath(String(a.path), baseOf(ctx))
      const out = resolvePath(String(a.out_path), baseOf(ctx))
      if (!/\.docx$/i.test(out)) throw new Error('out_path must end in .docx.')
      if (await exists(out)) throw new Error(`${out} already exists. Give another out_path.`)
      const pdf = await readPdf(p)
      if (!(await d.bridge.whenReady(15_000))) throw new Error('The LeafWorks window is not ready, and Word documents are made there. Try again in a moment.')
      return d.sidecars.lock(out, () => d.bridge.call('word', { tool: 'from_pdf', path: out, pdf }, cm, 180_000))
    }
    if (name.startsWith('pdf_')) {
      const ctx = await windowContext(cm)
      const r = await runPdfTool(name, a, {
        base: baseOf(ctx),
        policy: 'agent',
        author: cm.client,
        standardFonts: standardFonts(),
        renderPage: (bytes, page, scale) => renderPdfPage(bytes, page, scale)
      })
      if ('image' in r) {
        return { content: [{ type: 'image', data: r.image.png.toString('base64'), mimeType: 'image/png' }, { type: 'text', text: JSON.stringify({ pages: r.image.pages }) }] }
      }
      return textResult(r.json)
    }
    const settings = await d.settings.load()
    switch (name) {
      case 'get_context':
      case 'list_documents': {
        const ctx = await windowContext(cm)
        const documents = ctx.documents
        if (name === 'list_documents') return textResult({ documents, ...(a.recent === true ? { recent: settings.recent } : {}) })
        return textResult({
          documents,
          focused: ctx.focused,
          selection: ctx.selection,
          agents: settings.agents.mode,
          styles: allStyles().map((s) => ({ id: s.id, name: s.name, ...(isBuiltinStyle(s.id) ? {} : { user: true }) })),
          templates: TEMPLATES,
          kitTemplates: kitContext(await d.kits()),
          commandLine: d.exe
        })
      }
      case 'open_document': {
        const ctx = await windowContext(cm)
        const base = baseOf(ctx)
        const p = String(a.path)
        const full = path.isAbsolute(p) ? p : base ? path.resolve(base, p) : null
        if (!full) throw new Error(`"${p}" is a relative path and no saved document is focused to start from. Give the full path.`)
        if (/\.(leafworks|press)$/i.test(full)) throw new Error('A package unpacks into a folder the user picks, so the user opens it (double-click it, or File > Open). Then the tools work on its document.')
        if (!/\.(md|docx|pdf)$/i.test(full)) throw new Error(`LeafWorks opens .md, .docx and .pdf files. ${path.basename(full)} is none of them.`)
        if (!(await exists(full))) throw new Error(`There is no file at ${full}. Check the path.`)
        const r = await d.bridge.call('open', { path: full }, cm)
        if (!r.isError) d.reveal()
        return r
      }
      case 'save': {
        const { target } = await targetOf(a.doc, cm)
        if (target.kind === 'word') {
          if (!target.id) return textResult({ ok: true, opened: 'headless', note: 'Changes to a Word document that is not open are written as they are made, so there is nothing to save.' })
          return wordCall(target, { tool: 'save', args: {} }, cm)
        }
        if (target.kind === 'file') return textResult({ ok: true, opened: 'headless', note: 'Changes to a document that is not open are written as they are made, so there is nothing to save.' })
        return d.bridge.call('save', { docId: target.id }, cm)
      }
      case 'create_document': {
        const ctx = await windowContext(cm)
        if (typeof a.path === 'string' && /\.docx$/i.test(a.path)) {
          if (a.template !== 'blank') throw new Error('A Word document starts blank: give template "blank", the title, and the body as markdown.')
          if (a.meta !== undefined || a.answers !== undefined || a.example !== undefined) throw new Error('meta, answers and example are for TG documents. For a Word document, give the body as markdown.')
          const base = baseOf(ctx)
          const full = path.isAbsolute(a.path) ? a.path : base ? path.resolve(base, a.path) : null
          if (!full) throw new Error(`"${a.path}" is a relative path and no saved document is focused to start from. Give the full path.`)
          if (await exists(full)) throw new Error(`${full} already exists. Give another path; LeafWorks never overwrites a file with a new document.`)
          if (!(await d.bridge.whenReady(15_000))) throw new Error('The LeafWorks window is not ready, and Word documents are made there. Try again in a moment.')
          return d.sidecars.lock(full, () => d.bridge.call('word', { tool: 'create', path: full, title: String(a.title ?? ''), markdown: typeof a.markdown === 'string' ? a.markdown : '' }, cm, 120_000))
        }
        if (typeof a.markdown === 'string') throw new Error('markdown is for Word documents. A TG document starts from its template; then use insert_markdown.')
        return textResult(await createDocument(a, { base: baseOf(ctx), kits: await d.kits(), author: settings.profile.name, now: new Date() }))
      }
      case 'export_pdf':
      case 'render_page': {
        const { target } = await targetOf(a.doc, cm)
        if (target.kind === 'word') {
          const r = await wordCall(target, { tool: 'paged', args: {} }, cm)
          if (r.isError) return r
          const paged = JSON.parse((r.content[0] as { text: string }).text) as { html: string; css: string; name: string }
          if (name === 'render_page') {
            const img = await wordPagePng(paged.html, paged.css, Number(a.page), typeof a.scale === 'number' ? a.scale : 1)
            return { content: [{ type: 'image', data: img.png.toString('base64'), mimeType: 'image/png' }, { type: 'text', text: JSON.stringify({ pages: img.pages }) }] }
          }
          const base = target.path ? path.dirname(target.path) : null
          const given = typeof a.out_path === 'string' && a.out_path ? a.out_path : null
          if (!given && !target.path) throw new Error('This Word document has never been saved. Give out_path for the PDF.')
          const out = given ? (path.isAbsolute(given) ? given : base ? path.resolve(base, given) : null) : target.path!.replace(/\.docx$/i, '.pdf')
          if (!out) throw new Error(`"${given}" is a relative path and the document has no folder yet. Give the full path.`)
          if (!/\.pdf$/i.test(out)) throw new Error('out_path must end in .pdf.')
          const o = await wordPdf(paged.html, paged.css, out, a.pdfa === true)
          return textResult({ path: out, pages: o.pages, bytes: o.bytes, ...(a.pdfa === true ? { pdfa: '2u' } : {}) })
        }
        if (target.kind !== 'open' && target.kind !== 'file') throw new Error('Not a document.')
        const { path: docPath, text } = await textOf(target, cm)
        if (name === 'render_page') {
          const r = await renderDocPage(docPath, text, Number(a.page), typeof a.scale === 'number' ? a.scale : 1)
          return { content: [{ type: 'image', data: r.png.toString('base64'), mimeType: 'image/png' }, { type: 'text', text: JSON.stringify({ pages: r.pages }) }] }
        }
        const base = path.dirname(docPath)
        const out = typeof a.out_path === 'string' && a.out_path ? (path.isAbsolute(a.out_path) ? a.out_path : path.resolve(base, a.out_path)) : undefined
        if (out && !/\.pdf$/i.test(out)) throw new Error('out_path must end in .pdf.')
        if (out && samePath(out, docPath)) throw new Error('out_path is the document itself. Give a .pdf path.')
        const o = await exportDocFile({ docPath, text, ...(out ? { outPath: out } : {}), ...(typeof a.style === 'string' ? { styleId: a.style } : {}), ...(a.page === 'letter' || a.page === 'a4' ? { page: a.page } : {}), ...(a.pdfa === true ? { pdfa: true } : {}) })
        if (o.kind === 'blocked') return errorResult(`${o.message}${o.source.errors ? ` ${o.source.issues.filter((i) => i.severity === 'error').slice(0, 5).map((i) => `${i.at.label ?? i.at.id}: ${i.message}`).join(' | ')}` : ''}`)
        const pdfIssues = o.result.issues
        return textResult({
          path: o.result.path,
          pages: o.result.pages,
          ...(a.pdfa === true ? { pdfa: '2u' } : {}),
          preflight: {
            errors: pdfIssues.filter((i) => i.severity === 'error').length,
            warnings: pdfIssues.filter((i) => i.severity === 'warning').length,
            issues: pdfIssues.filter((i) => i.severity !== 'info')
          },
          source: { errors: o.source.errors, warnings: o.source.warnings }
        })
      }
      default:
        throw new Error(`${name} is not available.`)
    }
  }

  return {
    serverInfo: { name: SERVER_NAME, version: d.version },
    instructions: INSTRUCTIONS,
    tools: () => TOOLS,
    async call(name, args, meta): Promise<AgentToolResult> {
      const def = TOOL_BY_NAME.get(name)
      if (!def) return errorResult(`Unknown tool ${name}.`)
      // create_document's template list is the built-in ones and the kit types loaded now.
      const bad = validateArgs(name === 'create_document' ? withKitTemplates(def, await d.kits()) : def, args)
      if (bad) return errorResult(bad)
      const settings = await d.settings.load()
      const g = gate(settings.agents.mode, def)
      const refused = refusalText(settings.agents.mode, def)
      if (g === 'refuse') {
        const res = errorResult(refused ?? 'This tool is not available.')
        d.send('press:agent.activity', { at: new Date().toISOString(), client: meta.client, runId: runFor(meta), tool: name, args: fold(args), ok: false, detail: summary(res), gate: 'run' })
        return res
      }
      const cm: AgentCallMeta = { client: meta.client, runId: runFor(meta), gate: g }
      let res: AgentToolResult
      try {
        res = await run(def, args, cm)
      } catch (e) {
        res = errorResult(plainMessage(e))
      }
      d.send('press:agent.activity', { at: new Date().toISOString(), client: meta.client, runId: cm.runId, tool: name, args: fold(args), ok: !res.isError, detail: summary(res), gate: g })
      return res
    }
  }
}

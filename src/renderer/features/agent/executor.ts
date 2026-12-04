// Runs the tool calls main hands over for documents that are open in this window (main/agent/bridge.ts). The window
// owns open documents, so an edit goes through the store as one undo step per run and a read sees unsaved changes.
// The tools themselves are the pure ones in src/shared/agent/docTools.ts; this file only supplies the open document
// and puts the result back.
import type { AgentCallMeta, AgentToolResult } from '@shared/api'
import { agentAuthor } from '@shared/agent/author'
import { OpError } from '@shared/ops/docOps'
import { isDocTool, runDocTool, ToolError } from '@shared/agent/docTools'
import { errorResult, textResult } from '@shared/agent/mcpProtocol'
import { TOOL_BY_NAME } from '@shared/agent/tools'
import { newId } from '@shared/ids'
import { emptySidecar, type Sidecar } from '@shared/review/sidecar'
import type { FigureStatus } from '@shared/preflight/rules'
import type { PressDoc } from '@shared/tg/model'
import { apply, currentDoc, currentText, info, openDocument, saveDocument, session, useDocs } from '../../store/documents'
import { setPage, usePages } from '../../store/pages'
import { isDirty as pdfDirty, openPdf, usePdfs } from '../../store/pdfs'
import { disposeWordSession, openDetachedWord, openWordDocument, pagedWord, saveWord, useWords, wordBytes, wordInfo, wordSession, type WordSession } from '../../store/words'
import { isWordRead, runWordTool, WordToolError } from '../../word/agentTools'
import { blankDocx } from '../../word/template'
import { fillWordFromPdf, NO_TEXT, readPdfForWord } from '../../pages/pdf/toWordDoc'
import { adoptThreads, liveThreads } from '../../store/review'
import { useSettings } from '../../store/settings'
import { noteRunTouched } from './runs'

type Args = Record<string, unknown>

const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i

/** The document's text at the end of a run's last change to it, by `runId|docId`: a different text means someone else edited since. */
const endings = new Map<string, import('@tiptap/pm/model').Node>()
/** `runId|docId` pairs that have their before-agent snapshot. */
const snapped = new Set<string>()

function figurePaths(doc: PressDoc, tool: string, args: Args): string[] {
  const paths = new Set<string>()
  for (const b of doc.blocks) if (b.type === 'figure') paths.add(b.path)
  if (tool === 'insert_figure' && typeof args.path === 'string') paths.add(args.path)
  if (tool === 'insert_markdown' && typeof args.markdown === 'string') {
    for (const m of args.markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)) paths.add(m[1])
  }
  return [...paths]
}

/** What each figure of the document is on disk, so preflight can report a missing one. */
async function figureLookup(docPath: string | null, doc: PressDoc, tool: string, args: Args): Promise<(p: string) => FigureStatus> {
  const paths = figurePaths(doc, tool, args)
  let known: Record<string, FigureStatus> = {}
  if (docPath && paths.length) known = await window.press.files.figures(docPath, paths).catch(() => ({}))
  return (p) => known[p] ?? (IMAGE.test(p) ? 'ok' : 'not-image')
}

/**
 * What agents see as open: TG documents, Word documents and PDFs, each with its kind, and the one in front (the PDF page's
 * PDF while that page is showing, else the Word or TG document in front on the Write page).
 */
function contextOf(): unknown {
  const st = useDocs.getState()
  const words = useWords.getState()
  const pdfs = usePdfs.getState()
  const onPdf = usePages.getState().page === 'pdf'
  const front = onPdf && pdfs.focused ? pdfs.focused : (words.focused ?? st.focused)
  const tg = st.docs.map((d) => ({ id: d.id, kind: 'tg', path: d.path, name: d.name, style: d.style, dirty: d.dirty, focused: d.id === front }))
  const word = words.docs.map((d) => ({ id: d.id, kind: 'word', path: d.path, name: d.name, dirty: d.dirty, focused: d.id === front }))
  const pdf = pdfs.docs.map((d) => ({ id: d.id, kind: 'pdf', path: d.path, name: d.name, pages: d.pages, dirty: pdfDirty(d), focused: d.id === front }))
  const ws = wordSession(front)
  if (ws) {
    const { from, to, empty } = ws.editor.state.selection
    return { documents: [...tg, ...word, ...pdf], focused: front, selection: { doc: ws.id, text: empty ? '' : ws.editor.state.doc.textBetween(from, to, ' ').slice(0, 2000) } }
  }
  if (onPdf && pdfs.focused) return { documents: [...tg, ...word, ...pdf], focused: front, selection: null }
  const focused = st.focused
  const s = session(focused)
  let selection: unknown = null
  if (s) {
    const { from, to, empty } = s.editor.state.selection
    const block = st.selected
    const label = block ? (currentDoc(s.id)?.blocks.find((b) => b.id === block) as { label?: string | null } | undefined)?.label : undefined
    selection = {
      doc: s.id,
      ...(block ? { anchor: { id: block, ...(label ? { label } : {}) } } : {}),
      text: empty ? '' : s.editor.state.doc.textBetween(from, to, ' ').slice(0, 2000)
    }
  }
  return { documents: [...tg, ...word, ...pdf], focused, selection }
}

/** `runId|path` pairs whose before-agent copy of a Word document is kept. */
const wordSnapped = new Set<string>()

async function keepBefore(runId: string, path: string | null, bytes: () => Uint8Array): Promise<void> {
  if (!path) return
  const key = `${runId}|${path.toLowerCase()}`
  if (wordSnapped.has(key)) return
  if (wordSnapped.size > 500) wordSnapped.clear()
  wordSnapped.add(key)
  await window.press.history.keepBytes(path, bytes(), 'before-agent').catch(() => {})
}

interface WordArgs {
  tool: string
  args: Args
  /** An open Word document, or a .docx path that isn't open. */
  docId?: string
  path?: string
  image?: { bytes: Uint8Array; ext: string; name: string }
  title?: string
  markdown?: string
  /** from_pdf: the PDF's bytes, read by main. */
  pdf?: Uint8Array
}

/**
 * A tool on a Word document (word/agentTools.ts). An open one is edited in its window, unsaved like any edit; a file
 * that isn't open is read without a tab, changed, and written back at once, with its before-agent copy in History.
 */
async function runWord(a: WordArgs, meta: AgentCallMeta): Promise<AgentToolResult> {
  const author = agentAuthor(meta.client, useSettings.getState().settings.profile.name).name
  const run = async (s: WordSession): Promise<{ result: unknown; changed: boolean }> => {
    if (a.tool === 'paged') return { result: { ...pagedWord(s), name: (s.path ?? wordInfo(s.id)?.name ?? 'Document.docx').split(/[\\/]/).pop() }, changed: false }
    if (!isWordRead(a.tool)) await keepBefore(meta.runId, s.path, () => wordBytes(s))
    return runWordTool(s, { tool: a.tool, args: a.args, gate: meta.gate === 'suggest' ? 'suggest' : 'run', author, ...(a.image ? { image: a.image } : {}) })
  }
  try {
    if (a.tool === 'from_pdf') {
      const { blocks, pictures } = await readPdfForWord(new Uint8Array(a.pdf!))
      if (!blocks.some((b) => b.kind !== 'image')) return errorResult(NO_TEXT)
      const s = openDetachedWord(blankDocx(), a.path ?? null)
      try {
        fillWordFromPdf(s, blocks, pictures)
        await window.press.files.saveBytes(a.path!, wordBytes(s))
        return textResult({ path: a.path, headings: blocks.filter((b) => b.kind === 'heading').length, paragraphs: blocks.filter((b) => b.kind === 'para').length, pictures: pictures.size, note: 'A draft: check the headings, lists and pictures.' })
      } finally {
        disposeWordSession(s)
      }
    }
    if (a.tool === 'create') {
      const s = openDetachedWord(blankDocx(), a.path ?? null)
      try {
        const body = [a.title ? `<!-- style: Title -->\n${a.title.replace(/[\\*[\]<{~]/g, (c) => `\\${c}`)}` : '', a.markdown ?? ''].filter(Boolean).join('\n\n')
        if (body) await runWordTool(s, { tool: 'replace_blocks', args: { from: 'start', to: 'end', markdown: body }, gate: 'run', author })
        await window.press.files.saveBytes(a.path!, wordBytes(s))
        return textResult({ ok: true, path: a.path, blocks: s.editor.state.doc.childCount })
      } finally {
        disposeWordSession(s)
      }
    }
    if (a.docId) {
      const s = wordSession(a.docId)
      if (!s) return errorResult('That Word document was closed in LeafWorks. Call get_context for what is open now.')
      if (a.tool === 'save') {
        if (!s.path) return errorResult('This Word document has never been saved, so it has no file yet. Ask the user to save it with Ctrl+S first.')
        return (await saveWord(s.id)) ? textResult({ ok: true, path: s.path }) : errorResult('LeafWorks could not save the document. The user has a message about why.')
      }
      return textResult((await run(s)).result)
    }
    const path = String(a.path)
    const bytes = await window.press.files.readBytes(path)
    const s = openDetachedWord(bytes, path)
    try {
      const out = await run(s)
      if (out.changed) {
        await window.press.files.saveBytes(path, wordBytes(s))
        return textResult(typeof out.result === 'object' && out.result !== null ? { ...out.result, opened: 'headless' } : out.result)
      }
      return textResult(out.result)
    } finally {
      disposeWordSession(s)
    }
  } catch (e) {
    if (e instanceof WordToolError) return errorResult(e.message)
    return errorResult(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
  }
}

async function runDoc(a: { tool: string; args: Args; docId: string; sidecar: Sidecar | null }, meta: AgentCallMeta): Promise<AgentToolResult> {
  const s = session(a.docId)
  if (!s) return errorResult('That document was closed in LeafWorks. Call get_context for the documents that are open now.')
  const def = TOOL_BY_NAME.get(a.tool)
  const settings = useSettings.getState().settings
  const author = agentAuthor(meta.client, settings.profile.name)
  const writes = def?.group === 'write' && meta.gate === 'run'
  const key = `${meta.runId}|${a.docId}`

  // Everything that waits comes first; from runDocTool to the editor nothing yields, so the document can't change under it.
  const figures = await figureLookup(s.path, currentDoc(a.docId)!, a.tool, a.args)
  if (writes && s.path && !snapped.has(key)) {
    if (snapped.size > 500) snapped.clear()
    snapped.add(key)
    const text = currentText(a.docId)
    if (text !== null) await window.press.history.snapshot(s.path, text, 'before-agent').catch(() => {})
  }
  if (!session(a.docId)) return errorResult('That document was closed in LeafWorks. Call get_context for the documents that are open now.')

  try {
    const doc = currentDoc(a.docId)!
    // The comments the window shows (some not written yet) are the ones the tool reads and adds to.
    const base = a.sidecar ?? emptySidecar()
    const threads = liveThreads(a.docId)
    const out = runDocTool(a.tool, a.args, doc, threads ? { ...base, threads } : base, { gate: meta.gate, author, runId: meta.runId, now: new Date().toISOString(), newId: () => newId(), figures })
    if (out.sidecar) adoptThreads(a.docId, out.sidecar.threads)
    if (out.op) {
      // Joining the run's undo step only holds while nobody else changed the document since the run's last change.
      const last = endings.get(key)
      if (s.group?.id === meta.runId && last && !last.eq(s.editor.state.doc)) s.group = null
      apply(a.docId, () => out.op!, { group: meta.runId })
      endings.set(key, s.editor.state.doc)
      noteRunTouched(meta.runId, a.docId)
    }
    return textResult({ result: out.result, ...(out.sidecar ? { sidecar: out.sidecar } : {}) })
  } catch (e) {
    if (e instanceof OpError || e instanceof ToolError) return errorResult(e.message)
    return errorResult(e instanceof Error ? e.message : String(e))
  }
}

export async function handleCall(tool: string, args: Args, meta: AgentCallMeta): Promise<AgentToolResult> {
  switch (tool) {
    case 'context':
      return textResult(contextOf())
    case 'text': {
      const t = currentText(String(args.docId))
      return t === null ? errorResult('That document was closed in LeafWorks.') : textResult({ text: t })
    }
    case 'open': {
      const path = String(args.path)
      const pdf = /\.pdf$/i.test(path)
      const id = pdf ? await openPdf(path) : /\.docx$/i.test(path) ? await openWordDocument(path) : await openDocument(path)
      if (!id) return errorResult(`LeafWorks could not open ${path}. Check the path.`)
      setPage(pdf ? 'pdf' : 'write')
      return textResult({ id, path })
    }
    case 'word':
      return runWord(args as unknown as WordArgs, meta)
    case 'save': {
      const id = String(args.docId)
      const s = session(id)
      if (!s) return errorResult('That document was closed in LeafWorks.')
      if (!s.path) return errorResult('This document has never been saved, so it has no file yet. Ask the user to save it with Ctrl+S first.')
      const ok = await saveDocument(id)
      return ok ? textResult({ ok: true, path: s.path, dirty: info(id)?.dirty ?? false }) : errorResult('LeafWorks could not save the document. The user has a message about why.')
    }
    case 'doc':
      if (!isDocTool(String(args.tool))) return errorResult(`${String(args.tool)} is not a document tool.`)
      return runDoc(args as unknown as Parameters<typeof runDoc>[0], meta)
    default:
      return errorResult(`The window does not run ${tool}.`)
  }
}

let wired = false

/** Starts answering main's tool calls and tells main the window can take them. */
export function registerAgentBridge(): void {
  if (wired) return
  wired = true
  window.press.agent.onCall((id, tool, args, meta) => {
    void handleCall(tool, (args ?? {}) as Args, meta).then(
      (r) => window.press.agent.reply(id, r),
      (e: unknown) => window.press.agent.reply(id, errorResult(e instanceof Error ? e.message : String(e)))
    )
  })
  window.press.agent.ready()
}

/** Whether the last change of this run to the document is still the newest thing in its undo history. */
export function runUndoable(runId: string, docId: string): boolean {
  const s = session(docId)
  const end = endings.get(`${runId}|${docId}`)
  return !!s && !!end && s.group?.id === runId && end.eq(s.editor.state.doc)
}

/** Undoes everything a run changed in the document, as one step. Returns false when something else changed it since. */
export function undoRunIn(runId: string, docId: string): boolean {
  if (!runUndoable(runId, docId)) return false
  const s = session(docId)!
  s.editor.commands.undo()
  endings.delete(`${runId}|${docId}`)
  s.group = null
  return true
}

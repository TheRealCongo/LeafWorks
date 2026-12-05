/**
 * Open documents. Each one is a session: its TipTap editor (the truth for editing), the PressDoc that matches it
 * (the truth for the file, in the editor's TgDoc plugin), the text as last loaded or saved (the base for
 * merges), and its history timer. The zustand store holds what the interface shows: names, dirty flags, word and
 * issue counts, banners.
 *
 * Every change from outside the editor goes through an op (src/shared/ops) and `apply`, so it is one undo step.
 */
import { Editor, getSchema } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { create } from 'zustand'
import type { MetaEntry, PressDoc } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { plainText } from '@shared/tg/inline'
import { carryIds } from '@shared/tg/carryIds'
import { OpError, setMeta, type OpResult } from '@shared/ops/docOps'
import { preflightSource, type PreflightResult } from '@shared/preflight/source'
import { styleForDoc, unknownStyleOf } from '@shared/styles/manifest'
import { mergeTg, mergedText, resolveMerge, type MergeResult } from '@shared/merge'
import { newId } from '@shared/ids'
import type { HistoryEntry } from '@shared/api'
import { docToPm, rememberSources } from '../editor/pm'
import { applyDocToEditor, editorDoc, setDocPath, TgDoc, TgKeys, type TgSessionLink } from '../editor/extensions'
import { TgComments } from '../editor/decorations/comments'
import { TgCover } from '../editor/cover'
import { TgFind } from '../editor/find'
import { TgSuggestions } from '../editor/decorations/suggestions'
import { tgExtensions, type TgContext } from '../editor/schema'
import { chooseDialog } from '../ui/dialogs'
import { notify } from './notices'
import { useSettings } from './settings'

export type Banner = { kind: 'changed'; theirs: string } | { kind: 'deleted' } | null

export interface DocInfo {
  id: string
  path: string | null
  name: string
  dirty: boolean
  /** The name of the style the document prints in, and its id. */
  style: string
  styleId: string
  /** The style the document names when LeafWorks doesn't have it (it then prints as Paper); null otherwise. */
  unknownStyle: string | null
  words: number
  issues: PreflightResult | null
  banner: Banner
}

interface DocsState {
  docs: DocInfo[]
  focused: string | null
  /**
   * The focused document's selected top-level block (Outline and Inspector follow it), or COVER when its cover is
   * selected (a field on the cover, the Outline's Cover row, the Inspector's cover fields).
   */
  selected: string | null
}

/** `selected` when the cover is selected: the id preflight gives the front matter's issues (META_ID). */
export const COVER = 'meta'

export const useDocs = create<DocsState>(() => ({ docs: [], focused: null, selected: null }))

export interface Session {
  id: string
  path: string | null
  editor: Editor
  /** The element the editor draws into; the Editor pane adopts it while the document is focused. */
  host: HTMLDivElement
  /** The cover's element at the top of the Draft (editor/cover.ts); the Editor pane draws the cover into it. */
  cover: HTMLDivElement
  /** Whether the cover was selected when the document was last in front, so it is again when it comes back. */
  coverOn: boolean
  context: TgContext
  link: TgSessionLink
  /** The ProseMirror document as last loaded or saved: dirty is "not equal to this". */
  saved: PmNode
  /** The text as last loaded or saved: the merge base. */
  baseText: string
  /** The open undo group (agent runs, grouped applies). */
  group: { id: string; tr: import('@tiptap/pm/state').Transaction } | null
  timer: ReturnType<typeof setInterval> | null
  checkTimer: ReturnType<typeof setTimeout> | null
}

const sessions = new Map<string, Session>()

/** Things other features follow (Review keeps its comments in step with the document). Each is optional. */
export interface DocHooks {
  /** A document was opened (or made); it has a path unless it is new. */
  open?: (id: string) => void
  /** The text changed, by typing, an op, a reload or a restore. */
  change?: (id: string) => void
  /** The file was written. */
  save?: (id: string, path: string) => void
  /** The file was reloaded from disk after it changed there. */
  reload?: (id: string) => void
  /** The document is about to close. */
  close?: (id: string) => void
}
const hooks: DocHooks[] = []

/** Registers hooks; returns a function that removes them. */
export function onDocEvents(h: DocHooks): () => void {
  hooks.push(h)
  return () => {
    const k = hooks.indexOf(h)
    if (k >= 0) hooks.splice(k, 1)
  }
}

/** Transaction timings in ms, kept in test runs for the typing-speed check. */
export const timings: number[] = []

export function session(id: string | null | undefined): Session | undefined {
  return id ? sessions.get(id) : undefined
}

export function focusedSession(): Session | undefined {
  return session(useDocs.getState().focused)
}

export function currentDoc(id: string): PressDoc | null {
  const s = sessions.get(id)
  return s ? editorDoc(s.editor.state) : null
}

export function currentText(id: string): string | null {
  const d = currentDoc(id)
  return d ? serializeTg(d) : null
}

const SNAPSHOT_EVERY = 10 * 60 * 1000
const CHECK_DELAY = 300

const nameOf = (path: string | null): string => (path ? path.split(/[\\/]/).pop() || path : 'Untitled.md')

function patchInfo(id: string, patch: Partial<DocInfo>): void {
  useDocs.setState((s) => ({ docs: s.docs.map((d) => (d.id === id ? { ...d, ...patch } : d)) }))
}

export function info(id: string | null): DocInfo | undefined {
  return useDocs.getState().docs.find((d) => d.id === id)
}

function countWords(doc: PressDoc): number {
  let n = 0
  const add = (s: string): void => {
    const m = s.match(/\S+/g)
    if (m) n += m.length
  }
  for (const b of doc.blocks) {
    if (b.type === 'para' || b.type === 'note' || b.type === 'bullet' || b.type === 'subhead') add(plainText(b.text))
    else if (b.type === 'band') add(plainText(b.title))
    else if (b.type === 'part') add(b.title)
    else if (b.type === 'table') {
      for (const row of b.rows) for (const c of row) add(plainText(c))
      if (b.caption) add(plainText(b.caption.text))
    } else if (b.type === 'figure') add(plainText(b.caption.text))
  }
  return n
}

/** The Draft view's look depends on the document's style: the editor's element names it (data-style). */
function markStyle(editor: Editor, doc: PressDoc): void {
  const id = styleForDoc(doc).id
  const dom = editor.view?.dom
  if (dom && dom.getAttribute('data-style') !== id) dom.setAttribute('data-style', id)
}

/** What the top bar and the style list show about a document's style. */
function styleInfo(doc: PressDoc): Pick<DocInfo, 'style' | 'styleId' | 'unknownStyle'> {
  const st = styleForDoc(doc)
  return { style: st.name, styleId: st.id, unknownStyle: unknownStyleOf(doc) }
}

/** Reads every open document's style again, after the user's styles changed (Library › Styles). */
export function restyleOpenDocs(): void {
  for (const s of sessions.values()) scheduleCheck(s)
}

/** Preflight and the word count, 300 ms after the last change. */
function scheduleCheck(s: Session): void {
  if (s.checkTimer) clearTimeout(s.checkTimer)
  s.checkTimer = setTimeout(() => {
    s.checkTimer = null
    const doc = editorDoc(s.editor.state)
    let issues: PreflightResult | null = null
    try {
      issues = preflightSource(doc)
    } catch {
      issues = null
    }
    patchInfo(s.id, { words: countWords(doc), issues, ...styleInfo(doc) })
    markStyle(s.editor, doc)
  }, CHECK_DELAY)
}

function updateTitle(): void {
  const d = info(useDocs.getState().focused)
  const title = d ? `${d.name}${d.dirty ? ' ●' : ''} — LeafWorks` : 'LeafWorks'
  void window.press.app.setTitle(title).catch(() => {})
}

function syncDirty(s: Session): void {
  const dirty = !s.editor.state.doc.eq(s.saved)
  const d = info(s.id)
  if (d && d.dirty !== dirty) {
    patchInfo(s.id, { dirty })
    updateTitle()
  }
  if (dirty && !s.timer && s.path) {
    s.timer = setInterval(() => {
      const t = currentText(s.id)
      if (t !== null && s.path && info(s.id)?.dirty) void window.press.history.snapshot(s.path, t, 'timer').catch(() => {})
    }, SNAPSHOT_EVERY)
  } else if (!dirty && s.timer) {
    clearInterval(s.timer)
    s.timer = null
  }
}

function selectedBlock(s: Session): string | null {
  const $from = s.editor.state.selection.$from
  const node = $from.depth >= 1 ? $from.node(1) : s.editor.state.doc.nodeAt($from.pos)
  return (node?.attrs.id as string | undefined) ?? null
}

/** Selects the cover (COVER) or a block of a document; the Outline and the Inspector follow the focused one's. */
function select(s: Session, sel: string | null): void {
  s.coverOn = sel === COVER
  if (useDocs.getState().focused === s.id && useDocs.getState().selected !== sel) useDocs.setState({ selected: sel })
}

/** The block the caret is in, whatever is selected (the cover may be). */
export function caretBlock(id: string | null = useDocs.getState().focused): string | null {
  const s = session(id)
  return s ? selectedBlock(s) : null
}

/** Selects the cover of a document: a field on it, the Outline's Cover row. */
export function selectCover(id: string | null = useDocs.getState().focused): void {
  const s = session(id)
  if (s) select(s, COVER)
}

function createSession(doc: PressDoc, text: string, path: string | null): Session {
  const id = newId('d_')
  const context: TgContext = { docPath: path }
  const link: TgSessionLink = {
    keep: rememberSources(doc),
    initialDoc: doc,
    numbering: () => styleForDoc(sessions.get(id) ? editorDoc(sessions.get(id)!.editor.state) : doc).structure.numbering
  }
  const cover = document.createElement('div')
  cover.className = 'lw-cover-wrap'
  cover.dataset.coverFor = id
  const extensions = tgExtensions(context, [TgDoc.configure({ link }), TgKeys, TgFind, TgSuggestions, TgComments, TgCover.configure({ el: cover })])
  const schema = getSchema(extensions)
  const host = document.createElement('div')
  host.className = 'doc-host'
  const editor = new Editor({
    element: host,
    extensions,
    content: docToPm(doc, schema).toJSON(),
    injectCSS: false,
    editorProps: { attributes: { class: 'doc-surface', spellcheck: 'true', 'data-doc': id } }
  })
  const s: Session = { id, path, editor, host, cover, coverOn: true, context, link, saved: editor.state.doc, baseText: text, group: null, timer: null, checkTimer: null }
  markStyle(editor, doc)
  if (window.__pressTest) {
    const view = editor.view
    const dispatch = view.dispatch.bind(view)
    view.dispatch = (tr) => {
      const t0 = performance.now()
      dispatch(tr)
      timings.push(performance.now() - t0)
    }
  }
  editor.on('transaction', ({ transaction }) => {
    if (transaction.docChanged) {
      syncDirty(s)
      scheduleCheck(s)
      for (const h of hooks) h.change?.(id)
    }
    // A cover change (typed on the cover, or its Undo) selects the cover; the caret moving, or the text changing,
    // selects the block the caret is in. Other steps (find, comments) leave the selection as it is.
    if (transaction.docChanged && transaction.before.attrs.meta !== transaction.doc.attrs.meta) select(s, COVER)
    else if (transaction.docChanged || transaction.selectionSet) select(s, selectedBlock(s))
  })
  // Back in the text (a click where the caret already was): the selection is its block again.
  editor.on('focus', () => select(s, selectedBlock(s)))
  sessions.set(id, s)
  return s
}

function addDoc(s: Session, doc: PressDoc): void {
  const d: DocInfo = { id: s.id, path: s.path, name: nameOf(s.path), dirty: false, ...styleInfo(doc), words: countWords(doc), issues: null, banner: null }
  // A document opens with its cover selected, so the Inspector shows its fields.
  useDocs.setState((st) => ({ docs: [...st.docs, d], focused: s.id, selected: COVER }))
  scheduleCheck(s)
  updateTitle()
  for (const h of hooks) h.open?.(s.id)
}

/** Opens a document from disk (or focuses it when it is open already). Returns its id. */
export async function openDocument(path: string): Promise<string | null> {
  const open = [...sessions.values()].find((s) => s.path && s.path.toLowerCase() === path.toLowerCase())
  if (open) {
    focusDocument(open.id)
    return open.id
  }
  let file
  try {
    file = await window.press.files.read(path)
  } catch (e) {
    notify('error', e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))
    return null
  }
  const doc = parseTg(file.text, path)
  const s = createSession(doc, file.text, path)
  addDoc(s, doc)
  await window.press.files.watch(path).catch(() => {})
  await window.press.files.addRecent(path, 'doc').then((recent) => useSettings.setState((st) => ({ settings: { ...st.settings, recent } }))).catch(() => {})
  return s.id
}

/**
 * A new, unsaved document. With `text` it starts with that Markdown (a PDF converted to a draft, brief 07); with
 * `meta` it starts with that front matter (New TG document: the style picked and the fields it needs, empty). It counts
 * as unchanged: closing it right away asks nothing.
 */
export function newDocument(text = '', meta: MetaEntry[] = []): string {
  const eol = navigator.userAgent.includes('Windows') ? '\r\n' : '\n'
  const parsed: PressDoc = { ...parseTg(text, null), eol }
  const doc: PressDoc = meta.length ? { ...parsed, meta, metaSrc: null } : parsed
  const s = createSession(doc, '', null)
  addDoc(s, doc)
  return s.id
}

/**
 * A new, unsaved document that starts with this text: a template filled in, or minutes made from a transcript. It
 * counts as changed from the start, so closing it asks about saving, and nothing is written until the user saves.
 */
export function newDocumentFromText(text: string): string {
  const eol = navigator.userAgent.includes('Windows') ? '\u000d\u000a' : '\u000a'
  const doc = parseTg(text.replace(/\u000d?\u000a/g, eol), null)
  const s = createSession(doc, '', null)
  addDoc(s, doc)
  s.saved = docToPm(parseTg('', null), s.editor.schema)
  syncDirty(s)
  return s.id
}

type FirstSaveHook = (docId: string, path: string) => Promise<void> | void
const firstSaveHooks: FirstSaveHook[] = []

/** Runs `fn` after a document that had no file is saved for the first time (it now has a folder). Returns a function that removes it. */
export function onFirstSave(fn: FirstSaveHook): () => void {
  firstSaveHooks.push(fn)
  return () => {
    const k = firstSaveHooks.indexOf(fn)
    if (k >= 0) firstSaveHooks.splice(k, 1)
  }
}

export function focusDocument(id: string): void {
  const s = sessions.get(id)
  if (!s) return
  useDocs.setState({ focused: id, selected: s.coverOn ? COVER : selectedBlock(s) })
  updateTitle()
}

async function writeTo(s: Session, path: string): Promise<boolean> {
  const text = currentText(s.id)
  if (text === null) return false
  try {
    await window.press.files.save(path, text)
  } catch (e) {
    notify('error', `LeafWorks couldn't save ${nameOf(path)}: ${e instanceof Error ? e.message : String(e)}. Check that the folder exists and isn't read-only, then save again.`)
    return false
  }
  if (s.path !== path) {
    const first = !s.path
    if (s.path) await window.press.files.unwatch(s.path).catch(() => {})
    s.path = path
    s.context.docPath = path
    setDocPath(s.editor, path)
    await window.press.files.watch(path).catch(() => {})
    await window.press.files.addRecent(path, 'doc').then((recent) => useSettings.setState((st) => ({ settings: { ...st.settings, recent } }))).catch(() => {})
    if (first) for (const hook of [...firstSaveHooks]) await Promise.resolve(hook(s.id, path)).catch(() => {})
  }
  s.saved = s.editor.state.doc
  s.baseText = text
  patchInfo(s.id, { path, name: nameOf(path), dirty: false, banner: null })
  syncDirty(s)
  updateTitle()
  void window.press.history.snapshot(path, text, 'save').catch(() => {})
  for (const h of hooks) h.save?.(s.id, path)
  return true
}

export async function saveDocument(id: string | null = useDocs.getState().focused): Promise<boolean> {
  const s = session(id)
  if (!s) return false
  if (!s.path) return saveDocumentAs(id)
  return writeTo(s, s.path)
}

export async function saveDocumentAs(id: string | null = useDocs.getState().focused): Promise<boolean> {
  const s = session(id)
  if (!s) return false
  const path = await window.press.files.pickSave(s.path ?? 'Untitled.md')
  if (!path) return false
  return writeTo(s, path)
}

/** Closes a document, asking first when it has unsaved changes. Resolves false when the user cancels. */
export async function closeDocument(id: string): Promise<boolean> {
  const s = sessions.get(id)
  if (!s) return true
  if (info(id)?.dirty) {
    const pick = await chooseDialog({
      title: 'Unsaved changes',
      message: `${info(id)?.name ?? 'This document'} has changes that aren't saved. Save them before closing?`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'discard', label: "Don't save", danger: true },
        { id: 'save', label: 'Save', primary: true }
      ]
    })
    if (pick === null || pick === 'cancel') return false
    if (pick === 'save' && !(await saveDocument(id))) return false
  }
  for (const h of hooks) h.close?.(id)
  if (s.path) await window.press.files.unwatch(s.path).catch(() => {})
  if (s.timer) clearInterval(s.timer)
  if (s.checkTimer) clearTimeout(s.checkTimer)
  s.editor.destroy()
  sessions.delete(id)
  useDocs.setState((st) => {
    const docs = st.docs.filter((d) => d.id !== id)
    const focused = st.focused === id ? (docs[docs.length - 1]?.id ?? null) : st.focused
    const next = session(focused)
    return { docs, focused, selected: next ? (next.coverOn ? COVER : selectedBlock(next)) : null }
  })
  updateTitle()
  return true
}

/** Before the window closes: every document with unsaved changes asks. False keeps the window open. */
export async function closeAll(): Promise<boolean> {
  for (const id of [...sessions.keys()]) if (!(await closeDocument(id))) return false
  return true
}

// ---------------------------------------------------------------- ops, undo and whole-document replacements

/**
 * Runs an op on the document and puts the result in the editor as one undo step. Consecutive applies with the
 * same `group` make a single undo step (an agent run). An op that refuses says why in a notice.
 */
export function apply(id: string | null, op: (doc: PressDoc) => OpResult, opts: { group?: string } = {}): OpResult | null {
  const s = session(id)
  if (!s) return null
  let r: OpResult
  try {
    r = op(editorDoc(s.editor.state))
  } catch (e) {
    if (e instanceof OpError) {
      notify('warn', e.message)
      return null
    }
    throw e
  }
  const merge = opts.group && s.group?.id === opts.group ? s.group.tr : null
  const tr = applyDocToEditor(s.editor, r.doc, s.link, { merge })
  s.group = opts.group ? { id: opts.group, tr: merge ?? tr } : null
  return r
}

/** How often the focus has moved into or out of a field of a cover: typing joins one undo step only within one visit. */
let coverVisit = 0
export function coverFocusMoved(): void {
  coverVisit++
}
const coverTyping = new Map<string, { group: string; key: string; visit: number; at: number; end: PmNode }>()

/**
 * Sets fields of a document's cover (front-matter values; null takes one out) as an undo step. With `typing`, the key
 * being typed in, the change joins the previous one while it is the same field, in the same visit, within four seconds,
 * and nothing else changed the document since: a word typed undoes as one step.
 */
export function setCoverFields(id: string, fields: Record<string, string | null>, typing?: string): void {
  const s = sessions.get(id)
  if (!s) return
  const now = Date.now()
  const last = typing ? coverTyping.get(id) : undefined
  const join = !!last && last.key === typing && last.visit === coverVisit && now - last.at < 4000 && last.end === s.editor.state.doc
  const group = join ? last!.group : newId('cg_')
  if (!apply(id, (d) => setMeta(d, fields), { group })) return
  if (typing) coverTyping.set(id, { group, key: typing, visit: coverVisit, at: now, end: s.editor.state.doc })
  else coverTyping.delete(id)
}

/** Replaces the whole content with `doc` (reload, merge, restore) as one undo step, keeping ids where blocks match. */
export function replaceContent(id: string, doc: PressDoc): void {
  const s = sessions.get(id)
  if (!s) return
  const cur = editorDoc(s.editor.state)
  const next = carryIds(cur, { ...doc, path: cur.path })
  s.group = null
  applyDocToEditor(s.editor, next, s.link)
}

export function undo(): void {
  focusedSession()?.editor.commands.undo()
}

export function redo(): void {
  focusedSession()?.editor.commands.redo()
}

// ---------------------------------------------------------------- changed on disk

/** Reloads from `text`, keeping the scroll position and the selection by block id. Takes a before-reload snapshot. */
export async function reloadDocument(id: string, text: string): Promise<void> {
  const s = sessions.get(id)
  if (!s) return
  const cur = currentText(id)
  if (s.path && cur !== null) await window.press.history.snapshot(s.path, cur, 'before-reload').catch(() => {})
  const scroller = s.host.closest('.pane-body')
  const top = scroller?.scrollTop ?? 0
  replaceContent(id, parseTg(text, s.path))
  s.saved = s.editor.state.doc
  s.baseText = text
  patchInfo(id, { banner: null })
  syncDirty(s)
  if (scroller) scroller.scrollTop = top
  for (const h of hooks) h.reload?.(id)
}

/** A file changed on disk: reload a clean document, or offer Reload / Keep mine / Merge on a dirty one. */
export async function onDiskChange(path: string, text: string | null): Promise<void> {
  const s = [...sessions.values()].find((x) => x.path && x.path.toLowerCase() === path.toLowerCase())
  if (!s) return
  if (text === null) {
    patchInfo(s.id, { banner: { kind: 'deleted' } })
    return
  }
  if (text === s.baseText) return
  if (!info(s.id)?.dirty) {
    await reloadDocument(s.id, text)
    notify('info', `${nameOf(path)} changed on disk and was reloaded.`)
    return
  }
  patchInfo(s.id, { banner: { kind: 'changed', theirs: text } })
}

export function keepMine(id: string): void {
  patchInfo(id, { banner: null })
}

/** Merges the disk's version into the open one: clean merges apply as one undo step; conflicts ask block by block. */
export async function mergeFromDisk(id: string): Promise<void> {
  const s = sessions.get(id)
  const banner = info(id)?.banner
  if (!s || banner?.kind !== 'changed') return
  const ours = currentText(id) ?? ''
  const r: MergeResult = mergeTg(s.baseText, ours, banner.theirs)
  let text = mergedText(r)
  if (text === null) {
    const picks: ('ours' | 'theirs' | 'both')[] = []
    const conflicts = r.parts.filter((p): p is Extract<typeof p, { conflict: unknown }> => 'conflict' in p)
    for (let k = 0; k < conflicts.length; k++) {
      const c = conflicts[k].conflict
      const pick = await chooseDialog({
        title: `Merge: conflict ${k + 1} of ${conflicts.length}`,
        message: `Both you and the file on disk changed the same block.\n\nYours:\n${c.ours.trim() || '(deleted)'}\n\nOn disk:\n${c.theirs.trim() || '(deleted)'}`,
        choices: [
          { id: 'ours', label: 'Use mine' },
          { id: 'both', label: 'Use both' },
          { id: 'theirs', label: 'Use theirs', primary: true }
        ]
      })
      if (pick === null) return
      picks.push(pick as 'ours' | 'theirs' | 'both')
    }
    text = resolveMerge(r, picks)
  }
  replaceContent(id, parseTg(text, s.path))
  s.baseText = banner.theirs
  // The disk now holds the base; the document stays dirty when the merge kept edits of ours.
  s.saved = text === banner.theirs ? s.editor.state.doc : s.saved
  patchInfo(id, { banner: null })
  syncDirty(s)
}

// ---------------------------------------------------------------- history

export async function listHistory(id: string): Promise<HistoryEntry[]> {
  const s = sessions.get(id)
  return s?.path ? window.press.history.list(s.path) : []
}

/** Replaces the document's content with a snapshot as one undo step. It doesn't save. */
export async function restoreSnapshot(id: string, file: string): Promise<void> {
  const s = sessions.get(id)
  if (!s?.path) return
  const text = await window.press.history.read(s.path, file)
  replaceContent(id, parseTg(text, s.path))
}

/** Moves the cursor to a block and scrolls it into view. */
export function revealBlock(blockId: string, id: string | null = useDocs.getState().focused): void {
  const s = session(id)
  if (!s) return
  let target = -1
  s.editor.state.doc.forEach((node, pos) => {
    if (target < 0 && node.attrs.id === blockId) target = pos
  })
  if (target < 0) return
  const node = s.editor.state.doc.nodeAt(target)!
  const inner = node.isAtom ? target : target + 1
  s.editor.commands.setTextSelection(inner)
  const el = s.editor.view.nodeDOM(target) as HTMLElement | null
  el?.scrollIntoView({ block: 'center' })
  s.editor.view.focus()
}

/** What end-to-end tests read and drive through window.__press.store (PRESS_TEST=1 only). */
export const documentsForTests = {
  docs: useDocs,
  focusedId: (): string | null => useDocs.getState().focused,
  /** Focuses an open document, as a click on its tab does. */
  focus: focusDocument,
  text: (id: string | null = useDocs.getState().focused): string | null => (id ? currentText(id) : null),
  savedText: (id: string | null = useDocs.getState().focused): string | null => session(id)?.baseText ?? null,
  /** Puts the cursor at the end of the block with this label (or id) and focuses the editor. */
  cursorAtEnd: (labelOrId: string, id: string | null = useDocs.getState().focused): boolean => {
    const s = session(id)
    if (!s) return false
    let at = -1
    s.editor.state.doc.forEach((node, pos) => {
      if (at < 0 && (node.attrs.id === labelOrId || node.attrs.label === labelOrId)) at = pos + node.nodeSize - 1
    })
    if (at < 0) return false
    s.editor.commands.setTextSelection(at)
    s.editor.view.focus()
    return true
  },
  /** Selects the first `words` in the block with this label (or id), as dragging over them would, and focuses the editor. */
  selectWords: (labelOrId: string, words: string, id: string | null = useDocs.getState().focused): boolean => {
    const s = session(id)
    if (!s) return false
    const found: { from: number; to: number }[] = []
    s.editor.state.doc.forEach((node, pos) => {
      if (found.length || !(node.attrs.id === labelOrId || node.attrs.label === labelOrId)) return
      let text = ''
      const at: number[] = []
      node.descendants((n, p) => {
        if (n.isText && n.text) {
          for (let i = 0; i < n.text.length; i++) at.push(pos + 1 + p + i)
          text += n.text
        }
        return true
      })
      const k = text.indexOf(words)
      if (k >= 0) found.push({ from: at[k], to: at[k + words.length - 1] + 1 })
    })
    if (!found.length) return false
    s.editor.commands.setTextSelection(found[0])
    s.editor.view.focus()
    return true
  },
  /** The start of every text block in the editor, for tests that look for a caret where a command applies. */
  textblockStarts: (id: string | null = useDocs.getState().focused): number[] => {
    const out: number[] = []
    session(id)?.editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock) out.push(pos + 1)
      return true
    })
    return out
  },
  /** Puts the caret at a position in the editor and focuses it. */
  caretTo: (pos: number, id: string | null = useDocs.getState().focused): void => {
    const s = session(id)
    if (!s) return
    s.editor.commands.setTextSelection(pos)
    s.editor.view.focus()
  },
  timings: (): number[] => [...timings],
  clearTimings: (): void => {
    timings.length = 0
  },
  history: (id: string | null = useDocs.getState().focused): Promise<HistoryEntry[]> => (id ? listHistory(id) : Promise.resolve([])),
  save: (): Promise<boolean> => saveDocument(),
  /** Saves the focused document to this path without asking (a test cannot use the save dialog). */
  saveTo: async (path: string): Promise<boolean> => {
    const s = focusedSession()
    return s ? writeTo(s, path) : false
  },
  /** Opens a new, unsaved document with this text, as a template or a transcript would. */
  newFromText: (text: string): string => newDocumentFromText(text)
}

declare global {
  interface Window {
    __pressTest?: boolean
  }
}

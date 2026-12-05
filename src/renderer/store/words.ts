/**
 * Open Word documents (.docx) on the Write page, beside the TG documents (store/documents.ts) as PDFs sit beside them on
 * the PDF page. Each has its own editor (word/schema.ts), its package (word/docx.ts) and its page CSS (word/css.ts).
 *
 * One document is in front at a time across both stores: while a Word document is focused here, the TG store has no
 * focused document, so the TG tools (Outline, Inspector, preflight, agents) see nothing to work on.
 */
import { create } from 'zustand'
import { Editor, generateHTML, type JSONContent } from '@tiptap/core'
import { Fragment, Slice, type Node as PmNode } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import type { HistoryEntry, WordPageStart } from '@shared/api'
import { DocxError, FIELD_MARK, IMAGE_CT, applyCommentOps, applyStyleEdits, ensureList, stylesPartPath, type StyleEdits, type StylePatch, keepXml, keptOwner, pointsIntoPackage, listKind, newParaId, nextCommentId, pageNumberText, readBody, readNumbering, readPackage, readStyles, setTracksRevisions, tracksRevisions, wordDate, writeDocx, writePackage, type PageSetup, type CommentOp, type StoryKind, type WordComment, type WordNotes, type WordNumbering, type WordPackage, type WordStories, type WordStyles } from '../word/docx'
import { documentCss } from '../word/css'
import { WordKeys } from '../word/commands'
import { TgFind } from '../editor/find'
import { WordPageMarks, setPageMarks } from '../word/pageMarks'
import { layoutSheets, layoutSheetsSoon } from '../word/printLayout'
import { WordCommentMarks } from '../word/comments'
import { buildToc, findToc, tocHeadings, tocLevels } from '../word/toc'
import { WordTrack, isTracking, setTracking } from '../word/track'
import { patchProof } from './proof'
import { WordPaste, wordExtensions } from '../word/schema'
import { WORD_TEMPLATES, blankDocx, templateDocx, type WordTemplateId } from '../word/template'
import { chooseDialog } from '../ui/dialogs'
import { focusDocument, useDocs } from './documents'
import { notify } from './notices'
import { useSettings } from './settings'
import { wordLayout } from './view'

export interface WordInfo {
  id: string
  path: string | null
  name: string
  dirty: boolean
  words: number
  /** The file changed on disk while there were unsaved changes, or it was deleted or moved. */
  banner?: 'changed' | 'deleted' | null
}

interface WordsState {
  docs: WordInfo[]
  focused: string | null
}

export const useWords = create<WordsState>(() => ({ docs: [], focused: null }))

export interface WordSession {
  id: string
  path: string | null
  editor: Editor
  /** The scrolling element the Editor pane adopts; the page is the editor inside it. `data-layout`: print or continuous. */
  host: HTMLDivElement
  /** Print Layout's sheets, drawn behind the editor (word/printLayout.ts). */
  sheets: HTMLDivElement
  /** Print Layout's sizes: the page-start spacers and the editor's height over all its sheets. */
  sheetCss: HTMLStyleElement
  pkg: WordPackage
  styles: WordStyles
  numbering: WordNumbering
  page: PageSetup
  sectPr: string | null
  /** The document as last opened or saved: dirty is "not equal to this". */
  saved: PmNode
  css: HTMLStyleElement
  newMedia: Map<string, { bytes: Uint8Array; ext: string }>
  mediaRels: Map<string, string>
  urls: string[]
  /** Each picture's bytes by its object URL, for inlining pictures when the page is printed to PDF. */
  blobs: Map<string, { bytes: Uint8Array; type: string }>
  /** Something besides the text changed since the last save: Page setup, or a copy put back from History. */
  pageChanged: boolean
  /** The headers and footers of the last section, as read (shown on the pages, kept in the file as they are). */
  stories: WordStories
  /** Footnotes and endnotes, as read (printed at the page bottom and after the text, kept in the file as they are). */
  notes: WordNotes
  /** The comments, as read and as changed here (listed beside the page). */
  comments: WordComment[]
  /** Comments added, answered or resolved here: written into the comment parts each time the file is written. */
  commentOps: CommentOp[]
  /** Where each page after the first starts, from the last page layout (store/words.ts page map). */
  pageStarts?: WordPageStart[]
  /** A header or footer as HTML for Print Layout's sheets (word/printLayout.ts). */
  running: (part: 'header' | 'footer', kind: StoryKind) => string | null
  /** The page count from the last page layout. */
  pages?: number
  /** The next w:id for a tracked change, above every id the file has (agent edits in Suggest mode use it too). */
  nextChangeId: () => string
  /** Opened for an AI agent's call without a tab (word/agentTools.ts): nothing is shown, and it is closed after the call. */
  detached?: boolean
}

/** Page setup: the new page size, orientation and margins (twips). Shown at once, written on the next save. */
export function setWordPage(s: WordSession, page: PageSetup): void {
  if (JSON.stringify(page) === JSON.stringify(s.page)) return
  s.page = page
  s.pageChanged = true
  restyleWord(s)
  setInfo(s.id, { dirty: true })
  // Another page size moves where the pages start.
  if (!s.detached) schedulePageMap(s, 0)
}

const sessions = new Map<string, WordSession>()
/** Every open session, a detached one (an agent's) too: where a paste looks for a picture's bytes. */
const everySession = new Set<WordSession>()

/** A picture's file extension from its type. */
const extOf = (type: string): string => Object.entries(IMAGE_CT).find(([, t]) => t === type)?.[0] ?? 'png'

/**
 * What is pasted or dropped into a Word document, made its own (WordPaste, word/schema.ts). Elements kept from another
 * document's file point at that file's parts, notes and comments. So a picture from another document becomes a new
 * picture of this one, with its bytes (from that document's file or from what was inserted there); a note or comment
 * reference or range, or another element that points into that file, is left out, and so is the mark of a comment made
 * here that isn't one of this document's comments.
 */
function adoptPasted(s: WordSession, slice: Slice): Slice {
  const comments = new Set(s.comments.map((c) => c.id))
  const own = (ref: string | null): boolean => {
    const owner = keptOwner(ref)
    return !owner || owner === s.pkg
  }
  const picture = (n: PmNode): PmNode | null => {
    const a = n.attrs
    if (a.media ? s.newMedia.has(String(a.media)) : !a.ref || own(a.ref as string)) return n
    let data: { bytes: Uint8Array; ext: string } | null = null
    for (const x of everySession) {
      const m = a.media ? x.newMedia.get(String(a.media)) : undefined
      const b = x.blobs.get(String(a.src))
      if (m) data = m
      else if (b) data = { bytes: b.bytes, ext: extOf(b.type) }
      if (data) break
    }
    if (!data) return null
    return n.type.create({ ...a, ref: null, media: keepPicture(s, data.bytes, data.ext), src: pictureUrl(s, data.bytes, data.ext) }, null, n.marks)
  }
  const kept = (n: PmNode): boolean => {
    const ref = (n.attrs.ref as string | null) ?? null
    if (keptOwner(ref)) return own(ref) || !pointsIntoPackage(ref)
    // Made here: a comment's mark ("s:3", "e:3" for its range ends) belongs to one of this document's comments.
    const note = String(n.attrs.note ?? '')
    return n.attrs.kind === 'comment' || /^[se]:/.test(note) ? comments.has(note.replace(/^[se]:/, '')) : true
  }
  const walk = (frag: Fragment): Fragment => {
    const out: PmNode[] = []
    frag.forEach((n) => {
      if (n.type.name === 'wImage') {
        const p = picture(n)
        if (p) out.push(p)
      } else if (n.type.name === 'wRawInline' || n.type.name === 'wRawBlock') {
        if (kept(n)) out.push(n)
      } else if (n.isLeaf) out.push(n)
      else {
        const inner = walk(n.content)
        // A block left empty keeps an empty paragraph, as every container needs one.
        out.push(n.copy(inner.size || n.isTextblock ? inner : Fragment.from(s.editor.schema.nodes.wParagraph.create())))
      }
    })
    return Fragment.from(out)
  }
  return new Slice(walk(slice.content), slice.openStart, slice.openEnd)
}
let count = 0

export const wordSession = (id: string | null | undefined): WordSession | undefined => (id ? sessions.get(id) : undefined)
export const focusedWord = (): WordSession | undefined => wordSession(useWords.getState().focused)
export const wordInfo = (id: string | null | undefined): WordInfo | undefined => useWords.getState().docs.find((d) => d.id === id)

const nameOf = (path: string | null, n: number): string => (path ? (path.split(/[\\/]/).pop() ?? path) : `Untitled ${n}.docx`)
const plain = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

function setInfo(id: string, patch: Partial<WordInfo>): void {
  useWords.setState((st) => ({ docs: st.docs.map((d) => (d.id === id ? { ...d, ...patch } : d)) }))
  if (useWords.getState().focused === id) updateTitle()
}

function updateTitle(): void {
  const d = wordInfo(useWords.getState().focused)
  if (d) void window.press.app.setTitle(`${d.name}${d.dirty ? ' ●' : ''} — LeafWorks`).catch(() => {})
}

const countWords = (doc: PmNode): number => doc.textBetween(0, doc.content.size, ' ', ' ').split(/\s+/).filter(Boolean).length

/** Writes the page CSS again (after a list definition was added, for one). */
export function restyleWord(s: WordSession): void {
  s.numbering = readNumbering(s.pkg)
  // The page and Print Layout's headers and footers on the sheets share the document's styles.
  s.css.textContent = documentCss(`:is(.lw-word-page, .lw-wsheet-story)[data-word="${s.id}"]`, s.styles, s.numbering, s.page)
  layoutSheets(s)
}

/** Each document's headers and footers as HTML for Print Layout's sheets, made once per set of stories read. */
const runningCache = new WeakMap<WordStories, Map<string, string | null>>()

/** A header or footer of the document as HTML (page-number fields as empty `[data-wfield]` spans), or null. */
function runningHtml(s: WordSession, part: 'header' | 'footer', kind: StoryKind): string | null {
  const st = s.stories
  let cache = runningCache.get(st)
  if (!cache) runningCache.set(st, (cache = new Map()))
  const key = `${part}:${kind}`
  if (!cache.has(key)) {
    const json = (part === 'header' ? st.headers : st.footers)[kind]
    storyExtensions ??= wordExtensions()
    cache.set(key, json ? generateHTML(json, storyExtensions).replace(FIELD_MARK, '<span data-wfield="$1"></span>') : null)
  }
  return cache.get(key)!
}

/** A .docx read for the editor: its package, styles, lists, body and the object URLs of its pictures. */
function loadPackage(bytes: Uint8Array): { pkg: WordPackage; styles: WordStyles; numbering: WordNumbering; body: ReturnType<typeof readBody>; urls: string[]; blobs: WordSession['blobs'] } {
  const pkg = readPackage(bytes)
  const styles = readStyles(pkg)
  const numbering = readNumbering(pkg)
  const urls: string[] = []
  const blobs = new Map<string, { bytes: Uint8Array; type: string }>()
  const url = (p: string): string => {
    const ext = (p.split('.').pop() ?? '').toLowerCase()
    const type = IMAGE_CT[ext] ?? 'application/octet-stream'
    const u = URL.createObjectURL(new Blob([pkg.files[p] as BlobPart], { type }))
    urls.push(u)
    blobs.set(u, { bytes: pkg.files[p], type })
    return u
  }
  try {
    return { pkg, styles, numbering, body: readBody(pkg, styles, url), urls, blobs }
  } catch (e) {
    for (const u of urls) URL.revokeObjectURL(u)
    throw e
  }
}

function createSession(bytes: Uint8Array, path: string | null, detached = false): WordSession {
  const { pkg, styles, numbering, body, urls, blobs } = loadPackage(bytes)
  const id = `w_${++count}_${Date.now().toString(36)}`
  // Recorded changes get ids above every id the file has (comments added here count up from just above them).
  let changeId = Number(nextCommentId(pkg)) + 5000
  const track = WordTrack.configure({ author: () => commenter().author, nextId: () => String(changeId++), now: () => wordDate(new Date()) })
  const host = document.createElement('div')
  host.className = 'lw-word-scroll'
  host.dataset.layout = wordLayout()
  // The sheets and the editor share a box the page's width, so the sheets sit behind the page wherever it scrolls.
  const box = document.createElement('div')
  box.className = 'lw-word-sheetbox'
  const sheets = document.createElement('div')
  sheets.className = 'lw-wsheets'
  sheets.setAttribute('aria-hidden', 'true')
  box.appendChild(sheets)
  host.appendChild(box)
  const nextStyle = (style: string | null): string | null | undefined => {
    const s = styles.byId.get(style ?? styles.defaultPara ?? '')
    if (!s?.next || s.next === s.id) return undefined
    return s.next === styles.defaultPara ? null : s.next
  }
  const editor = new Editor({
    element: box,
    extensions: wordExtensions([track, WordKeys.configure({ nextStyle }), TgFind, WordPageMarks, WordCommentMarks, WordPaste.configure({ adopt: (slice) => adoptPasted(s, slice) })]),
    content: body.json,
    injectCSS: false,
    editorProps: { attributes: { class: 'lw-word-page', 'data-word': id, spellcheck: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Word document' } }
  })
  const css = document.createElement('style')
  css.dataset.wordCss = id
  const sheetCss = document.createElement('style')
  sheetCss.dataset.wordSheets = id
  if (!detached) document.head.append(css, sheetCss)
  const s: WordSession = { id, path, editor, host, sheets, sheetCss, pkg, styles, numbering, page: body.page, sectPr: body.sectPr, saved: editor.state.doc, css, newMedia: new Map(), mediaRels: new Map(), urls, blobs, pageChanged: false, stories: body.stories, notes: body.notes, comments: body.comments, commentOps: [], nextChangeId: () => String(changeId++), running: (part, kind) => runningHtml(s, part, kind), ...(detached ? { detached: true } : {}) }
  everySession.add(s)
  restyleWord(s)
  if (detached) {
    if (tracksRevisions(pkg)) setTracking(editor.view, true)
    return s
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  editor.on('transaction', ({ transaction }) => {
    if (!transaction.docChanged) return
    // Modify style, or its Undo or Redo: the page, the sheets and the PDF take the styles as they are now.
    if (transaction.before.attrs.styleEdits !== editor.state.doc.attrs.styleEdits) {
      s.styles = editedStyles(s)
      restyleWord(s)
    }
    const dirty = s.pageChanged || !editor.state.doc.eq(s.saved)
    if (wordInfo(id)?.dirty !== dirty) setInfo(id, { dirty })
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => setInfo(id, { words: countWords(editor.state.doc) }), 300)
    layoutSheetsSoon(s)
    schedulePageMap(s)
  })
  sessions.set(id, s)
  // A file saved with Track changes on opens with it on, as in Word.
  if (tracksRevisions(pkg)) setTracking(editor.view, true)
  schedulePageMap(s, 200)
  return s
}

/** A .docx read for an AI agent's call without opening a tab (word/agentTools.ts). Close it with disposeWordSession. */
export function openDetachedWord(bytes: Uint8Array, path: string | null): WordSession {
  return createSession(bytes, path, true)
}

/** Lets go of a detached session: its editor, its page CSS and its pictures' object URLs. */
export function disposeWordSession(s: WordSession): void {
  if (!s.detached) return
  everySession.delete(s)
  s.editor.destroy()
  s.css.remove()
  for (const u of s.urls) URL.revokeObjectURL(u)
}

/** Track changes on or off for a Word document; saved in the file so Word keeps tracking too. */
export function toggleTracking(id: string | null = useWords.getState().focused): void {
  const s = wordSession(id)
  if (!s) return
  const on = !isTracking(s.editor.state)
  setTracking(s.editor.view, on)
  if (setTracksRevisions(s.pkg, on)) touched(s)
  notify('info', on ? 'Track changes is on: what you type and delete is marked for Accept or Reject.' : 'Track changes is off.')
}

function addDoc(s: WordSession, name?: string): void {
  const d: WordInfo = { id: s.id, path: s.path, name: name ?? nameOf(s.path, count), dirty: false, words: countWords(s.editor.state.doc) }
  useWords.setState((st) => ({ docs: [...st.docs, d] }))
  focusWord(s.id)
}

/** Puts a Word document in front (and takes the TG document out of focus). */
export function focusWord(id: string): void {
  if (!sessions.has(id)) return
  useWords.setState({ focused: id })
  if (useDocs.getState().focused) useDocs.setState({ focused: null, selected: null })
  updateTitle()
}

/** Opens a .docx (or focuses it when it is open already). Returns its id, or null with a notice saying why. */
export async function openWordDocument(path: string): Promise<string | null> {
  const open = [...sessions.values()].find((s) => s.path && s.path.toLowerCase() === path.toLowerCase())
  if (open) {
    focusWord(open.id)
    return open.id
  }
  let s: WordSession
  try {
    s = createSession(await window.press.files.readBytes(path), path)
  } catch (e) {
    const name = path.split(/[\\/]/).pop()
    notify('error', e instanceof DocxError ? `Couldn't open ${name}: ${e.message}` : plain(e))
    return null
  }
  addDoc(s)
  await window.press.files.watch(path).catch(() => {})
  await window.press.files.addRecent(path, 'doc').then((recent) => useSettings.setState((st) => ({ settings: { ...st.settings, recent } }))).catch(() => {})
  return s.id
}

/** A new, unsaved Word document (named `name` until it is saved, else "Untitled N.docx"). */
export function newWordDocument(name?: string): string {
  const s = createSession(blankDocx(), null)
  addDoc(s, name)
  return s.id
}

/**
 * A new, unsaved Word document from a Word template ("Untitled Letter.docx" until it is saved), with the member's name
 * (or the profile's) and today's date filled in.
 */
export async function newWordFromTemplate(id: WordTemplateId): Promise<string> {
  const t = WORD_TEMPLATES.find((w) => w.id === id)!
  const member = await window.press.suite.member().catch(() => null)
  const author = member?.name ?? useSettings.getState().settings.profile.name
  const s = createSession(templateDocx(id, { author, date: new Date() }), null)
  addDoc(s, `Untitled ${t.name}.docx`)
  return s.id
}

const styleEditsOf = (s: WordSession): StyleEdits | null => (s.editor.state.doc.attrs.styleEdits as StyleEdits | null) ?? null

/** The document's styles with the Modify style changes in the editor written in. */
function editedStyles(s: WordSession): WordStyles {
  const edits = styleEditsOf(s)
  if (!edits) return readStyles(s.pkg)
  const pkg = { ...s.pkg, files: { ...s.pkg.files } }
  applyStyleEdits(pkg, edits)
  return readStyles(pkg)
}

/**
 * Modify style: the change goes into the document as one step that Undo takes back, and the document counts as
 * changed. Every paragraph in the style follows on the page, the sheets and in the PDF; the next save writes it.
 */
export function modifyWordStyle(s: WordSession, id: string, patch: StylePatch): void {
  if (!Object.keys(patch).length) return
  const edits = styleEditsOf(s) ?? {}
  s.editor.view.dispatch(s.editor.state.tr.setDocAttribute('styleEdits', { ...edits, [id]: { ...edits[id], ...patch } }))
}

/** The document as a .docx's bytes, with the comments added, answered or resolved here written into its parts. */
export function wordBytes(s: WordSession): Uint8Array {
  // Changed styles go into the bytes written, never into the package: it keeps the styles as read, so an Undo after a
  // save still takes the change back in the next one.
  const edits = styleEditsOf(s)
  const path = edits ? stylesPartPath(s.pkg) : null
  const kept = path ? s.pkg.files[path] : undefined
  let bytes: Uint8Array
  try {
    applyStyleEdits(s.pkg, edits)
    bytes = writeDocx(s.pkg, { json: s.editor.getJSON(), sectPr: s.sectPr, newMedia: s.newMedia, mediaRels: s.mediaRels, page: s.page })
  } finally {
    if (path && kept) s.pkg.files[path] = kept
  }
  if (!s.commentOps.length) return bytes
  // A comment counts while its mark is in the text: one whose mark was deleted or undone is left out of the file.
  const present = new Set<string>()
  s.editor.state.doc.descendants((n) => {
    if (n.type.name === 'wRawInline' && n.attrs.kind === 'comment' && n.attrs.note) present.add(String(n.attrs.note))
    return true
  })
  const out = readPackage(bytes)
  applyCommentOps(out, s.commentOps, present)
  return writePackage(out)
}

// ---------------------------------------------------------------- comments made here

/** The profile's name for a comment's author, and its initials. */
function commenter(): { author: string; initials: string } {
  const author = useSettings.getState().settings.profile.name.trim() || 'LeafWorks user'
  const initials = author.split(/\s+/).map((w) => w[0] ?? '').join('').slice(0, 3).toUpperCase() || 'LU'
  return { author, initials }
}

/** Something besides the text changed (a comment answered or resolved): the document counts as changed. */
function touched(s: WordSession): void {
  s.pageChanged = true
  setInfo(s.id, { dirty: true })
  s.editor.emit('update', { editor: s.editor, transaction: s.editor.state.tr, appendedTransactions: [] })
}

/** A comment's three marks in the text: where its words start and end, and its reference (the author's initials). */
function commentNodes(s: WordSession, c: WordComment): { start: PmNode; end: PmNode; ref: PmNode } {
  const raw = s.editor.schema.nodes.wRawInline
  return {
    start: raw.create({ ref: keepXml(`<w:commentRangeStart w:id="${c.id}"/>`), kind: 'hidden', text: '', note: `s:${c.id}` }),
    end: raw.create({ ref: keepXml(`<w:commentRangeEnd w:id="${c.id}"/>`), kind: 'hidden', text: '', note: `e:${c.id}` }),
    ref: raw.create({ ref: keepXml(`<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${c.id}"/></w:r>`), kind: 'comment', text: c.initials, note: c.id, tip: `${c.author}: ${c.text}` })
  }
}

/** Initials for an author's name, as Word shows on a comment. */
export const initialsOf = (name: string): string =>
  name
    .replace(/\s*\(.*\)\s*$/, '')
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')[0] ?? '')
    .join('')
    .slice(0, 3)
    .toUpperCase() || 'AI'

function newComment(s: WordSession, text: string, parent: WordComment | null, who?: string): { comment: WordComment; op: Extract<CommentOp, { kind: 'add' }> } {
  const now = new Date()
  const { author, initials } = who ? { author: who, initials: initialsOf(who) } : commenter()
  const comment: WordComment = { id: nextCommentId(s.pkg, s.comments.map((c) => c.id)), author, initials, date: wordDate(now), text, parent: parent?.id ?? null, done: false }
  const parentParaId = parent ? (s.commentOps.find((o) => o.kind === 'add' && o.comment.id === parent.id) as Extract<CommentOp, { kind: 'add' }> | undefined)?.paraId ?? parent.paraId ?? null : null
  return { comment, op: { kind: 'add', comment, paraId: newParaId(), parentParaId, durableId: newParaId(), utc: `${now.toISOString().slice(0, 19)}Z` } }
}

/** Adds a comment on the words from `from` to `to`. False (with a notice) when there are no words to comment on. */
export function addWordComment(id: string, text: string, range: { from: number; to: number }): boolean {
  const s = sessions.get(id)
  return s ? !!addCommentTo(s, text, range) : false
}

/** addWordComment on a session, by `who` (an AI agent) or the profile's name. Returns the new comment, or null. */
export function addCommentTo(s: WordSession, text: string, range: { from: number; to: number }, who?: string): WordComment | null {
  const body = text.trim()
  if (!body) return null
  const size = s.editor.state.doc.content.size
  const from = Math.max(1, Math.min(range.from, size))
  const to = Math.max(from, Math.min(range.to, size))
  if (to <= from) {
    if (!who) notify('warn', 'Select the words the comment is about first.')
    return null
  }
  const { comment, op } = newComment(s, body, null, who)
  const n = commentNodes(s, comment)
  // The end first, so the start's position still holds.
  const tr = s.editor.state.tr.insert(to, [n.end, n.ref]).insert(from, n.start)
  s.editor.view.dispatch(tr)
  s.comments = [...s.comments, comment]
  s.commentOps.push(op)
  setInfo(s.id, {})
  return comment
}

/** Answers a thread: the reply gets its own marks beside its thread's, as Word writes them. */
export function replyWordComment(id: string, threadId: string, text: string): boolean {
  const s = sessions.get(id)
  return s ? !!replyTo(s, threadId, text) : false
}

/** replyWordComment on a session, by `who` (an AI agent) or the profile's name. Returns the reply, or null. */
export function replyTo(s: WordSession, threadId: string, text: string, who?: string): WordComment | null {
  const body = text.trim()
  const parent = s.comments.find((c) => c.id === threadId)
  if (!body || !parent) return null
  let startAt = -1
  let refAt = -1
  s.editor.state.doc.descendants((n, pos) => {
    if (n.type.name !== 'wRawInline') return true
    if (n.attrs.note === `s:${threadId}`) startAt = pos + n.nodeSize
    if (n.attrs.kind === 'comment' && n.attrs.note === threadId) refAt = pos + n.nodeSize
    return false
  })
  if (startAt < 0 || refAt < startAt) {
    if (!who) notify('warn', "The words this comment is about are gone, so it can't be answered here.")
    return null
  }
  const { comment, op } = newComment(s, body, parent, who)
  const n = commentNodes(s, comment)
  s.editor.view.dispatch(s.editor.state.tr.insert(refAt, [n.end, n.ref]).insert(startAt, n.start))
  s.comments = [...s.comments, comment]
  s.commentOps.push(op)
  setInfo(s.id, {})
  return comment
}

/** Marks a thread resolved, or open again. */
export function setWordCommentDone(id: string, threadId: string, done: boolean): void {
  const s = sessions.get(id)
  if (s) setDone(s, threadId, done)
}

/** setWordCommentDone on a session. */
export function setDone(s: WordSession, threadId: string, done: boolean): void {
  const c = s.comments.find((x) => x.id === threadId)
  if (!c || c.done === done) return
  s.comments = s.comments.map((x) => (x.id === threadId ? { ...x, done } : x))
  const added = s.commentOps.find((o) => o.kind === 'add' && o.comment.id === threadId) as Extract<CommentOp, { kind: 'add' }> | undefined
  if (added) added.comment = { ...added.comment, done }
  else {
    s.commentOps = s.commentOps.filter((o) => !(o.kind === 'done' && o.id === threadId))
    s.commentOps.push({ kind: 'done', id: threadId, done })
  }
  touched(s)
}

async function writeTo(s: WordSession, path: string): Promise<boolean> {
  try {
    await window.press.files.saveBytes(path, wordBytes(s))
  } catch (e) {
    notify('error', plain(e))
    return false
  }
  const before = s.path
  s.path = path
  s.saved = s.editor.state.doc
  s.pageChanged = false
  setInfo(s.id, { path, name: nameOf(path, 0), dirty: false, banner: null })
  if (before?.toLowerCase() !== path.toLowerCase()) {
    if (before) await window.press.files.unwatch(before).catch(() => {})
    await window.press.files.watch(path).catch(() => {})
  }
  await window.press.files.addRecent(path, 'doc').then((recent) => useSettings.setState((st) => ({ settings: { ...st.settings, recent } }))).catch(() => {})
  return true
}

export async function saveWord(id: string | null = useWords.getState().focused): Promise<boolean> {
  const s = wordSession(id)
  if (!s) return false
  return s.path ? writeTo(s, s.path) : saveWordAs(id)
}

export async function saveWordAs(id: string | null = useWords.getState().focused, to?: string): Promise<boolean> {
  const s = wordSession(id)
  if (!s) return false
  let path = to ?? (await window.press.files.pickSave(s.path ?? wordInfo(id)?.name ?? 'Untitled.docx'))
  if (!path) return false
  if (!/\.docx$/i.test(path)) path += '.docx'
  return writeTo(s, path)
}

/** Closes a Word document, asking first when it has unsaved changes. False when the user cancels. */
export async function closeWord(id: string): Promise<boolean> {
  const s = sessions.get(id)
  if (!s) return true
  const d = wordInfo(id)
  if (d?.dirty) {
    const pick = await chooseDialog({
      title: 'Unsaved changes',
      message: `${d.name} has changes that aren't saved. Save them before closing?`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'discard', label: "Don't save", danger: true },
        { id: 'save', label: 'Save', primary: true }
      ]
    })
    if (pick === null || pick === 'cancel') return false
    if (pick === 'save' && !(await saveWord(id))) return false
  }
  const m = mapping.get(id)
  if (m?.timer) clearTimeout(m.timer)
  mapping.delete(id)
  s.editor.destroy()
  s.css.remove()
  s.sheetCss.remove()
  for (const u of s.urls) URL.revokeObjectURL(u)
  sessions.delete(id)
  everySession.delete(s)
  if (s.path) void window.press.files.unwatch(s.path).catch(() => {})
  const wasFocused = useWords.getState().focused === id
  const docs = useWords.getState().docs.filter((x) => x.id !== id)
  useWords.setState({ docs, focused: wasFocused ? null : useWords.getState().focused })
  if (wasFocused) {
    const tg = useDocs.getState().docs
    if (docs.length) focusWord(docs[docs.length - 1].id)
    else if (tg.length) focusDocument(tg[tg.length - 1].id)
    else void window.press.app.setTitle('LeafWorks').catch(() => {})
  }
  return true
}

/** Before the window closes: every Word document with unsaved changes asks. False keeps the window open. */
export async function closeAllWords(): Promise<boolean> {
  for (const id of [...sessions.keys()]) if (!(await closeWord(id))) return false
  return true
}

/** The list definition (bulleted or numbered) the bar's Bullets and Numbering use, made when the document has none. */
export function listFor(s: WordSession, kind: 'bullet' | 'number'): string {
  const before = s.pkg.files[`${s.pkg.docDir}numbering.xml`]
  const id = ensureList(s.pkg, kind)
  if (s.pkg.files[`${s.pkg.docDir}numbering.xml`] !== before || !s.numbering.nums.has(id)) restyleWord(s)
  return id
}

export const isListKind = (s: WordSession, numId: string | null, kind: 'bullet' | 'number'): boolean => !!numId && listKind(s.numbering.nums.get(numId)) === kind

/** Keeps a picture's bytes until the document is saved; returns the token its node carries. */
export function keepPicture(s: WordSession, bytes: Uint8Array, ext: string): string {
  const token = `m${s.newMedia.size + 1}_${Date.now().toString(36)}`
  s.newMedia.set(token, { bytes, ext })
  return token
}

/** A picture's object URL, revoked when the document closes. */
export function pictureUrl(s: WordSession, bytes: Uint8Array, ext: string): string {
  const type = IMAGE_CT[ext] ?? 'application/octet-stream'
  const u = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  s.urls.push(u)
  s.blobs.set(u, { bytes, type })
  return u
}

// ---------------------------------------------------------------- changed on disk, history, recovery

/**
 * Puts another version of the file in the session: its package, styles, lists, pictures and text. The undo history
 * starts over (an undo can't reach back into the other package). From disk, the session counts as saved; a copy put
 * back from History or Recovery counts as changed until it is saved.
 */
function replaceWord(s: WordSession, bytes: Uint8Array, fromDisk: boolean): void {
  const l = loadPackage(bytes)
  for (const u of s.urls) URL.revokeObjectURL(u)
  Object.assign(s, { pkg: l.pkg, styles: l.styles, numbering: l.numbering, page: l.body.page, sectPr: l.body.sectPr, stories: l.body.stories, notes: l.body.notes, comments: l.body.comments, commentOps: [], urls: l.urls, blobs: l.blobs, newMedia: new Map(), mediaRels: new Map(), pageChanged: !fromDisk })
  const doc = s.editor.schema.nodeFromJSON(l.body.json)
  s.editor.view.updateState(EditorState.create({ schema: s.editor.schema, doc, plugins: s.editor.state.plugins }))
  if (fromDisk) s.saved = s.editor.state.doc
  restyleWord(s)
  setInfo(s.id, { dirty: !fromDisk, words: countWords(doc), banner: null })
  schedulePageMap(s, 200)
  // Recovery follows the editor's updates: a changed version is copied like any edit.
  if (!fromDisk) s.editor.emit('update', { editor: s.editor, transaction: s.editor.state.tr, appendedTransactions: [] })
}

/** Keeps the document as it is now in History (a reload or a restore is about to replace it). */
async function keepCurrent(s: WordSession): Promise<void> {
  if (s.path) await window.press.history.keepBytes(s.path, wordBytes(s), 'before-reload').catch(() => {})
}

/** Reloads a Word document from its file. What was open is kept in History first. */
export async function reloadWordFromDisk(id: string): Promise<void> {
  const s = sessions.get(id)
  if (!s?.path) return
  const name = wordInfo(id)?.name ?? 'The document'
  let bytes: Uint8Array
  try {
    bytes = await window.press.files.readBytes(s.path)
  } catch (e) {
    notify('error', plain(e))
    return
  }
  await keepCurrent(s)
  try {
    replaceWord(s, bytes, true)
  } catch (e) {
    notify('error', `Couldn't reload ${name}: ${e instanceof DocxError ? e.message : plain(e)} What you had open is still here.`)
  }
}

/** The file of an open Word document changed on disk (`print` is its new fingerprint, or null when it is gone). */
export async function onWordDiskChange(path: string, print: string | null): Promise<void> {
  const s = [...sessions.values()].find((x) => x.path && x.path.toLowerCase() === path.toLowerCase())
  if (!s) return
  if (print === null) return setInfo(s.id, { banner: 'deleted' })
  if (wordInfo(s.id)?.dirty) return setInfo(s.id, { banner: 'changed' })
  await reloadWordFromDisk(s.id)
  notify('info', `${wordInfo(s.id)?.name ?? 'A Word document'} changed on disk and was reloaded. The version you had is in History.`)
}

export function dismissWordBanner(id: string): void {
  setInfo(id, { banner: null })
}

/** The copies History keeps of a Word document, newest first. */
export async function listWordHistory(id: string): Promise<HistoryEntry[]> {
  const s = sessions.get(id)
  return s?.path ? (await window.press.history.list(s.path)).filter((e) => e.file.endsWith('.docx')) : []
}

/** A kept copy's text, for the History preview: each paragraph on a line. */
export async function wordCopyText(id: string, file: string): Promise<string> {
  const s = sessions.get(id)
  if (!s?.path) return ''
  const pkg = readPackage(await window.press.history.readBytes(s.path, file))
  const xml = new DOMParser().parseFromString(new TextDecoder().decode(pkg.files[pkg.docPath]), 'application/xml')
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  return Array.from(xml.getElementsByTagNameNS(W, 'p'))
    .map((p) => Array.from(p.getElementsByTagNameNS(W, 't'), (t) => t.textContent ?? '').join(''))
    .join('\n')
}

/** Puts a kept copy back in the tab. It is not saved; the version that was open is kept in History first. */
export async function restoreWordCopy(id: string, file: string): Promise<boolean> {
  const s = sessions.get(id)
  if (!s?.path) return false
  try {
    const bytes = await window.press.history.readBytes(s.path, file)
    if (wordInfo(id)?.dirty) await keepCurrent(s)
    replaceWord(s, bytes, false)
  } catch (e) {
    notify('error', `Couldn't restore that copy: ${e instanceof DocxError ? e.message : plain(e)}`)
    return false
  }
  return true
}

/**
 * Opens what Recovery kept of a Word document: the file when it is still there (else a new document), then the kept
 * version over it, marked as changed. `take` moves the copy to the open document so it stays protected.
 */
export async function openRecoveredWord(item: { id: string; path: string | null; name: string }): Promise<boolean> {
  let path = item.path
  let id: string | null = null
  if (path && (await window.press.files.exists(path))) id = await openWordDocument(path)
  if (!id) {
    if (path) notify('info', `${item.name} isn't where it was, so its recovered version opens as a new document. Save it to put it somewhere.`)
    path = null
    id = newWordDocument()
  }
  const s = sessions.get(id)!
  let bytes: Uint8Array | undefined
  try {
    bytes = (await window.press.recovery.take(item.id, id)).bytes
    if (!bytes) throw new Error('the copy was empty.')
    replaceWord(s, bytes, false)
  } catch (e) {
    notify('error', `LeafWorks couldn't open the recovered version of ${item.name}: ${e instanceof DocxError ? e.message : plain(e)}`)
    return false
  }
  if (path) void window.press.history.keepBytes(path, bytes, 'recovery').catch(() => {})
  return true
}

// ---------------------------------------------------------------- PDF

const base64 = (bytes: Uint8Array): string => {
  let s = ''
  for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode(...bytes.subarray(k, k + 0x8000))
  return btoa(s)
}

/** How the page prints: the page box comes from @page, the marks LeafWorks draws on screen are left out. */
const PRINT_CSS = `
html, body { margin: 0; background: #fff; }
.lw-word-page { width: auto !important; min-height: 0 !important; padding: 0 !important; margin: 0 !important; box-shadow: none !important; background: #fff; color: #000; white-space: pre-wrap; word-wrap: break-word; tab-size: 0.5in; }
.lw-word-page .lw-wp { margin: 0; min-height: 1em; }
.lw-word-page .lw-wtab { display: inline-block; min-width: 0.5in; white-space: pre; }
.lw-word-page .lw-wbreak-after { break-after: page; }
.lw-word-page .lw-wimg { max-width: 100%; height: auto; vertical-align: bottom; }
.lw-word-page a { color: #0563c1; text-decoration: underline; }
.lw-word-page mark { padding: 0; }
.lw-word-page table.lw-wt { border-collapse: collapse; width: 100%; }
.lw-word-page table.lw-wt td { vertical-align: top; padding: 0 5.4pt; border: 0; }
.lw-word-page table.lw-wt[data-borders] td { border: 0.75pt solid #000; }
.lw-word-page table.lw-wt tr { break-inside: avoid; }
.lw-word-page table.lw-wt td[data-wrows] { border-bottom-style: hidden; }
.lw-word-page table.lw-wt td.lw-wcont { border-top-style: hidden; border-bottom-style: hidden; }
.lw-word-page table.lw-wt td.lw-wcont.lw-wcont-end { border-bottom-style: solid; }
.lw-word-page .lw-wmerge-text { height: 0; overflow: visible; }
.lw-word-page .lw-wraw { margin: 4pt 0; }
.lw-word-page .lw-wrawi[data-wrawi="deleted"] { display: none; }
.lw-word-page .lw-wrawi[data-wrawi="footnote"], .lw-word-page .lw-wrawi[data-wrawi="endnote"], .lw-word-page .lw-wrawi[data-wrawi="comment"] { display: none; }
.lw-word-page .lw-wp[data-style^="TOC"]:not([data-style="TOCHeading"]) { display: flex; align-items: baseline; }
.lw-word-page .lw-wp[data-style^="TOC"]:not([data-style="TOCHeading"]) > .lw-wtab,
.lw-word-page .lw-wp[data-style^="TOC"]:not([data-style="TOCHeading"]) > :has(> .lw-wtab) { flex: 1 1 auto; min-width: 0.25in; height: 0.8em; margin: 0 3pt; border-bottom: 1px dotted #000; }
.lw-word-page .lw-wp[data-style^="TOC"]:not([data-style="TOCHeading"]) > :has(> .lw-wtab) > .lw-wtab { min-width: 0; }
.lw-word-page ins.lw-wins { color: #2b7a0b; text-decoration: underline; }
.lw-word-page del.lw-wdel { color: #b3261e; text-decoration: line-through; }
.lw-word-page .lw-wp[data-mark]::after { content: '\\00b6'; font-family: Arial, sans-serif; }
.lw-word-page .lw-wp[data-mark="ins"]::after { color: #2b7a0b; text-decoration: underline; }
.lw-word-page .lw-wp[data-mark="del"]::after { color: #b3261e; text-decoration: line-through; }
.lw-wfootnote { float: footnote; width: auto !important; }
.lw-wfootnote .lw-wp, .lw-wendnote .lw-wp { display: block; }
a.lw-wfootnote[data-footnote-call]::after { content: attr(data-fn); font-variant-position: normal; vertical-align: super; font-size: 0.7em; line-height: 0; }
.lw-wfootnote[data-footnote-marker] { display: block; list-style: none; }
.lw-wfootnote[data-footnote-marker]::marker { content: none; }
.lw-wfootnote[data-footnote-marker]::before { content: attr(data-fn); float: left; margin-right: 2pt; font-size: 0.7em; vertical-align: super; line-height: 1; }
.pagedjs_footnote_content { padding-top: 6pt; }
.pagedjs_footnote_inner_content::before { content: ''; display: block; width: 2in; border-top: 0.75pt solid #000; margin-bottom: 4pt; }
.lw-wenref { font-size: 0.7em; line-height: 0; }
.lw-wendnotes { margin-top: 12pt; padding-top: 6pt; }
.lw-wendnotes::before { content: ''; display: block; width: 2in; border-top: 0.75pt solid #000; margin-bottom: 6pt; }
.lw-wendnote { display: flex; gap: 2pt; align-items: baseline; }
`

/** Headers and footers as Paged.js running elements: their CSS names, by story and kind. */
const RUNNING = { header: { default: 'wHdrDefault', first: 'wHdrFirst', even: 'wHdrEven' }, footer: { default: 'wFtrDefault', first: 'wFtrFirst', even: 'wFtrEven' } } as const

let storyExtensions: ReturnType<typeof wordExtensions> | null = null

/**
 * The document laid out for pages (the Pages pane, Export PDF, Print), as Paged.js takes it: the page's HTML with
 * pictures inlined, the headers and footers as running elements ahead of it, and the CSS: the document's own, the
 * print rules, and @page with the page size, margins and margin boxes. Page-number fields are left as
 * `[data-wfield]` spans that the layout fills page by page (paginate.ts).
 */
export function pagedWord(s: WordSession, opts: { map?: boolean } = {}): { html: string; css: string } {
  // For the page map, a picture only needs its size: a blank one stands in (no copying of the picture's bytes).
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=='
  const inline = (root: ParentNode): void => {
    for (const img of Array.from(root.querySelectorAll('img'))) {
      const data = s.blobs.get(img.getAttribute('src') ?? '')
      if (data) img.setAttribute('src', opts.map ? BLANK : `data:${data.type};base64,${base64(data.bytes)}`)
    }
  }
  const page = s.editor.view.dom.cloneNode(true) as HTMLElement
  page.removeAttribute('contenteditable')
  // What the editor draws for the page starts is not part of the document: the page lines and Print Layout's empty
  // blocks go, and the paragraphs and rows that start a sheet stay, without their sheet marks.
  page.querySelectorAll('.lw-wpage-mark, .lw-wsheet-gap').forEach((m) => m.remove())
  // A picture is drawn in a box with its handles (word/pictureSize.ts): the page gets the picture alone.
  page.querySelectorAll('.lw-wimg-box').forEach((b) => {
    const img = b.querySelector('img')
    if (img) b.replaceWith(img)
    else b.remove()
  })
  page.querySelectorAll<HTMLElement>('[data-sheet]').forEach((el) => {
    el.removeAttribute('data-sheet')
    el.classList.remove('lw-wsheet-start')
    if (!el.classList.length) el.removeAttribute('class')
  })
  // A merge down as plain rows (word/tableGrid.ts draws it with a rowspan): Paged.js won't break a page inside a
  // rowspan (it moves the merge's first row to the next page) and copies its text onto the next page. So each row of
  // the merge keeps the height it has in the editor, less a sheet's spacer; the first cell's text runs down over the
  // rows below it, and print hides the lines between them (PRINT_CSS). A page break then falls between its rows.
  const liveRows = Array.from(s.editor.view.dom.querySelectorAll('tr'))
  const rowsOut = Array.from(page.querySelectorAll('tr'))
  for (const td of Array.from(s.editor.view.dom.querySelectorAll<HTMLTableCellElement>('td[data-wrows]'))) {
    const at = liveRows.indexOf(td.parentElement as HTMLTableRowElement)
    for (let r = at; r >= 0 && r < at + Number(td.dataset.wrows) && r < liveRows.length; r++) {
      const live = liveRows[r]
      const spacer = live.hasAttribute('data-sheet') && live.firstElementChild ? parseFloat(getComputedStyle(live.firstElementChild).paddingTop) || 0 : 0
      rowsOut[r].style.height = `${live.offsetHeight - spacer}px`
    }
  }
  page.querySelectorAll<HTMLTableCellElement>('td[data-wrows]').forEach((td) => {
    td.removeAttribute('rowspan')
    const text = document.createElement('div')
    text.className = 'lw-wmerge-text'
    text.append(...Array.from(td.childNodes))
    td.appendChild(text)
  })
  page.querySelectorAll<HTMLTableCellElement>('td.lw-wcont').forEach((td) => {
    td.removeAttribute('rowspan')
    td.removeAttribute('contenteditable')
    td.classList.remove('lw-wcont-sheet')
  })
  page.querySelectorAll('td.lw-wcell-sel').forEach((td) => td.classList.remove('lw-wcell-sel'))
  inline(page)
  // The page map names paragraphs by their index and counts characters in them (render.ts wordMap).
  if (opts.map) {
    page.querySelectorAll<HTMLElement>('.lw-wp').forEach((p, i) => {
      p.dataset.wpi = String(i)
      p.dataset.wlen = String(p.textContent?.length ?? 0)
    })
    // Table rows by their index, for a page that starts with a whole row (render.ts wordMap).
    page.querySelectorAll<HTMLElement>('tr').forEach((r, i) => (r.dataset.wri = String(i)))
  }
  // A page break is a run inside a paragraph; Paged.js breaks only between blocks. As in Word, what follows the break
  // (the paragraph mark included) starts the next page: the paragraph is split there and its first half breaks after.
  for (const br of Array.from(page.querySelectorAll('.lw-wbreak'))) {
    const p = br.closest<HTMLElement>('.lw-wp')
    if (!p) continue
    const range = document.createRange()
    range.setStartAfter(br)
    range.setEndAfter(p.lastChild!)
    const rest = range.extractContents()
    br.remove()
    const next = p.cloneNode(false) as HTMLElement
    next.appendChild(rest)
    p.after(next)
    p.classList.add('lw-wbreak-after')
    if (opts.map) {
      const before = p.textContent?.length ?? 0
      next.dataset.wpo = String((Number(p.dataset.wpo) || 0) + before)
      p.dataset.wlen = String(before)
      next.dataset.wlen = String(next.textContent?.length ?? 0)
    }
  }
  storyExtensions ??= wordExtensions()
  // A note's blocks as HTML that may sit inside a paragraph: its paragraphs become block spans (a <p> can't hold a <p>).
  const noteHtml = (json: JSONContent): string => {
    const box = document.createElement('div')
    box.innerHTML = generateHTML(json, storyExtensions!)
    for (const p of Array.from(box.querySelectorAll('p'))) {
      const span = document.createElement('span')
      for (const a of Array.from(p.attributes)) span.setAttribute(a.name, a.value)
      span.append(...Array.from(p.childNodes))
      p.replaceWith(span)
    }
    inline(box)
    return box.innerHTML
  }
  // Footnotes go to the foot of the page their reference lands on (Paged.js float: footnote, which numbers them).
  for (const ref of Array.from(page.querySelectorAll<HTMLElement>('.lw-wrawi[data-wrawi="footnote"][data-note]'))) {
    const note = s.notes.footnote.get(ref.dataset.note!)
    if (!note) continue
    const fn = document.createElement('span')
    fn.className = 'lw-wfootnote lw-word-page'
    fn.dataset.word = s.id
    fn.innerHTML = noteHtml(note.json)
    ref.replaceWith(fn)
  }
  // Endnotes are numbered i, ii, iii where they are referred to and printed in that order after the text.
  const endnotes: string[] = []
  for (const ref of Array.from(page.querySelectorAll<HTMLElement>('.lw-wrawi[data-wrawi="endnote"][data-note]'))) {
    const note = s.notes.endnote.get(ref.dataset.note!)
    if (!note) continue
    const n = pageNumberText(endnotes.length + 1, 'lowerRoman')
    const sup = document.createElement('sup')
    sup.className = 'lw-wenref'
    sup.textContent = n
    ref.replaceWith(sup)
    endnotes.push(`<div class="lw-wendnote"><sup class="lw-wenref">${n}</sup> ${noteHtml(note.json)}</div>`)
  }
  if (endnotes.length) page.insertAdjacentHTML('beforeend', `<div class="lw-wendnotes">${endnotes.join('')}</div>`)
  const st = s.stories
  const fmt = st.pageFmt.replace(/"/g, '')
  const start = st.pageStart ?? 1
  const running: string[] = []
  const rules: string[] = []
  const inch = (twips: number): string => `${(twips / 1440).toFixed(3)}in`
  for (const part of ['header', 'footer'] as const) {
    const stories = part === 'header' ? st.headers : st.footers
    for (const kind of ['default', 'first', 'even'] as const) {
      const json = stories[kind]
      if (!json) continue
      const name = RUNNING[part][kind]
      const box = document.createElement('div')
      box.innerHTML = generateHTML(json, storyExtensions).replace(FIELD_MARK, `<span data-wfield="$1" data-start="${start}" data-fmt="${fmt}"></span>`)
      inline(box)
      running.push(`<div class="lw-word-page lw-wstory lw-w${part}" data-word="${s.id}" data-running="${name}">${box.innerHTML}</div>`)
      rules.push(`[data-running="${name}"] { position: running(${name}); }`)
    }
  }
  const p = s.page
  const has = (part: 'header' | 'footer', kind: StoryKind): boolean => !!(part === 'header' ? st.headers : st.footers)[kind]
  const box = (part: 'header' | 'footer', kind: StoryKind): string => {
    const at = part === 'header' ? '@top-center' : '@bottom-center'
    // Word's header sits `header` twips below the top edge; its footer ends `footer` twips above the bottom edge.
    const place = part === 'header' ? `vertical-align: top; padding-top: ${inch(st.headerDist)};` : `vertical-align: bottom; padding-bottom: ${inch(st.footerDist)};`
    return has(part, kind) ? `${at} { content: element(${RUNNING[part][kind]}); ${place} }` : `${at} { content: none; }`
  }
  const boxes = (kind: StoryKind): string => `${box('header', kind)} ${box('footer', kind)}`
  rules.push(`@page { size: ${inch(p.width)} ${inch(p.height)}; margin: ${inch(p.top)} ${inch(p.right)} ${inch(p.bottom)} ${inch(p.left)}; ${boxes('default')} }`)
  if (st.evenOdd) rules.push(`@page :left { ${boxes('even')} }`)
  // A different first page: its own header and footer, or none (Word leaves them blank when the first page has none).
  if (st.titlePg) rules.push(`@page :first { ${boxes('first')} }`)
  // A margin box centers its content; a header's paragraphs keep their own alignment, across the whole text width.
  const css = `${s.css.textContent ?? ''}\n${PRINT_CSS}\n.lw-wstory { white-space: pre-wrap; text-align: start; width: 100%; }\n${rules.join('\n')}`
  return { html: `${running.join('')}${page.outerHTML}`, css }
}

// ---------------------------------------------------------------- the page map

/** How long after the last edit the pages are laid out again for the page lines. */
export const PAGE_MAP_MS = 1200
const mapping = new Map<string, { timer: ReturnType<typeof setTimeout> | null; running: boolean; again: boolean }>()

/** Lays the document out again a moment after the last edit (one layout at a time per document). */
function schedulePageMap(s: WordSession, ms = PAGE_MAP_MS): void {
  const m = mapping.get(s.id) ?? { timer: null, running: false, again: false }
  mapping.set(s.id, m)
  if (m.timer) clearTimeout(m.timer)
  m.timer = setTimeout(() => {
    m.timer = null
    if (m.running) m.again = true
    else void runPageMap(s)
  }, ms)
}

/**
 * Lays out the pages in the hidden render window and, from what it found, draws the page starts (page lines, or the
 * sheets of Print Layout) and the page count.
 */
async function runPageMap(s: WordSession): Promise<void> {
  const m = mapping.get(s.id)
  if (!m || !sessions.has(s.id)) return
  m.running = true
  const doc = s.editor.state.doc
  try {
    const { html, css } = pagedWord(s, { map: true })
    const r = await window.press.files.wordPageMap(html, css)
    // Typed meanwhile: these places are out of date, and the next layout is on its way.
    if (sessions.has(s.id) && s.editor.state.doc === doc) {
      s.pageStarts = r.starts
      s.pages = r.pages
      setPageMarks(s.editor.view, r.starts, wordLayout())
      layoutSheets(s)
      patchProof(s.id, { pages: r.pages })
    }
  } catch {
    // No page lines this time; the document is untouched and the next edit tries again.
  } finally {
    m.running = false
    if (m.again && sessions.has(s.id)) {
      m.again = false
      schedulePageMap(s, 0)
    }
  }
}

/** Lays the pages out now (after any layout already running) and waits for it: the page lines and page starts are fresh. */
async function mapNow(s: WordSession): Promise<void> {
  const m = mapping.get(s.id)
  if (m?.timer) {
    clearTimeout(m.timer)
    m.timer = null
  }
  for (let n = 0; mapping.get(s.id)?.running && n < 600; n++) await new Promise((r) => setTimeout(r, 50))
  if (!mapping.has(s.id)) mapping.set(s.id, { timer: null, running: false, again: false })
  await runPageMap(s)
}

/** The page a paragraph (by its position) starts on, from the last page layout. */
function pageOfPos(s: WordSession): (pos: number) => number {
  const paras = Array.from(s.editor.view.dom.querySelectorAll<HTMLElement>('.lw-wp'))
  const starts = s.pageStarts ?? []
  return (pos) => {
    const wpi = paras.indexOf(s.editor.view.nodeDOM(pos) as HTMLElement)
    return wpi < 0 ? 1 : 1 + starts.filter((st) => st.wpi < wpi || (st.wpi === wpi && st.offset === 0)).length
  }
}

/**
 * Table of contents: inserts one at the cursor, or updates the document's, from its headings with their page numbers.
 * The entries can move the headings to other pages, so the pages are laid out again once and the numbers corrected.
 */
export async function tableOfContents(id: string | null = useWords.getState().focused): Promise<void> {
  const s = wordSession(id)
  if (!s) return
  const width = s.page.width - s.page.left - s.page.right
  await mapNow(s)
  const first = buildToc(s.editor, s.styles, width, pageOfPos(s))
  await mapNow(s)
  const toc = findToc(s.editor.state.doc)
  if (toc) {
    const $b = s.editor.state.doc.resolve(toc.begin)
    const $e = s.editor.state.doc.resolve(toc.end)
    const heads = tocHeadings(s.editor.state.doc, s.styles, tocLevels(toc.instr), { from: $b.before($b.depth), to: $e.after($e.depth) })
    const now = heads.map((h) => pageOfPos(s)(h.pos))
    const shown: number[] = []
    s.editor.state.doc.nodesBetween($b.before($b.depth), $e.after($e.depth), (n) => {
      if (n.type.name !== 'wParagraph') return true
      const m = /(\d+)$/.exec(n.textContent.trim())
      if (m) shown.push(Number(m[1]))
      return false
    })
    if (JSON.stringify(now) !== JSON.stringify(shown)) buildToc(s.editor, s.styles, width, pageOfPos(s))
  }
  notify('ok', first === 'inserted' ? 'Table of contents inserted from the headings.' : 'Table of contents updated: the headings and their page numbers as they are now.')
}

/** Export PDF (Ctrl+E) for a Word document: asks where (or uses `to`), lays out its pages there. Returns the PDF's path. */
export async function exportWordPdf(id: string | null = useWords.getState().focused, to?: string): Promise<string | null> {
  const s = wordSession(id)
  if (!s) return null
  const name = (wordInfo(id)?.name ?? 'Document.docx').replace(/\.docx$/i, '.pdf')
  let out = to ?? (await window.press.files.pickSave(s.path ? s.path.replace(/\.docx$/i, '.pdf') : name))
  if (!out) return null
  if (!/\.pdf$/i.test(out)) out += '.pdf'
  try {
    const { html, css } = pagedWord(s)
    await window.press.files.exportWordPdf(html, css, out, useSettings.getState().settings.pdf.archive === true)
  } catch (e) {
    notify('error', plain(e))
    return null
  }
  notify('ok', `Exported ${out.split(/[\\/]/).pop()}.`)
  return out
}

/** Print (Ctrl+P) for a Word document: its pages laid out as Export PDF does, sent to the system's print dialog. */
export async function printWord(id: string | null = useWords.getState().focused): Promise<void> {
  const s = wordSession(id)
  if (!s) return
  try {
    const { html, css } = pagedWord(s)
    const r = await window.press.files.printWord(html, css, (wordInfo(id)?.name ?? 'Document').replace(/\.docx$/i, ''))
    if (!r.dryRun && !r.printed && r.reason && r.reason !== 'cancelled') notify('error', `Couldn't print: ${r.reason}.`)
  } catch (e) {
    notify('error', plain(e))
  }
}

// A TG document coming to the front takes the Word document out of focus; a TG store left with nothing in front
// while Word documents are open shows the last of them.
useDocs.subscribe((st, prev) => {
  if (st.focused && st.focused !== prev.focused && useWords.getState().focused) useWords.setState({ focused: null })
  if (!st.focused && prev.focused && !useWords.getState().focused) {
    const docs = useWords.getState().docs
    if (docs.length) focusWord(docs[docs.length - 1].id)
  }
})

// Print Layout or the continuous view (settings view.wordLayout): every open Word document follows the choice at once.
useSettings.subscribe((st, prev) => {
  if (st.settings.view.wordLayout === prev.settings.view.wordLayout) return
  const layout = wordLayout()
  for (const s of sessions.values()) {
    s.host.dataset.layout = layout
    setPageMarks(s.editor.view, s.pageStarts ?? [], layout)
    layoutSheets(s)
  }
})

/** For end-to-end tests (window.__press.word, main.tsx). */
export const wordForTests = {
    store: useWords,
    newDoc: () => newWordDocument(),
    json: () => focusedWord()?.editor.getJSON() ?? null,
    text: () => {
      const doc = focusedWord()?.editor.state.doc
      return doc ? doc.textBetween(0, doc.content.size, '\n', ' ') : null
    },
    /** Selects the first occurrence of these words in the document in front. */
    select: (words: string): boolean => {
      const s = focusedWord()
      if (!s) return false
      let at = -1
      s.editor.state.doc.descendants((n, pos) => {
        if (at >= 0 || !n.isText) return at < 0
        const k = n.text!.indexOf(words)
        if (k >= 0) at = pos + k
        return true
      })
      if (at < 0) return false
      s.editor.chain().focus().setTextSelection({ from: at, to: at + words.length }).run()
      return true
    },
    /** Puts the caret at the end of the paragraph holding these words. */
    caretAfter: (words: string): boolean => {
      const s = focusedWord()
      if (!s) return false
      let at = -1
      s.editor.state.doc.descendants((n, pos) => {
        if (at >= 0) return false
        if (n.type.name === 'wParagraph' && n.textContent.includes(words)) {
          at = pos + n.nodeSize - 1
          return false
        }
        return true
      })
      if (at < 0) return false
      s.editor.chain().focus().setTextSelection(at).run()
      return true
    },
    /** Selects from the end of the paragraph holding `from` to the end of the one holding `to`, as a drag across table cells does. */
    selectBetween: ([from, to]: [string, string]): boolean => {
      const s = focusedWord()
      if (!s) return false
      const endOf = (words: string): number => {
        let at = -1
        s.editor.state.doc.descendants((n, pos) => {
          if (at >= 0) return false
          if (n.type.name === 'wParagraph' && n.textContent.includes(words)) at = pos + n.nodeSize - 1
          return at < 0
        })
        return at
      }
      const a = endOf(from)
      const b = endOf(to)
      if (a < 0 || b < 0) return false
      s.editor.chain().focus().setTextSelection({ from: a, to: b }).run()
      return true
    },
    /**
     * The document in front as it is drawn: the layout, the page count of the last layout, the page's margins and
     * each sheet's place (pixels from the top of the first sheet). `topOf` is where the line holding these words
     * starts, the same way.
     */
    layout: (topOf?: string) => {
      const s = focusedWord()
      if (!s) return null
      const box = s.sheets.getBoundingClientRect()
      let wordsTop: number | null = null
      if (topOf) {
        const walk = document.createTreeWalker(s.editor.view.dom, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n && wordsTop === null; n = walk.nextNode()) {
          const k = n.textContent?.indexOf(topOf) ?? -1
          if (k < 0) continue
          const range = document.createRange()
          range.setStart(n, k)
          range.setEnd(n, k + 1)
          wordsTop = range.getBoundingClientRect().top - box.top
        }
      }
      const story = (el: Element, part: string): { text: string; opacity: number } | null => {
        const b = el.querySelector(`.lw-wsheet-${part}`)
        return b ? { text: (b.textContent ?? '').replace(/\s+/g, ' ').trim(), opacity: Number(getComputedStyle(b).opacity) } : null
      }
      return {
        layout: s.host.dataset.layout ?? null,
        pages: s.pages ?? null,
        pending: s.sheets.hasAttribute('data-pending'),
        margin: { top: s.page.top / 15, bottom: s.page.bottom / 15 },
        sheets: Array.from(s.sheets.children, (el) => {
          const r = el.getBoundingClientRect()
          return { top: r.top - box.top, height: r.height, width: r.width, header: story(el, 'header'), footer: story(el, 'footer') }
        }),
        wordsTop
      }
    },
    /** Replaces the document in front's content (editor JSON), as typing would: a long document or a table to test with. */
    load: (json: JSONContent): boolean => {
      const s = focusedWord()
      if (!s) return false
      s.editor.commands.setContent(json, { emitUpdate: true })
      return true
    },
    saveTo: (path: string) => saveWordAs(useWords.getState().focused, path),
    exportTo: (path: string) => exportWordPdf(useWords.getState().focused, path)
}

/** Shown when a picture can't be used. */
export function pictureProblem(name: string): void {
  notify('warn', `${name} isn't a picture LeafWorks can put in a Word document. Use a PNG, JPEG or GIF.`)
}

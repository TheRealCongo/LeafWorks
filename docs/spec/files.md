# Files, model and styles

Normative. The TypeScript in this file is the contract: put it in the named files as written. Additions are fine;
changing or removing fields needs this spec changed first.

## PressDoc (`src/shared/tg/model.ts`)

```ts
export type Mark = 'bold' | 'italic'
/** A run of inline text. `href` makes it a link (http/https only). */
export interface Run { text: string; marks?: Mark[]; href?: string }
export type Inline = Run[]

export interface MetaEntry { key: string; value: string }

/** A table or figure caption. `number` is derived ("I-1", "3-2"); null when the caption has no number. */
export interface Caption { number: string | null; text: Inline }

interface Base {
  /** Stable for the life of the open document. Not saved in the .md. `newId()` from src/shared/ids.ts. */
  id: string
  /** Exact source text this block came from, its internal line breaks included. Absent on new blocks. */
  src?: string
  /** contentKey(block) when it was parsed. If it still matches, the serializer writes `src`. */
  srcKey?: string
  /** Blank lines after this block in the source. */
  gapAfter?: number
}

export type Block = Base & (
  | { type: 'front'; which: 'Preface' | 'Introduction' }
  | { type: 'part'; kind: 'chapter' | 'appendix'; num: string; title: string; header: string }   // num derived: "3" | "B"
  | { type: 'band'; section: boolean; numeral: string | null; title: Inline }                    // "Section IV - Title" when section
  | { type: 'subhead'; text: Inline }
  | { type: 'para'; numbered: boolean; label: string | null; text: Inline }                      // label derived: "1-23"; text excludes it
  | { type: 'note'; text: Inline }
  | { type: 'bullet'; level: 1 | 2; text: Inline }
  | { type: 'table'; widths: number[] | null; rows: Inline[][]; caption: Caption | null }         // rows[0] is the header
  | { type: 'figure'; path: string; width: number; caption: Caption }
  | { type: 'pagebreak' }
  | { type: 'comment'; text: string }
  | { type: 'raw'; text: string }
)

export interface PressDoc {
  version: 1
  /** Absolute path, or null for an unsaved document. */
  path: string | null
  eol: '\n' | '\r\n'
  bom: boolean
  finalNewline: boolean
  meta: MetaEntry[]
  /** Exact front-matter text, `---` lines included; null when there is none. */
  metaSrc: string | null
  /** The meta as parsed, to tell whether metaSrc can be written back as-is. */
  metaKey?: string
  blocks: Block[]
}
```

Notes:
- In the model, a table owns its widths and caption. In the file they are three blocks:
  `<!-- widths -->`, the table and `Table:`. The parser joins them and the serializer splits them.
- A caption on its own, not after a table, parses as a paragraph. The `table-caption` preflight rule catches it.
- Derived values (`part.num`, `band.numeral`, `para.label`, `caption.number`) are set by `renumber()`.
  `parseTg` calls `renumber` and records what changed, but **never marks anything changed on load**. A file with
  wrong numbers shows `label-sequence` issues until the user, or an agent, renumbers. The file must not change
  just because it was opened.

The pure functions (in `src/shared/tg/`):

```ts
export function parseTg(src: string, path?: string | null): PressDoc
export function serializeTg(doc: PressDoc): string
export function contentKey(b: Block): string
export function renumber(doc: PressDoc): { doc: PressDoc; map: Map<string, string>; changed: string[] }   // map: "1-23" -> "1-24", "Table 2-1" -> "Table 2-2", ...
export function findRefs(doc: PressDoc): Ref[]           // every reference with block id, span, kind, target
export function rewriteRefs(doc: PressDoc, map: Map<string, string>): { doc: PressDoc; changed: string[] }
export function parseInline(s: string): Inline
export function serializeInline(i: Inline): string
export function plainText(i: Inline): string
```

## Anchors (`src/shared/ops/anchors.ts`)

How agents, the CLI and the UI name a place in a document:

```ts
export type Anchor =
  | { id: string }
  | { label: string }                        // "3-12", "Table 2-1", "Figure 3-2", "Chapter 4", "Appendix B", "Preface", "Section 2-III"
  | { heading: string }                      // exact band, subhead or part title, case-insensitive
  | { quote: string; occurrence?: number }   // exact text; occurrence is 1-based and required if the quote appears more than once
  | 'start' | 'end'

export function resolve(doc: PressDoc, a: Anchor): { index: number; id: string } | { error: string }
```

When an anchor doesn't resolve, the error names the closest matches (up to five), for example:
`No paragraph 3-40. Chapter 3 has 3-1 to 3-37.`

## Ops (`src/shared/ops/docOps.ts`)

Every op is pure: it never mutates its input and returns the new document plus a report.

```ts
export interface OpResult { doc: PressDoc; changed: string[]; added: string[]; removed: string[]; renumbered: Map<string, string> }

insertMarkdown(doc, at: Anchor, where: 'before' | 'after', markdown: string): OpResult
replaceBlocks(doc, from: Anchor, to: Anchor | null, markdown: string): OpResult
replaceText(doc, find: string, replace: string, opts: { within?: Anchor; all?: boolean }): OpResult  // error if 0 matches, or more than 1 without `all`
deleteBlocks(doc, from: Anchor, to: Anchor | null): OpResult
moveBlocks(doc, from: Anchor, to: Anchor | null, target: Anchor, where: 'before' | 'after'): OpResult
setMeta(doc, fields: Record<string, string | null>): OpResult   // null removes the key
insertFigure(doc, at: Anchor, where, fig: { path: string; caption: string; width?: number }): OpResult
insertTable(doc, at: Anchor, where, t: { rows: string[][]; widths?: number[]; caption?: string }): OpResult
setBlockType(doc, at: Anchor, to: 'para' | 'bullet' | 'note' | 'subhead' | 'band'): OpResult   // text and place stay; labels, numerals and references are worked out again
insertTableRow(doc, table: Anchor, before: number): OpResult      // empty row; `before` is 1 to the row count (never above the header)
deleteTableRow(doc, table: Anchor, row: number): OpResult         // the header row (0) stays
insertTableColumn(doc, table: Anchor, before: number): OpResult   // empty column; with widths set the new one gets the average and the others keep theirs
deleteTableColumn(doc, table: Anchor, col: number): OpResult      // a table keeps at least one column
renumberOp(doc): OpResult
```

- `insertFigure` and `insertTable` take an optional last argument `{ emptyCaption?: boolean }`. The editor uses it
  to add a caption with no text yet; without it an empty figure caption is still refused.
- Every structural op (insert, replace, delete, move) renumbers and rewrites references before it returns, so
  the result is always numbered correctly.
- Markdown given to ops is TG Markdown. A paragraph that starts with any label becomes a numbered paragraph, and
  its label is replaced with the right one; `0-0.` is the conventional placeholder (`0-0. **Title.** Text`). A
  paragraph without a label stays unlabeled.
- Ops refuse to break structure. The error says why: a paragraph before the first part in a `parts: required`
  style; deleting a part that still has blocks unless `from`-`to` covers them; a table row whose cell count is
  wrong.

## The sidecar: `<name>.press.json`

Beside `<name>.md`. Written only when there is something to keep; deleted when it would be empty. JSON with
two-space indent and a final newline, keys in the order below, so diffs stay readable.

```ts
export interface Author { id: string; name: string; color: string; kind: 'person' | 'agent' }   // the same shape as RoadWorks'

/** Text-quote anchor: survives edits made by other programs. prefix/suffix are up to 32 characters each. */
export interface QuoteAnchor { quote: string; prefix: string; suffix: string; label?: string }

export interface Comment { id: string; author: Author; text: string; createdAt: string; editedAt?: string; deleted?: boolean; mentions: string[] }
export interface Thread { id: string; anchor: QuoteAnchor | { document: true }; comments: Comment[]; resolved?: { by: Author; at: string } }

export interface Suggestion {
  id: string
  author: Author
  kind: 'text' | 'insert' | 'replace' | 'delete'
  anchor: QuoteAnchor                 // for insert: the block after which the new blocks go
  markdown: string                    // the replacement text (for 'text') or blocks (TG Markdown); '' for delete
  note?: string
  runId?: string                      // the agent run that made it
  createdAt: string
  status: 'open' | 'accepted' | 'rejected' | 'detached'
  decided?: { by: Author; at: string }
  span?: number                       // for 'replace' and 'delete': how many blocks, from the anchored one, it covers (default 1)
}

export type FigureSource =
  | { app: 'planner'; workspace?: string; board: string; frame: string }
  | { app: 'studio'; project: string; timeline?: string; timecode: string }

export interface Sidecar {
  format: 'press-sidecar'
  version: 1
  threads: Thread[]
  suggestions: Suggestion[]
  figures: Record<string, FigureSource>     // key: the figure's path as written in the .md
  alt?: Record<string, string>              // alt text per figure, same key; toHtml writes it as the <img> alt
  export?: { style?: string; page?: 'letter' | 'a4'; out?: string; at?: string; bookmarks?: boolean; tagged?: boolean }   // out is relative to the document; bookmarks and tagged default to true
}
```

An `insert` whose anchor has an empty `quote` goes at the start of the document.

**Finding a quote anchor after edits.** Find every occurrence of `quote`, and score each by how much of
`prefix`/`suffix` matches around it, plus a bonus for being in the block labeled `label`. The best score wins.
With no occurrence at all, the thread or suggestion becomes detached: it is shown in Review with its last quote
and is never silently dropped.

`validateSidecar(raw)` behaves like RoadWorks' `validateTheme`: unknown fields are dropped, bad entries are skipped
and listed in a warning, and it never throws.

## Packages: `.leafworks`

A zip, made with fflate. New packages are `.leafworks` files; `.press` packages made before the rename are the same
zip and open, import and open with a double-click as before. The manifest keeps its `press-package` format id, so
both kinds read the same:

```
press-package.json     {"format":"press-package","version":1,"document":"Guide.md","createdAt":"...","createdBy":"Name","app":"0.3.0"}
Guide.md
Guide.press.json       (if there is one)
figures/page-media.png ...   every file the document references, at the same relative path
assets/<sha256>.<ext>  files referenced from outside the document's folder; the packaged .md points here
```

- **Import** (double-click, or Open): pick a folder (the default is `Documents\LeafWorks\<title>`), unzip, then
  open the document.
- **Refuse** absolute paths, `..`, and entries over 200 MB.
- **An existing folder** is never overwritten; LeafWorks adds ` (2)`, ` (3)` and so on to the name.
- **Export** (Proof › Export › Package, and the `package` command): a figure inside the document's folder keeps its
  path. One from outside is stored as `assets/<sha256>.<ext>`, the packaged `.md` points there, and the keys of the
  sidecar's `figures` and `alt` follow it. A figure that is not on disk is left as written and listed. "Leave out
  review threads" (#47) writes the sidecar with empty `threads` and `suggestions`; with nothing else to keep, the
  package has no sidecar. The document and the sidecar on disk are never changed.
- **Where Import puts it.** Import shows the folder first and unpacks only on Import. The package gets a new folder of
  its own, named for the document's title, inside the folder picked. The default folder is BaseWorks' `DataFolder`
  when BaseWorks installed LeafWorks, otherwise `Documents\LeafWorks`. Files are written
  only into the new folder, and a failure removes it.
- **Refused too:** a backslash, a drive letter, a colon, a Windows device name (CON, NUL...), a trailing dot or space,
  and two names that differ only by letter case.

## Styles: `resources/styles/<id>/`

```
style.json     the manifest below
screen.css     the Draft view (continuous, no pages)
print.css      the Pages view and the PDF (@page, running footer, page breaks, keep rules)
cover.html     optional; a template for the first page
fonts/         optional; fonts only this style uses (otherwise resources/fonts/)
```

```ts
export interface WordRule { pattern: string; caseSensitive?: boolean; why?: string }   // a JavaScript regular expression source

export interface StyleManifest {
  format: 'press-style'
  version: 1
  id: string                         // [a-z0-9-]{2,40}
  name: string
  description: string
  page: { size: 'letter' | 'a4'; margin: { top: number; right: number; bottom: number; left: number } }   // points
  structure: {
    cover: boolean
    parts: 'required' | 'optional' | 'none'
    numbering: 'tg' | 'none'
    requiredMeta: string[]
    breaks: 'first-chapter-and-appendixes' | 'every-part' | 'none'
  }
  fonts: { family: string; file: string; weight?: number; style?: 'normal' | 'italic' }[]
  colors: Record<string, string>     // exposed to CSS as --c-<name>
  footer: { text: string }           // placeholders {{title}}, {{page}}, {{pages}} (the page count, after pagination)
  words: { public: WordRule[]; unit: WordRule[] }
  publication?: 'training-guide' | 'memo'   // only the two publication styles set it; see "Publication furniture" below
}
```

`validateStyle(raw)` fills missing fields from `paper` and never throws. Built-in styles can't be edited;
Duplicate copies one into `%APPDATA%\LeafWorks\styles\<id>\`.

**User styles** (`src/main/userStyles.ts`) are folders in `%APPDATA%\LeafWorks\styles\`, laid out like a built-in style.
LeafWorks reads that folder at start (the window and the command line) and again whenever Library › Styles is shown or
reloaded. A folder is used when its `style.json` has `format: 'press-style'`, `version` 1 (or none) and an `id` that is
the folder's name and no built-in style's, and the folder has a `print.css`. Other fields that are missing or wrong come
from Paper. Library › Styles lists every folder it can't use, and every replaced field, with the reason. A document
names a user style by its id in `style:`; an id nobody has still falls back to Paper, with the Preflight warning
`unknown-style` and, on the Write page, a bar that offers Training Guide or Memorandum (a Bifrost Press file names
`tfh-guide` or `tfh-memo`).

**Picking a style** (New TG document, the Style readout, Library › Styles "Use for this document", that bar;
`src/shared/styles/switch.ts`) writes `style: <id>` and, for each key the style's `requiredMeta` lists that the document
lacks, the key with an empty value, as one undo step. Every other key stays, so a key the new style doesn't use prints
again when the document goes back to a style that does; the Inspector lists the filled ones under "Not used by <style>"
with Remove them. A new document starts with `style` and its required keys, empty, and counts as unchanged.

**The cover on the Write page** (`src/shared/tg/cover.ts`, `src/renderer/pages/write/Cover.tsx`): the front matter is
the editor document's `meta` attribute, so every change to it is an undo step that marks the document unsaved. The
cover is drawn at the top of the Draft per style (Guide, Training Guide, the memorandum's first page; Document details
for a style without a cover) and the keys it prints are typed in place; the Inspector holds the rest. `cover_title`
lines are split on `|`. A value that is only a guided form's question (`[What is ...?]`) shows empty with the question
as its hint; a question inside a value is a blank to type over. Preflight's front-matter messages name the field as
the page shows it, and F8 goes to the field.

- A user style's files are served as `press-res://styles/<id>/<file>`, the same address as a built-in style's, so its
  `url()`s (`fonts/...`, `press-res://fonts/...`) work the same way. Its `screen.css` is added to the window for the
  Draft view; its `print.css` lays out the Pages view, the PDF, `render_page` and template thumbnails.
- Duplicate (Library › Styles) copies a built-in or user style to `<id>-copy` (then `-copy-2`...), named "<name> copy":
  `style.json` is the manifest with the new id and name, the CSS files have their `[data-style='<id>']` selectors moved
  to the new id, and `cover.html` and `fonts/` are copied as they are.
- Not yet: a user style's `cover.html` is copied but not used (no style passes one to `toHtml` yet).

### The HTML a style receives (`toHtml(doc, style)`, in `src/shared/tg/html.ts`)

This is the contract between documents and styles. User styles depend on it, so a change here is a breaking
change:

```html
<article class="doc" data-style="guide" data-release="public">
  <header class="cover">...cover.html filled in...</header>
  <section class="front" id="b_x" data-front="Preface"><h1>Preface</h1> ...blocks... </section>
  <section class="part" id="b_y" data-kind="chapter" data-num="1">
    <div class="part-header">Install and Setup</div>
    <h1 class="band band-part"><span class="part-id">Chapter 1</span> <span class="part-title">Getting Started</span></h1>
    <p class="deck">...</p>
    <h2 class="band" data-numeral="I">Section I - Install ClipWorks</h2>
    <p class="para" id="b_z" data-label="1-1"><span class="label">1-1.</span> <strong>Before you start.</strong> ...</p>
    <p class="para lead-in">...:</p>
    <ul class="bullets"><li class="l1">...</li><li class="l2">...</li></ul>
    <h3 class="subhead">...</h3>
    <aside class="note">...</aside>
    <figure class="table" data-number="1-1"><table>...<thead>...</thead><tbody>...</tbody></table><figcaption>Table 1-1. ...</figcaption></figure>
    <figure class="figure" data-number="2-1" style="--w:100%"><img src="press-doc://..." alt="..."><figcaption>Figure 2-1. ...</figcaption></figure>
    <div class="pagebreak"></div>
  </section>
</article>
```

- References become `<a class="ref" href="#b_z">paragraph 1-1</a>`.
- A label is followed by one plain space, never a non-breaking one (Chromium keeps U+00A0 in the PDF's text and
  the oracle's label pattern needs a space). A wider gap is the style's job: a margin on `.label`.
- A figure's `alt` is its alt text from the sidecar, or empty.
- Paged.js gives a justified element that runs over a page break `text-align-last: justify`, and children inherit
  it. A style justifies the text blocks (`p.para`, `li`), not `.doc` or the sections, or every last line stretches.
- Comments and raw blocks are never output; preflight decides whether a raw block is an error.
- Images are served by a `press-doc://` protocol scoped to the document's folder.
- `contents` in `cover.html` is a list of `<a class="toc" href="#id" data-num="01">Title</a>`. The style shows
  page numbers with `target-counter(attr(href), page)`.
- `cover.html` placeholders, replaced in one pass (a value is never expanded again; a key the document lacks becomes
  nothing):
  - `{{contents}}`: the contents list above, one row per front part and part (`data-num` 01, 02... for chapters,
    A, B... for appendixes, empty for front parts).
  - `{{cover_title}}`: `cover_title` split on `|`, as `<span class="line">...</span>` per line.
  - `{{cover_title_text}}`: `cover_title` with each `|` as two spaces, as the running footer shows it.
  - `{{authority}}`: the authority text with TG inline markup.
  - `{{logo}}`: `<img class="logo" src="..." alt="">` from `cover_logo`, or nothing.
  - `{{<key>}}`: any other front-matter key, escaped.
  - `{{contents_ident}}` and `{{memo_contents}}`: used by the publication styles' built-in covers (see "Publication
    furniture" below): the contents rows named by part, and the memorandum's CONTENTS block. `{{unit}}` and
    `{{office_symbol}}` there are front-matter keys like any other; a document without them prints nothing.
  A style with a cover and no `cover.html` gets a plain built-in cover.

### Publication furniture (`publication`)

The built-in styles `training-guide` (Training Guide) and `memo` (Memorandum) print a unit publication's look. They set the optional manifest field `publication` (`'training-guide'` or `'memo'`); a style
without it is output exactly as before, and `validateStyle` keeps the field only when it holds one of the two values.
With it set:

- `toHtml` writes `<div class="pub-head">` first in the article: `<div class="pub-class">[Unclassified]</div>`, then
  one `<div class="pub-dist">` each for the front-matter keys `distribution_1` and `distribution_2` (when present) and
  the fixed line `This is not an official Department of the Army publication.`. The style's `print.css` makes it a
  Paged.js running element (`position: running(pubHead)`) and prints it in the top margin of every page, the first
  included (`@top-center { content: element(pubHead) }`). A margin box's `content` takes one type style, which is
  why the header is an element and not a string in the generated sheet, as `banner` is.
- The cover is not DEFAULT_COVER. `training-guide` gets the `unit` key, the title lines, the subtitle, `Content`
  (one row per front part and part, named `Preface`, `Chapter 1`, `Appendix A`, with its page), and `Authority and
  status`. `memo` has `structure.cover: false` and gets a first-page block in the same `header.cover` element:
  the office symbol and `date`, `MEMORANDUM FOR RECORD`, `SUBJECT: <subject>` and, unless `contents: no`, `CONTENTS`
  with a row per `## n. Title` heading (as written) and per appendix (`Appendix A - Title`).
- `memo` prints the optional `signature` key (`NAME | RANK, UNIT | Title`) as `<div class="memo-signature">`, one
  `<p>` per line, after the last block before the first appendix (at the end without an appendix).
- `generatedCss` writes no header, no first-page rule and no `banner` for these styles. For `memo` it writes the
  footer text on every page: the `footer` key, or else the `unit` key in capitals followed by `TRAINING USE ONLY`;
  `training-guide` has only the page number.
- LeafWorks' own PDF structure checks (the port of check_guide.py) do not run on these styles. Prohibited-word checks
  still run, with the unit list free of `[Unclassified]`, which the header prints.

Besides `toHtml` and `generatedCss`, only the PDF structure check (`preflightPdf`) reads `publication`.

## History: `%APPDATA%\LeafWorks\history\<key>\`

`<key>` is the first 16 hex characters of the SHA-256 of the lower-cased absolute path.

```
index.json             [{ "file": "2026-10-15T18-02-11Z.md.gz", "at": "...", "reason": "save" | "timer" | "before-reload" | "before-agent" | "before-save" | "recovery", "bytes": 81234 }]
<stamp>.md.gz
<stamp>.press.json.gz  (when there was a sidecar)
<stamp>.pdf            (PDFs only: the original, kept before LeafWorks saves over it; reason "before-save")
```

- A snapshot is taken on every save, every 10 minutes while there are unsaved changes, before reloading from
  disk, and before each agent run in Edit mode.
- Reason `recovery`: when a recovered document is opened from the Library's Recovery pane (see Recovery below), its
  recovered text is snapshotted, so History shows where those words came from ("Recovered after LeafWorks stopped").
- Keep at most 200 snapshots, or 30 days, whichever keeps more.

## Recovery: `%APPDATA%\LeafWorks\recovery\` (`src/main/recovery.ts`)

Copies of the text of documents with unsaved changes, so that a crash or a power cut costs at most the last half
minute. A copy is never the document's own file: LeafWorks does not write to a document except on Save.

```
<id>.md         the text of one open document with unsaved changes (the renderer's document id)
session.json    { "format": "press-recovery", "version": 1, "documents": [{ "id", "path": string | null, "name", "at", "bytes" }] }
```

- The renderer tells the main process the current text of a document that has unsaved changes (after a short pause in
  typing, and at least every 10 seconds of continuous typing), and when it becomes clean (saved, reloaded) or closes.
- Main writes `<id>.md` 30 seconds after the last edit, and at the latest 2 minutes after the first edit that has no
  copy yet. Each copy overwrites the one before. Writes are atomic. `session.json` lists the copies and is rewritten
  with them.
- A clean exit removes every copy and `session.json`. A document that is saved or closed has its copy removed at once.
- After a crash the next start finds `session.json`. The Library page shows a Recovery pane first, one row per
  document with the time of its copy. Open recovered opens a tab marked changed: for a file that still exists the file
  is opened and its content replaced by the recovered text; for a document that was never saved, or whose file is
  gone, the text opens as a new document. Discard removes the copy. Nothing is restored without a click.
- A `session.json` that can't be read is kept as `session.unreadable.json` and the copies stay where they are.
- Tests set `PRESS_RECOVERY_MS` (with `PRESS_TEST=1`) to shorten the 30 seconds. Nothing else reads it.

## Settings: `%APPDATA%\LeafWorks\settings.json`

```ts
export interface Settings {
  profile: { clientId: string; name: string; color: string }
  theme: { id: string; custom: ThemeDef[]; accentHue: number | null }   // null = the theme's own accent
  recent: { path: string; kind: 'doc' | 'pdf'; openedAt: string; pinned?: boolean; page?: number }[]   // at most 30; page: where a PDF was closed
  agents: { mode: 'off' | 'suggest' | 'edit'; runner: RunnerConfig }
  pdf: { openPdfsIn: 'press' | 'ask'; toolKeys?: boolean }              // toolKeys false turns the PDF viewer's letter keys off; absent is on
  welcomeSeen: string                                                   // the last version whose changelog was shown
  view: { zoom: number; wordLayout?: 'continuous' }                     // document zoom in percent, 50 to 200 (default 100); Word view
  reopenLastSession: boolean                                            // off by default
  lastSession: string[]                                                 // absolute paths open at the last close, in tab order
}
```

- `recent[].pinned`: pinned rows stay on top of Library › Recent. Pinning is kept when a file is opened again, and a
  pinned row is the last to be dropped when the list is full (the file just opened is never dropped). Removing a row
  from the list never touches the file.
- `view.zoom`: set with Ctrl+=, Ctrl+-, Ctrl+0, Ctrl+wheel or the zoom control in the bottom bar. It scales the
  document only (the page in the editor), never the app's own text and controls, and is never written to a document.
  Values outside 50 to 200 are clamped when settings are read.
- `view.wordLayout`: how Word documents are shown. Absent (the default) is Print Layout: each page drawn as a sheet
  of its page size and margins, as in Word. `'continuous'` shows one continuous page with dashed lines where the
  pages start. Set with View: Print layout and View: Continuous view (Ctrl K, or the toggle in the bottom bar); one
  app-wide choice, never written into a .docx. Any other value is dropped when settings are read.
- `reopenLastSession`: when on, LeafWorks opens the files in `lastSession` at start (files that are gone are skipped, with
  a notice). Settings › General has the switch.

- Endpoint keys for the Agent panel are encrypted with `safeStorage` in `secrets.json`.
- Saved signatures and initials (brief 07) are kept in `signatures.bin` in the same folder: a list of names, kinds and
  PNG pictures, encrypted as one block with `safeStorage`. Without encryption on the PC, saving one is refused.
- `agent.json` and `agent-tools.json` are in the same folder (see agent-tools.md, The server). `agent.json` holds the token that lets a program on this PC call LeafWorks' tools; it is removed when LeafWorks quits.

## BaseWorks' file: `LeafWorks.settings.json` (beside the exe)

Written by BaseWorks when it installs LeafWorks; LeafWorks reads it and never writes it. `src/main/suite/suiteSettings.ts`
reads it the way `validateSidecar` reads a sidecar: unknown fields are ignored, a missing or broken file means
"not installed by BaseWorks", and it never throws.

```ts
export interface SuiteSettings {
  DataFolder?: string       // LeafWorks' work folder: new documents, the sample guide, imported packages
  ConnectorPath?: string    // WorksConnector.exe, for the status-only Agents tab
  SuitePath?: string        // BaseWorks.exe; the Agents tab opens `--ai-apps` with it
}
```

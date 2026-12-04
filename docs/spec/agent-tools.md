# Agent tools and the command line

Normative. Covers the MCP tools LeafWorks serves, what the Agents switch does to them, and the command line. The tool
definitions live in `src/shared/agent/tools.ts` as `ToolDef[]` with plain JSON Schema, so the MCP
server, the Agent panel's endpoint runners and the command line share one definition.

```ts
export interface ToolDef {
  name: string
  title: string
  description: string            // written for the model: what it does, when to use it, what it returns
  inputSchema: Record<string, unknown>
  group: 'read' | 'write' | 'review' | 'pdf-read' | 'pdf-write'
}
```

## The server

- **Transport.** Streamable HTTP, stateless, JSON responses, on `POST /mcp`.
  `src/shared/agent/mcpProtocol.ts` supports protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`
  and `2024-11-05`.
- **Address.** `127.0.0.1:47841`, or a free port if that one is taken. (ClipWorks uses 47811, RoadWorks 47821 and VoxWorks
  47831.) LeafWorks keeps the port it had last time when it is free.
- **`GET /health`** answers 200 with `{ok, name, version}` once LeafWorks is ready for tool calls. It needs no token.
- **Files in `%APPDATA%\LeafWorks\`:**
  - `agent.json`: `{port, token, pid, version, launch}`, written when the server is listening and removed when LeafWorks
    quits. `launch` is the program and arguments that start LeafWorks hidden (`LeafWorks.exe --background`).
  - `agent-tools.json`: `{name: "leafworks", version, instructions, tools}`, the live tool list, rewritten when it
    changes. BaseWorks' connector answers `initialize` and `tools/list` from it while LeafWorks is closed.
- **Shipped tool list.** `resources/mcp/agent-tools.default.json`, the same shape, generated from
  `src/shared/agent/tools.ts` at build (`npm run tools`). The connector uses it before LeafWorks has ever run.
- **Refused:** requests with an `Origin` header, a host other than `127.0.0.1`/`localhost`, or no valid token.
- **Connecting AI apps.** BaseWorks' AI APPS page registers LeafWorks with AI apps as `leafworks`, running
  `WorksConnector.exe --app leafworks --agent-file <agent.json> --default-tools <agent-tools.default.json> --launch
  LeafWorks.exe --background`. The connector relays stdio to HTTP and starts LeafWorks only for a `tools/call`. LeafWorks
  never writes an AI app's config.
- **The stdio shim.** `LeafWorks.exe mcp` runs as Node (`ELECTRON_RUN_AS_NODE=1`) for AI apps BaseWorks doesn't
  know, or a PC without BaseWorks. It reads `agent.json`, starts LeafWorks if needed (`LeafWorks.exe --background`)
  and relays stdio to HTTP. It is built with esbuild into `resources/mcp/leafworks-mcp.cjs`.
- **Client name.** The `X-Works-Client` header (sent by the connector) names the AI app in Review › Activity.
- **Run ids.** A call belongs to the run named in the `X-Press-Run` header. The shim sends one per shim process and the
  Agent panel one per run. The server is stateless, so there is no MCP session id: calls from one AI app that send no
  `X-Press-Run` are joined into one run while they come less than 90 seconds apart.
- **Window or file.** A document that is open in the window is changed by the window: one undo step per run, and the
  first change of a run takes a `before-agent` snapshot. Reads see unsaved changes. A file that is not open is changed
  by main, and the result says `"opened": "headless"`. Both run the same tool code (`src/shared/agent/docTools.ts`).
- **Port.** LeafWorks asks for the port it had last time (from an `agent.json` a crash left behind), else 47841, else any
  free port. In a test run (`PRESS_TEST=1`), `PRESS_MCP_PORT` sets the port (`0` is any free port) and
  `PRESS_SUITE_SETTINGS` names the `LeafWorks.settings.json` to read.
- **`/health`** answers 503 `{ok: false}` until the window can take tool calls, so a connector that has just started
  LeafWorks waits for it.
- **Background start.** `LeafWorks.exe --background` creates the window hidden. It stays hidden until the user opens
  LeafWorks (a second start, or `open_document`). A background LeafWorks that no tool has called for 10 minutes while its
  window is still hidden quits and removes `agent.json`. `--user-data-dir` is kept in `launch`.
- **Shim settings.** The shim reads `PRESS_AGENT_FILE` (the path of `agent.json`), `PRESS_LAUNCH` (a JSON array: the
  command that starts LeafWorks, when `agent.json` has none), `PRESS_CLIENT` and `PRESS_RUN_ID`. `LeafWorks.exe mcp` sets
  the first two.
- **Instructions.** The `instructions` string returned at `initialize`:

> LeafWorks edits TG Markdown documents (numbered-paragraph publications), Word documents (.docx) and PDFs on this PC.
> Start with get_context. The document tools take a .md or a .docx (doc: a path or an id). A Word document reads and
> writes as Markdown: headings, lists, quotes, tables and bold/italic; in Suggest mode your edits to it become Word
> tracked changes. Name places with anchors: {label:"3-12"}, {heading:"Section II - Setup"}, {quote:"exact text"} or
> {id}. Never type paragraph numbers yourself: start a new numbered paragraph with "0-0." and LeafWorks numbers it and
> fixes every reference. Write tools may come back as suggestions; that is the user's choice (the Agents switch), not
> an error. PDF tools never change the input file: give out_path, or LeafWorks picks one beside the input. Call
> preflight before you say a document is done, and render_page to check how a page looks. Start a unit document with
> create_document and a <kit>/<type> template such as example/tg; fill the [question] placeholders it leaves, then run
> preflight.

## The Agents switch

| Group | Off | Suggest (default) | Edit |
|---|---|---|---|
| `read`, `pdf-read` | runs | runs | runs |
| `review` | refused | runs | runs |
| `write` | refused | becomes a suggestion | runs |
| `pdf-write` | refused | runs (it only creates new files) | runs |

Three write tools don't follow the `write` row:
- `create_document` and `export_pdf` only create new files and never change an existing document, so they follow
  the `pdf-write` row.
- `save` is refused in Suggest mode with the text `In Suggest mode the user decides when to save.`

- **Refused** returns `isError: true` and the text `Agents are off in LeafWorks (bottom bar). Ask the user to
  switch them to Suggest or Edit.`
- **Becomes a suggestion** runs the op on a copy, turns the difference into one or more `Suggestion`s with the
  run's `runId`, and returns
  `{ "suggested": true, "suggestions": ["s_..."], "preview": "<the changed blocks as TG Markdown>" }`.
- **Undo.** A run is every tool call that shares a run id: the `X-Press-Run` header, or one run per MCP session
  when it is absent. In Edit mode, all of a run's writes are one undo step and one `before-agent` history
  snapshot.
- **Activity.** Every call is logged in Review › Activity: tool, arguments, result summary and time.

## Common argument shapes

```jsonc
// doc: a .md or .docx path (absolute, or relative to the focused document's folder) or a document id from
// get_context. Omit doc to use the focused document (a PDF in front is for the pdf_ tools).
"doc": "C:/repos/ClipWorks/docs/user-guide/ClipWorks User Guide.md"

// anchor: one of
{"label": "3-12"} | {"label": "Table 2-1"} | {"label": "Chapter 4"} | {"label": "Section 2-III"}
{"heading": "Section II - First Start and the System Check"}
{"quote": "exact text from the document", "occurrence": 2}
{"id": "b_8f2k1"}      // a Word document's ids are positions: {"id": "w3"} is its third block
"start" | "end"
```

A label anchor names a place in a TG document only.

When the document isn't open in a window, LeafWorks opens it headless: parse, apply, serialize and write
atomically, with a history snapshot first. The tool result says `"opened": "headless"`.

## Read tools

| Tool | Arguments | Returns |
|---|---|---|
| `get_context` | | The open TG documents, Word documents and PDFs (id, `kind`: `tg`, `word` or `pdf`, path, name, style for TG, dirty), the one in front the focused one and its selection (anchor and text), the Agents mode, the styles and templates, the writing-kit types (`kitTemplates`: template id such as `example/tg`, label, group, the parts as `{id, kind, question, optional?}` and the example names; no help text), the command-line path. **Call first.** |
| `list_documents` | `recent?: boolean` | Open documents, plus recent ones when `recent` is true |
| `open_document` | `path` | Opens a `.md`, `.docx` or `.pdf` in LeafWorks. Returns its id. A package (`.leafworks`) is the user's to open: it unpacks into a folder they pick. |
| `get_outline` | `doc?` | A tree: front parts and parts → sections → labeled paragraphs (label, lead-in title, word count), tables and figures (number, caption), and preflight counts per part |
| `read_document` | `doc?`, `from?: anchor`, `to?: anchor`, `with_ids?: boolean` | TG Markdown of the range (the whole document by default). With `with_ids`, each block is preceded by `<!-- id: b_... -->`; these are for reading only and are never written to the file. |
| `find` | `doc?`, `query`, `regex?: boolean`, `limit?: number` | Matches: `{id, label, snippet}` |
| `preflight` | `doc?` | `{errors, warnings, issues: [{code, severity, message, at: {id, label}, fix?}]}`. TG documents only. |
| `render_page` | `doc?`, `page: number`, `scale?: number` | A PNG image of that page of the paged result, plus `{pages: total}` |
| `get_comments` | `doc?`, `open_only?: boolean` | Threads and suggestions, with their anchors resolved to labels |

## Write tools (group `write`)

| Tool | Arguments | Does |
|---|---|---|
| `create_document` | `path`, `template` (`blank`, `guide`, `opord`, `minutes`, `memo`, `sop`, `mod-readme`, or a kit type `<kit>/<type>`), `title`, `meta?`, `answers?`, `example?`, `markdown?` | A new `.md` from a template or a writing-kit type, or a new `.docx` (template `blank`, the title as its Title paragraph, `markdown` the body). Refuses to overwrite. Returns `{ok, path, unanswered}` (`{ok, path, blocks}` for a `.docx`). |
| `insert_markdown` | `doc?`, `at: anchor`, `where: "before"\|"after"`, `markdown` | Inserts TG blocks; renumbers. Returns the new ids and labels, and the label map. |
| `replace_blocks` | `doc?`, `from: anchor`, `to?: anchor`, `markdown` | Replaces a block or range |
| `replace_text` | `doc?`, `find`, `replace`, `within?: anchor`, `all?: boolean` | Exact-text replace. An error if there is no match, or more than one without `all`. |
| `delete_blocks` | `doc?`, `from: anchor`, `to?: anchor` | |
| `move_blocks` | `doc?`, `from: anchor`, `to?: anchor`, `target: anchor`, `where` | |
| `set_meta` | `doc?`, `fields: {key: value \| null}` | |
| `insert_figure` | `doc?`, `at`, `where`, `image_path`, `caption`, `width?` | Copies the image into the document's `figures/` folder if it lives elsewhere |
| `insert_table` | `doc?`, `at`, `where`, `rows: string[][]`, `widths?`, `caption?` | |
| `renumber` | `doc?` | Labels, numerals, captions and references. Returns the map. |
| `save` | `doc?` | |
| `export_pdf` | `doc?`, `out_path?`, `style?`, `page?`, `pdfa?` | Writes the PDF of a TG or Word document (`pdfa`: PDF/A-2u). Returns `{path, pages, preflight}`. Follows the `pdf-write` row, because it doesn't change the document. |
| `decide_changes` | `doc?`, `accept` | Word documents: accepts (`true`) or rejects every tracked change. Edit mode only; in Suggest mode it is refused, since the user decides. |

Every write tool returns `{ ok, changed: [ids], added: [ids], removed: [ids], renumbered: {"1-23": "1-24", ...},
preflight: {errors, warnings} }`, so the agent sees the effect without reading the document again.

- `set_meta` is refused in Suggest mode (front matter has no place in a suggestion): `Front matter can't be suggested.
  Ask the user to switch Agents to Edit, or to change the front matter themselves.` `renumber` in Suggest mode returns
  a note and no suggestion, because numbers follow from the structure.
- `save` on a document that was never saved is an error that says to ask the user to save it. On a document that is
  not open it does nothing and says so, because those changes are written as they are made.
- `open_document` opens `.md` and `.docx` files on the Write page and `.pdf` files on the PDF page. A package is refused
  with a sentence: it unpacks into a folder the user picks.
- `export_pdf` and `render_page` of an open document use what the window shows, so unsaved changes are in the PDF.
  `render_page` and `pdf_render_page` return the PNG as an `image` content item and the page count as a `text` item
  (`{"pages": 46}`); the long side is at most 1600 px.
- `create_document` templates `blank`, `guide`, `opord`, `minutes`, `memo`, `sop` and `mod-readme` are skeletons (a
  front matter and a few headings for the style) until the template library arrives with brief 09, which replaces
  `src/shared/agent/templates.ts`.
- `create_document` also starts documents from the writing kits (docs/spec/kits.md), the way Library > Templates >
  Guided does. `template` is then `<kit id>/<type id>` (`example/tg`, `example/qg`, `example/sop`, `example/drill`, `example/mfr`,
  `example/opord`, `example/warno`, `example/storyboard` for the example kit). The kit types are the ones loaded when the call is made,
  so the accepted `template` values follow the kits; `get_context` lists them in `kitTemplates`.
  - `answers` (kit types only) is the text of the type's parts by part id: a string, or a list of strings for a
    `paragraphs` part (one paragraph each; LeafWorks numbers them, so leave numbers out). A required part with no answer
    stays as `[<question>]` and preflight lists it as an error. A part id the type doesn't have is an error that names
    the type's parts, and so is a list given to a part that isn't `paragraphs`.
  - `title` is the answer to the type's `title` part when `answers` has none, and fills `{{title}}`. `meta` adds or
    replaces front-matter keys after the document is made, and `date` and `author` in it also fill the template's own
    `{{date}}` and `{{author}}`.
  - `example` (kit types only) is the name of one of the type's finished examples, as `get_context` lists it (the file
    name without `.md`, such as `EXCO TG 1 Reporting Contact`). The document is a copy of it (the kit's Start
    from), with its own title unless `meta.title` is given. `example` together with a non-empty `answers` is an error,
    and so is a name the type doesn't list.
  - `answers` and `example` with a built-in template are an error. The result is `{ok, path, unanswered}`, where
    `unanswered` is the number of required parts left as placeholders (0 for a built-in template or an example). The
    call follows the same rules as before: it never overwrites a file and follows the `pdf-write` row.

## Word documents

The document tools take a `.docx` the way they take a `.md`, through `doc` (a path or an id). The Word engine needs the
window, so the window runs them (`src/renderer/word/agentTools.ts`): an open document in its tab, where an edit is
undoable and unsaved like any edit; a file that isn't open without a tab, written back at once (`"opened": "headless"`).
Before an agent's first change in a run, the document's bytes are kept in History as `before-agent`.

- **Markdown.** `read_document` shows the body as Markdown and `insert_markdown` and `replace_blocks` take it:
  `#` to `######` headings (the document's Heading styles, the nearest level it has), `-` and `1.` lists (two spaces a
  level), `>` quotes (its Quote style), pipe tables, `<!-- style: Name -->` on the line before a paragraph in another
  paragraph style, `<!-- page break -->`, `**bold**`, `*italic*`, `~~strike~~`, `<u>`, `<sup>`, `<sub>`,
  `[links](https://...)` and `<br>`. Tracked changes read as `{++inserted++}` and `{--deleted--}`. Pictures, footnotes,
  fields and content kept as read show as HTML comments and can't be written back, so a block with one is refused by
  `replace_blocks`; `replace_text` edits the words in place and keeps everything else.
- **Places.** Block ids are positions (`w1` is the first block) and hold until the document changes; heading and quote
  anchors work as in a TG document; a label anchor is an error.
- **Suggest mode.** Edits become Word tracked changes by the agent (its name as the author), which the user accepts or
  rejects in the Word bar, as in Word. Inserted paragraphs carry a tracked paragraph mark, so Reject removes them with
  their words. Adding a table or a picture can't be tracked and is refused in Suggest mode with a sentence. `suggest_edit`
  is a tracked change in either mode, and its `note` becomes a comment on it.
- **Comments.** `add_comment`, `reply` and `resolve_thread` write Word comments by the agent; `get_comments` lists the
  threads (with the words each is on) and the tracked changes.
- **Not for Word.** `preflight`, `renumber` and `set_meta` are TG tools and say so.
- **Undo.** Each change is one undo step in an open Word document (a run is not merged into one, as it is in a TG
  document); the `before-agent` copy in History covers the run.

## Review tools (group `review`)

| Tool | Arguments | Does |
|---|---|---|
| `add_comment` | `doc?`, `at: anchor` (a quote anchor is best), `text` | A new thread. `@names` notify. |
| `reply` | `doc?`, `thread`, `text` | |
| `resolve_thread` | `doc?`, `thread` | |
| `suggest_edit` | `doc?`, `at: anchor`, `kind: "text"\|"insert"\|"replace"\|"delete"`, `markdown`, `note?` | An explicit suggestion, in any mode except Off |

## PDF tools

All paths are absolute or relative to the focused document's folder.

**`pdf-write` tools never change their input.** Without `out_path`, they write `<name> (edited).pdf` beside the
input, adding a number when that name is taken.

| Tool | Group | Arguments | Returns or does |
|---|---|---|---|
| `pdf_info` | pdf-read | `path` | Pages, page sizes, title and metadata, encrypted, has a text layer (per page), form fields (name, type, value, options), annotation count |
| `pdf_text` | pdf-read | `path`, `pages?: "1-3,7"` | Text per page |
| `pdf_render_page` | pdf-read | `path`, `page`, `scale?` | A PNG image |
| `pdf_merge` | pdf-write | `inputs: [{path, pages?}]`, `out_path?` | |
| `pdf_split` | pdf-write | `path`, `ranges: ["1-3","4-9"]`, `out_dir?` | One file per range |
| `pdf_pages` | pdf-write | `path`, `ops: [{op:"rotate",pages,degrees} \| {op:"delete",pages} \| {op:"move",pages,before} \| {op:"insert_blank",before,size?} \| {op:"insert_from",before,path,pages?}]`, `out_path?` | Ops apply in order; page numbers refer to the document as it is at that op |
| `pdf_fill_form` | pdf-write | `path`, `values: {field: value}`, `flatten?: boolean`, `out_path?` | Unknown field names are an error that lists the real ones |
| `pdf_annotate` | pdf-write | `path`, `items: [{kind:"highlight"\|"underline"\|"strike"\|"note"\|"free_text"\|"stamp"\|"shape", page?, quote?, rect?, text?, label?, shape?, from?, to?, width?, color?}]`, `out_path?` | Standard PDF annotations, authored as the agent, that any reader shows. A stamp takes `label`; a shape is `square`, `circle` or `cloud` (with `rect`) or `line` or `arrow` (from `from` to `to`, `[x, y]` points). |
| `pdf_mark_redactions` | pdf-write | `path`, `items: [{page?, quote?, rect?, reason}]`, `out_path?` | Marks only (Redact annotations). **A person applies them** in the PDF page; agents cannot. |
| `pdf_to_document` | pdf-write | `path`, `out_path` (`.md`) | A TG draft. Larger, bold or capitalized lines become parts, bands and subheads; lines starting with a label become numbered paragraphs; tables are left as paragraphs with a `<!-- check: table -->` comment. |
| `pdf_to_word` | pdf-write | `path`, `out_path` (`.docx`) | A Word document: headings, lists, tabs for columns and the pictures cut from the pages (PDF Tools › Convert to a Word document). A scan with no text layer is an error. |
| `pdf_export_comments` | pdf-write | `path`, `format?` (`xfdf`, `fdf` or `summary`), `out_path?` | The PDF's comments as an XFDF or FDF file (`out_path` required) that Acrobat and other readers import, or a summary PDF listing them page by page |
| `pdf_import_comments` | pdf-write | `path`, `from` (`.xfdf` or `.fdf`), `out_path?` | A copy of the PDF with the file's comments added; ones it already has (by name) are skipped. Returns `{path, added, skipped}`. |

An `out_path` that already exists is an error for an agent (it never overwrites); the command line may replace a file
that is not its input. An `out_path` ends in `.pdf` (`.md` for `pdf_to_document`) and is never the input file.
`pdf_split` names its files `<name> (pages 1-3).pdf`, in `out_dir` or beside the input, with a number when taken.

## Errors

- Tool errors return `isError: true` with one plain sentence that says what to do next. For example:
  `Quote "save often" appears 3 times; add "occurrence" (1-3) or use a label.`
- Errors never return stack traces.
- Input is validated against `inputSchema` before running, and a schema error names the field.

## The command line (`src/main/cli.ts`)

`LeafWorks.exe <command> [args]`.

- **No window.** Rendering commands use a hidden window. On Linux CI, run under `xvfb-run`.
- **Output.** Plain text to stdout, errors to stderr. `--json` prints one JSON object to stdout.
- **Exit codes:** 0 clean, 1 issues found (preflight errors, check failures), 2 couldn't run (bad arguments, file
  missing, render failed).
- **Agents switch.** The CLI doesn't use it. It works on files the user pointed it at, like any command-line tool.
- **Open window.** If the document is open in a window with unsaved changes, `export` and `check` use the file
  on disk and warn on stderr.

| Command | Does |
|---|---|
| `export <doc.md> [-o out.pdf] [--style id] [--page letter\|a4] [--json]` | Builds the PDF and runs the PDF checks on it. Exit 1 if source preflight has errors, unless `--force`. |
| `check <doc.md \| file.pdf> [--style id] [--json]` | Source preflight for `.md`; PDF checks (as in brief 04) for `.pdf` |
| `renumber <doc.md> [--dry-run]` | Writes the file, or with `--dry-run` prints the label map |
| `package <doc.md> -o <out.leafworks>` | Packs the document, its review file and its figures into one `.leafworks` file. Exit 1 when a figure the document names is missing (the package is still written) |
| `pdf merge <a.pdf> [--pages 1-3,7] <b.pdf>... [--no-outlines] -o <out.pdf>` | A `--pages` flag belongs to the file before it, and one file with `--pages` writes just those pages. Outlines are kept, one entry per file, unless `--no-outlines` |
| `pdf split <in.pdf> --ranges 1-3,4-9 [-o dir]` | |
| `pdf pages <in.pdf> --ops ops.json -o <out.pdf>` | The same op list as `pdf_pages` |
| `pdf text <in.pdf> [--pages 1-5]` | |
| `pdf fill <in.pdf> --values values.json [--flatten] -o <out.pdf>` | |
| `pdf info <in.pdf> [--json]` | |
| `pdf stamp <in.pdf>... [--header-left\|--header-center\|--header-right <text>] [--footer-left\|--footer-center\|--footer-right <text>] [--watermark <text> [--opacity 0.15]] [--number-prefix <p>] [--digits 4] [--start 1] [--pages 1-5] -o <out.pdf \| dir>` | Page marks (brief 07, `stamp.ts`), drawn into the page content. Text may hold `{page}`, `{pages}`, `{date}`, `{file}` and `{number}`. With several inputs the running number carries on from one file into the next, and `-o` is a folder |
| `pdf sanitize <in.pdf> [--also annotations,forms,outline] [--keep info,attachments,scripts] -o <out.pdf>` | Removes hidden information (`sanitize.ts`). With no flags it removes document information and XMP, attachments, scripts and actions |
| `pdf export-images <in.pdf> [--pages 1-3] [--dpi 150] [-o dir]` | Pages as PNG, 72 to 300 dpi, into `dir` (beside the PDF when absent) |
| `mcp` | The stdio MCP shim |
| `--version`, `help [command]` | |

`--json` output for `check`:

```json
{"ok": false, "errors": 1, "warnings": 2,
 "issues": [{"code": "broken-reference", "severity": "error", "message": "paragraph 3-40 doesn't exist", "at": {"label": "3-12", "line": 412}}]}
```

When `check` runs on a `.md`, issues carry the source `line` (1-based), so editors and CI annotations can point
at the line.

**Details.**

- `export` writes the PDF beside the document (`<name>.pdf`) when `-o` is not given. `--json` prints
  `{"ok", "path", "pages", "errors", "warnings", "issues"}`: `ok` is false when the source checks stopped the export
  (`"path": null` and a `"blocked"` sentence) or the PDF checks found errors. `issues` has the source issues (with `at.line`)
  and the page and PDF issues (with `at.page`).
- `check file.pdf` runs the PDF checks and prints the same `{ok, errors, warnings, issues}`, with `at.page`.
- `renumber --dry-run` prints one `old -> new` line for each label that would change. Without it, the command takes
  a `before-save` snapshot and writes the file.
- `pdf text` prints `--- Page N ---` and the page's text. `pdf split` and `pdf merge` print the files they wrote.
  `pdf info` prints the facts as lines, or the object with `--json`.
- `package` writes the document, its review file (`<name>.press.json`, when there is one) and every file the document
  refers to, as in `docs/spec/files.md` (Packages). The document is read from disk. A figure that is not on disk is left
  out of the package and listed on stderr, and the exit code is 1; a missing document is 2. A package that is already
  at `-o` is replaced. The package's `createdBy` is `Command line`.
- **Windows output.** `LeafWorks.exe` is a Windows program without a console. Started by a script or CI, with its
  output captured, a command prints as described. Started by hand in a terminal, it may print nothing; pipe or
  redirect the output (`LeafWorks.exe check doc.md | more`, or `> out.txt`) to see it. The exit code always works.
- **A running LeafWorks.** A command never goes through a running LeafWorks. For `export`, `check` and `renumber` it asks
  the running LeafWorks (with `agent.json` and `list_documents`) whether the document is open with unsaved changes, and
  warns on stderr when it is. If that fails, it says nothing.
- Chromium's cache for the run goes in a folder of its own in the temp folder, removed at the end, so a command never
  touches the cache of a running LeafWorks.

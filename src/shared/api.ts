/**
 * The typed `window.press` API and the types it carries.
 *
 * Each call is handled in main by `handle('press:<ns>.<fn>', fn)` (src/main/ipc.ts) and exposed by the preload as
 * `window.press.<ns>.<fn>` (src/preload/index.ts). Later milestones add namespaces here; keep edits additive.
 */

import type { OpenRequest } from './openRequest'
import type { BatchAction } from './pdf/batchSteps'
import type { FigureSource, Thread } from './review/sidecar'
import type { Payload } from './suite/link'

/** An interface theme: one hex color per token, plus the hue the Hue slider starts from. */
export interface ThemeDef {
  id: string
  name: string
  /** Dark themes lift the accent toward white; light ones toward black. */
  dark: boolean
  /** The hue the Hue slider starts from, 0-359. */
  hue: number
  /** One hex color per token in THEME_TOKENS (src/renderer/features/theme/themes.ts). */
  tokens: Record<string, string>
  /** Opacity of the soft rules, frames and outlines, drawn in the text color. Default [0.06, 0.07, 0.14]. */
  hairlines?: [number, number, number]
}

/** The Agent panel's runner. Brief 05 ports Planner's runners; endpoint keys live encrypted in secrets.json. */
export interface RunnerConfig {
  kind: 'claude' | 'codex' | 'endpoint' | 'custom'
  /** An OpenAI-compatible (/chat/completions) or Anthropic Messages endpoint. */
  endpoint: { api: 'openai' | 'anthropic'; baseUrl: string; model: string; name: string }
  /** A command line; {prompt} and {mcp_config} are replaced. */
  customCommand: string
}

export type AgentMode = 'off' | 'suggest' | 'edit'

/** What Settings > Agents shows (status only; BaseWorks connects AI apps). */
export interface AgentStatus {
  server: { listening: boolean; port: number | null; agentFile: string }
  mode: AgentMode
  /** connect: BaseWorks' AI APPS page can be opened; update-suite: BaseWorks is too old; setup: a setup to copy. */
  connector: 'connect' | 'update-suite' | 'setup'
  suitePath: string | null
  /** The setup to copy, for an AI app BaseWorks doesn't list (or a PC without BaseWorks). Always there. */
  setup: { json: string; toml: string; http: string } | null
}

/** One tool call, as Review > Activity lists it. */
export interface AgentActivity {
  at: string
  client: string
  runId: string
  tool: string
  /** The arguments, folded to one line. */
  args: string
  ok: boolean
  /** The start of the result, or the error. */
  detail: string
  /** What the Agents switch did with it: ran, or became a suggestion. */
  gate: 'run' | 'suggest'
}

/** A call from main for the window to run: the open documents are the window's. */
export interface AgentCallMeta {
  client: string
  runId: string
  gate: 'run' | 'suggest'
}

/** What an Agent panel run reports as it goes. */
export type AgentRunEvent =
  | { runId: string; kind: 'start'; runner: string }
  | { runId: string; kind: 'text'; text: string }
  | { runId: string; kind: 'tool'; tool: string; ok?: boolean }
  | { runId: string; kind: 'error'; text: string }
  | { runId: string; kind: 'done'; ok: boolean; text?: string }

export interface AgentRunRequest {
  runId: string
  prompt: string
  runner: RunnerConfig
}

/** The main window's last normal size and place. */
export interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

/** `%APPDATA%\LeafWorks\settings.json`. The fields up to `welcomeSeen` are docs/spec/files.md, as written. */
export interface Settings {
  profile: { clientId: string; name: string; color: string }
  theme: {
    id: string
    custom: ThemeDef[]
    /** null = the app colour (LeafWorks green). */
    accentHue: number | null
    /** Addition: the white or black swatch. When set it wins over `accentHue`, which can only hold a hue. */
    accentSwatch?: 'white' | 'black'
  }
  /** At most 30. `pinned` rows stay on top of the Recent list (addition, brief 03); `page` is the page a PDF was
   * closed on (addition, brief 07). */
  recent: { path: string; kind: 'doc' | 'pdf'; openedAt: string; pinned?: boolean; page?: number }[]
  agents: { mode: AgentMode; runner: RunnerConfig }
  /** `toolKeys` (addition, brief 07): false turns the single-letter tool keys in the PDF viewer off (screen readers). Absent means on. */
  /** `archive`: Export PDF writes PDF/A-2u (documents and Word documents). */
  pdf: { openPdfsIn: 'press' | 'ask'; toolKeys?: boolean; actions?: BatchAction[]; archive?: boolean }
  /** The last version whose changelog was shown. */
  welcomeSeen: string
  /** Addition: the main window's size and place. Main writes it; the renderer never sends it. */
  window: WindowState | null
  /** Addition: the shell's last page, and the panes shown or hidden with the top-bar tabs ("<page>.<pane>": shown). */
  ui: { page: string; panes: Record<string, boolean> }
  /**
   * Addition: how the documents are drawn. `zoom` is a percent, 50 to 200; it is never written to a document.
   * `wordLayout`: Word documents in one continuous page; absent means Print Layout (each page a sheet, the default).
   */
  view: { zoom: number; wordLayout?: 'continuous' }
  /** Addition: open the documents that were open when Press last closed. Off by default. */
  reopenLastSession: boolean
  /** Addition: the absolute paths of the documents open when Press last closed, in tab order. */
  lastSession: string[]
}

export interface AppInfo {
  version: string
  platform: string
  /** True when started with PRESS_TEST=1: the renderer then exposes `window.__press`. */
  test: boolean
  /** Whether to show the first run, the welcome tour and What's new. False in test runs unless PRESS_SHOW_WELCOME=1. */
  showIntro: boolean
}

/** What Settings > General shows besides the profile. */
export interface GeneralInfo {
  /** Where new documents, the sample guide and imported packages go. */
  workFolder: string
  /** `suite`: set by BaseWorks (DataFolder). `default`: Documents\LeafWorks. `test`: a test run's own folder. */
  workFolderSource: 'suite' | 'default' | 'test'
  /** BaseWorks installed Press and keeps it up to date (SuitePath is set). */
  suiteManaged: boolean
}

/** A text file as read from disk: the exact text (a BOM stays as U+FEFF, CRLF stays) and when it last changed. */
export interface FileText {
  path: string
  text: string
  mtimeMs: number
}

/** A file changed on disk by another program (an agent, git, a teammate). Our own saves never send this. */
export interface FileChange {
  path: string
  /**
   * The new text, or null when the file was deleted or can't be read. For a Word document (.docx) it is a fingerprint
   * of the file's bytes instead: read the file again for them.
   */
  text: string | null
  mtimeMs: number
}

/**
 * Where a page of a Word document starts: the paragraph (its index among the document's paragraphs) and the character
 * in it; `row` (the index among the document's table rows) when the page starts with a whole table row.
 */
export interface WordPageStart {
  page: number
  wpi: number
  offset: number
  row?: number
}

/** What Print did with a Word document. A test run (`dryRun`) lays the pages out and opens no dialog. */
export interface WordPrintResult {
  dryRun: boolean
  pages: number
  printed: boolean
  reason?: string
}

/** One history snapshot (docs/spec/files.md, History). */
export interface HistoryEntry {
  file: string
  at: string
  reason: 'save' | 'timer' | 'before-reload' | 'before-agent' | 'before-save' | 'recovery'
  bytes: number
}

/** One recovery copy: the text of a document that had unsaved changes when Press stopped (docs/spec/files.md, Recovery). */
export interface RecoveryItem {
  /** The open document's id in the run that wrote the copy. */
  id: string
  /** The document's file, or null for one that was never saved. */
  path: string | null
  name: string
  /** When the copy was written. */
  at: string
  bytes: number
  /** A Word document: the copy is the whole .docx. Absent for a TG document. */
  kind?: 'word'
}

/** One outline (bookmark) entry before pagination: the block it points at, and its children. */
export interface ExportOutlineItem {
  id: string
  title: string
  children: ExportOutlineItem[]
}

/** What the renderer sends to export a document (brief 04). */
export interface ExportRequest {
  jobId: string
  /** The document; the PDF goes beside it as `<title>.pdf` unless outPath is set. */
  docPath: string
  outPath?: string | null
  /** toHtml's article, and the style's sheets (print.css and the generated one). */
  html: string
  sheets: { url: string; text: string }[]
  styleId: string
  /** PDF metadata: Author only from the front matter. */
  info: { title: string; subject: string; author: string; keywords: string; date: string | null }
  /** File name stem (the title), made safe by main. */
  name: string
  outline: ExportOutlineItem[]
  bookmarks: boolean
  tagged: boolean
  /** Write PDF/A-2u (for archiving). */
  pdfa?: boolean
  /** Text of every editorial comment and raw block: none of it may appear in the PDF (comment-leaked). */
  unpublished: string[]
  /** Which prohibited-word list the PDF check uses. */
  release: 'public' | 'unit'
}

/** One issue found in an exported PDF or its pages. */
export interface ExportIssue {
  code: string
  severity: 'error' | 'warning' | 'info'
  message: string
  page?: number
  id?: string | null
}

export interface ExportResult {
  path: string
  pages: number
  bytes: number
  ms: number
  links: number
  issues: ExportIssue[]
}

/** What the system's spell checker says about a right-click in the editor. */
export interface SpellingHit {
  x: number
  y: number
  word: string
  suggestions: string[]
}

/** A PDF or a picture as read from disk. */
export interface BinaryFile {
  path: string
  bytes: Uint8Array
  mtimeMs: number
}

/** A signature or initials kept for reuse (encrypted on disk by main). */
export interface SavedSignature {
  id: string
  name: string
  kind: 'signature' | 'initials'
  png: Uint8Array
  createdAt: string
}

/** One page for the print dialog: a picture, and the page's size in points. */
export interface PrintPage {
  png: Uint8Array
  width: number
  height: number
}

/** One certificate signature in a PDF, checked offline (src/main/sigCheck.ts). */
export interface SignatureCheck {
  /** The signature field's name. */
  field: string
  /** Who signed: the certificate's common name, or the name the signature gives. */
  signer: string
  /** ISO time it was signed, by the signer's clock, or null. */
  signedAt: string | null
  reason: string | null
  location: string | null
  /** 'intact': the signed part is unchanged and the signature matches; 'broken': it doesn't; 'unsupported': a kind LeafWorks can't check. */
  integrity: 'intact' | 'broken' | 'unsupported'
  /** More was saved into the file after this signature; the signed version is its first `signedLength` bytes. */
  laterChanges: boolean
  signedLength: number
  /** 'trusted': the certificate leads to a root certificate Windows trusts; 'untrusted': it doesn't; 'unknown': not checked. */
  identity: 'trusted' | 'untrusted' | 'unknown'
  /** What was found, in plain sentences. */
  detail: string[]
  issuer: string | null
  validFrom: string | null
  validTo: string | null
  /** Whether the certificate's dates covered the signing time. */
  validAtSigning: boolean | null
  /** The signer's certificate (DER), so it can be saved as a .cer file. */
  certificate: Uint8Array | null
}

export interface PrintResult {
  /** True in a test run: the pages were built but no dialog was opened. */
  dryRun: boolean
  pages: number
  printed: boolean
  reason?: string
  /** Each page's width and height in points, rounded. */
  sizes?: [number, number][]
  /** Test runs: each page picture's width and height in pixels. */
  pixels?: [number, number][]
}
/** The result of a tool call, as MCP carries it. */
export type AgentToolResult = import('./agent/mcpProtocol').ToolResult

/** A template in the Library: built in (resources/templates) or the user's own (`%APPDATA%\LeafWorks\templates`). */
export interface TemplateEntry {
  /** The file name without `.md`. */
  id: string
  kind: 'builtin' | 'user'
  /** From the `template:` key. */
  name: string
  description: string
  /** The name of the style the template is written for. */
  style: string
  /** Page 1 as a `data:image/png` URL, or null when the template has no thumbnail. */
  thumb: string | null
  /** A user template that carries figures; they are copied beside a document made from it when it is first saved. */
  hasFiles: boolean
}

/** A user style (`%APPDATA%\LeafWorks\styles\<id>\`, docs/spec/files.md, Styles): its manifest and its folder. */
export interface UserStyleEntry {
  style: import('./styles/manifest').StyleManifest
  dir: string
}

/** A folder in the user's styles folder that is not used, or a field of its style.json that was replaced. */
export interface StyleProblem {
  folder: string
  message: string
}

/** What main found in the user's styles folder (`folder`): the styles it uses, and what it could not use. */
export interface StyleListing {
  user: UserStyleEntry[]
  problems: StyleProblem[]
  folder: string
}

/** The writing kits main found (docs/spec/kits.md): every kit that loads, and a plain message for each folder that did not. */
export interface KitListing {
  kits: import('./kits/types').Kit[]
  problems: { folder: string; message: string }[]
}

/** What File > Save as template sends: the document's text (as the editor holds it) and the name to give it. */
export interface SaveTemplateRequest {
  name: string
  description: string
  text: string
  /** Where the document is, to copy its figures from; null for a document that was never saved. */
  docPath: string | null
  /** The member's name, for the thumbnail's {{author}}. */
  author?: string
  /** Replace a template of the same name. Without it, one that exists is kept and the result says so. */
  replace?: boolean
}

export type SaveTemplateResult = { ok: true; id: string; figures: number } | { ok: false; exists: true; id: string }

/** A line of the inbox that was refused, with the reason, in plain words. */
export interface RefusedPayload {
  file: string
  reason: string
}

/** What Export › Package sends (docs/spec/files.md, Packages). */
export interface PackageRequest {
  docPath: string
  /** The document's text when the window has changes that are not saved. Absent: the file is packed as it is. */
  text?: string
  /** Writes the sidecar without its threads and suggestions (#47). */
  leaveOutReview: boolean
  /** The member's name, for the package's manifest. */
  createdBy: string
}

/** What Export › Package made: where, and what is in it. */
export type PackageResult = import('./packages').PackageSummary & { path: string; bytes: number }

/** A notification Press asked the suite link to show; test runs only record them. */
export interface SuiteNotice {
  title: string
  body: string
}

export interface PressApi {
  /** The spine's app switcher (src/main/switcher.ts). */
  works: {
    /** Opens another Works app or brings its window forward. Answers a message for a toast when it could not, else null. */
    openApp(id: string): Promise<string | null>
    /** Per app: could the switcher start it from here? */
    apps(): Promise<Record<string, boolean>>
  }
  app: {
    info(): Promise<AppInfo>
    /** A second launch passed files (absolute paths) or leafworks:// links to open. Channel `press:app.openFiles`. */
    onOpenFiles(cb: (requests: OpenRequest[]) => void): () => void
    /** What the command line asked to open at start, and what a second launch sent before the interface was ready. Call once, after `onOpenFiles` is set. */
    startFiles(): Promise<OpenRequest[]>
    /** The work folder and whether BaseWorks manages Press. */
    general(): Promise<GeneralInfo>
    /** Shows the work folder in Explorer (creates it first). Test runs only create it. */
    openWorkFolder(): Promise<void>
    /** Copies the sample guide into `<work folder>\Sample` (never over files that are there) and returns the guide's path. */
    sampleGuide(): Promise<string>
    /** The window is closing: the renderer answers with `allowClose(true)` to let it close, or false to keep it. */
    onCloseRequested(cb: () => void): () => void
    allowClose(ok: boolean): Promise<void>
    /** Sets the window title (`name.md ● — LeafWorks`). */
    setTitle(title: string): Promise<void>
  }
  files: {
    /** The open dialog. Returns absolute paths, or null when the user cancels. */
    pickOpen(kind: 'doc' | 'pdf' | 'image' | 'any'): Promise<string[] | null>
    /** The save dialog for a document. Returns the path, or null when the user cancels. */
    pickSave(suggestedPath: string): Promise<string | null>
    /** Reads a document. Errors say what happened in plain words. */
    read(path: string): Promise<FileText>
    /** Writes atomically (temp file beside it, then rename). The watcher ignores this write. */
    save(path: string, text: string): Promise<{ mtimeMs: number }>
    /**
     * Lays a Word document out in pages (its HTML with pictures inlined, headers and footers as running elements, and
     * its CSS with @page) and prints them to a PDF at `outPath`, hidden.
     */
    exportWordPdf(html: string, css: string, outPath: string, pdfa?: boolean): Promise<{ bytes: number; pages: number }>
    /** Lays a Word document out as exportWordPdf does and opens the system's print dialog. A test run stops before it. */
    printWord(html: string, css: string, title: string): Promise<WordPrintResult>
    /**
     * Lays a Word document out (hidden, in its own process) and says where each page after the first starts: the
     * paragraph's index (`data-wpi`) and the character in it, and the table row when the page starts at one. For the
     * page lines in the editor and the sheets of Print Layout.
     */
    wordPageMap(html: string, css: string): Promise<{ pages: number; starts: WordPageStart[] }>
    /** Reads a file's bytes (a Word document, a picture to put in one). Errors say what happened in plain words. */
    readBytes(path: string): Promise<Uint8Array>
    /** Writes bytes atomically, as `save` writes text (a Word document). */
    saveBytes(path: string, bytes: Uint8Array): Promise<{ mtimeMs: number }>
    exists(path: string): Promise<boolean>
    /** Starts or stops watching a document (fs.watch plus a 5 s poll). Also scopes press-doc:// to its folder. */
    watch(path: string): Promise<void>
    unwatch(path: string): Promise<void>
    /** Channel `press:files.changed`. */
    onChanged(cb: (change: FileChange) => void): () => void
    /** Adds the path to Settings.recent (newest first, at most 30) and returns the list. */
    addRecent(path: string, kind: 'doc' | 'pdf'): Promise<Settings['recent']>
    /** Copies an image into `<document folder>/figures/` unless it is already inside the document's folder; returns the path relative to the document, with forward slashes. */
    importFigure(docPath: string, imagePath: string): Promise<string>
    /** Shows the file in Explorer. */
    showInFolder(path: string): Promise<void>
    /** The path of a file dropped on the window (Electron's webUtils), or '' when it has none. */
    pathFor(file: File): string
    /** What each figure path (relative to the document) is on disk, for the figure checks. */
    figures(docPath: string, paths: string[]): Promise<Record<string, 'ok' | 'missing' | 'not-image'>>
  }
  agent: {
    status(): Promise<AgentStatus>
    /** Main hands the window a tool call for an open document (channel `press:agent.call`). Answer with `reply`. */
    onCall(cb: (id: number, tool: string, args: Record<string, unknown>, meta: AgentCallMeta) => void): () => void
    reply(id: number, result: AgentToolResult): void
    /** The window can take calls now. */
    ready(): void
    onActivity(cb: (a: AgentActivity) => void): () => void
    onRun(cb: (e: AgentRunEvent) => void): () => void
    /** Starts an Agent panel run. Progress comes through onRun. */
    run(req: AgentRunRequest): Promise<void>
    stop(runId: string): Promise<void>
    /** Which runners can start here: claude, codex (found on PATH), endpoint and custom (always). */
    runners(): Promise<Record<string, boolean>>
    /** Opens BaseWorks' AI APPS page (needs SuitePath in LeafWorks.settings.json). */
    openSuite(): Promise<void>
    /** The endpoint runner's key, kept with safeStorage. */
    setKey(key: string): Promise<void>
    hasKey(): Promise<boolean>
  }
  review: {
    /** The suggestions kept in the document's sidecar. */
    suggestions(docPath: string): Promise<import('./review/sidecar').Suggestion[]>
    /** Marks a suggestion accepted, rejected or detached and returns the list. */
    decide(docPath: string, id: string, status: 'accepted' | 'rejected' | 'detached'): Promise<import('./review/sidecar').Suggestion[]>
    /**
     * Changes several suggestions in one write (accept all, a run's reject all, detaching, attaching again, an undone
     * accept) and returns the list. Accepted and rejected record the profile as who decided, and when.
     */
    change(docPath: string, changes: import('./review/suggestions').SuggestionChange[]): Promise<import('./review/sidecar').Suggestion[]>
    /** A sidecar changed on disk by an agent (channel `press:review.changed`). */
    onChanged(cb: (docPath: string) => void): () => void
    /** The comment threads in the document's sidecar (none without a file). `warnings` lists what could not be read. */
    read(docPath: string): Promise<{ threads: Thread[]; warnings: string[] }>
    /**
     * Makes the sidecar's threads these (the suggestions, figures and the rest of the file stay). Goes through the
     * same writer as the agents, one change at a time. Deletes the file when it would hold nothing; refuses a file
     * that is not valid JSON.
     */
    writeThreads(docPath: string, threads: Thread[]): Promise<void>
    /**
     * Adds suggestions to the document's sidecar through the same writer, keeping everything written meanwhile
     * (Compare's Turn into suggestions). Returns the suggestions the file holds now.
     */
    addSuggestions(docPath: string, list: import('./review/sidecar').Suggestion[]): Promise<import('./review/sidecar').Suggestion[]>
    /** The file as it is in the last commit (git HEAD), or null when git isn't there or the file isn't in a repository. */
    gitHead(docPath: string): Promise<string | null>
    /** Asks for any .md file to compare with. Null when the user cancels. */
    pickDoc(): Promise<string | null>
  }
  history: {
    /** Snapshots of a document, newest first. */
    list(docPath: string): Promise<HistoryEntry[]>
    /** A snapshot's text. */
    read(docPath: string, file: string): Promise<string>
    /** Takes a snapshot of `text` (gzip) and prunes to 200 snapshots or 30 days, whichever keeps more. */
    snapshot(docPath: string, text: string, reason: HistoryEntry['reason']): Promise<HistoryEntry>
    /** Keeps a Word document's whole file as a snapshot (`<stamp>.docx`), with the same pruning. */
    keepBytes(docPath: string, bytes: Uint8Array, reason: HistoryEntry['reason']): Promise<HistoryEntry>
    /** A kept file's bytes (a Word document's `.docx` or a PDF's `.pdf` copy). */
    readBytes(docPath: string, file: string): Promise<Uint8Array>
  }
  export: {
    /** Lays out, prints, finishes and checks a PDF beside the document (or at outPath). Writes nothing on failure or cancel. */
    pdf(req: ExportRequest): Promise<ExportResult>
    /** Cancels a running export by its job id. */
    cancel(jobId: string): Promise<void>
  }
  recovery: {
    /**
     * A document has unsaved changes: its current text and when it was last edited (ms). Main writes a copy 30 s after
     * the last edit. A Word document sends its whole file as `bytes`, with `text` empty.
     */
    dirty(id: string, info: { path: string | null; name: string; text: string; bytes?: Uint8Array; editedAt: number }): Promise<void>
    /** The document is saved or closed: its copy is removed. */
    clean(id: string): Promise<void>
    /** The copies the last run left behind (it stopped with unsaved changes), newest first. */
    list(): Promise<RecoveryItem[]>
    /**
     * Moves a left-over copy to the open document `newId` and returns it. The copy is kept as that document's own. A
     * Word copy comes back as `bytes` with `kind: 'word'`.
     */
    take(id: string, newId: string): Promise<{ text: string; bytes?: Uint8Array; path: string | null; name: string; kind?: 'word' }>
    /** Throws a left-over copy away. */
    discard(id: string): Promise<void>
  }
  spelling: {
    /**
     * The system's checker answers a right-click in the editor: the misspelt word under the pointer (empty when there
     * is none) and up to five suggestions. Only the browser side can ask the checker, so the answer comes from the main
     * process a moment after the click. Local: nothing goes online.
     */
    onHit(cb: (hit: SpellingHit) => void): () => void
    /** Adds `word` to the user's dictionary. */
    add(word: string): Promise<void>
    /** Pastes the clipboard into the focused editor, as Ctrl+V does (the editor's own menu: a page may not read the clipboard). */
    paste(): Promise<void>
  }
  pdf: {
    /** A PDF or a picture's bytes. Errors say what happened in plain words. */
    read(path: string): Promise<BinaryFile>
    /** Writes atomically. Whatever was in the file is kept in history first (`copy` names it). */
    save(path: string, bytes: Uint8Array): Promise<{ mtimeMs: number; copy: string | null }>
    /** The open dialog: PDFs, PDFs and pictures (merge), or pictures. Null when the user cancels. */
    pick(kind: 'pdf' | 'merge' | 'image' | 'comments'): Promise<string[] | null>
    pickSave(suggestedPath: string): Promise<string | null>
    pickFolder(title: string): Promise<string | null>
    /** Writes new files into a folder; none is replaced, and a failure leaves none of them. Returns the paths. */
    writeFiles(dir: string, files: { name: string; bytes: Uint8Array }[]): Promise<string[]>
    clipboardImage(): Promise<Uint8Array | null>
    /** Puts text on the clipboard (the Copy command line in a Tools dialog). A test run keeps it for `test.lastCopied` instead. */
    copyText(text: string): Promise<void>
    /** Keeps the page a PDF was closed on in Settings.recent. */
    rememberPage(path: string, page: number): Promise<Settings['recent']>
    /** Opens the system print dialog for these pages. In a test run it only builds them. */
    print(pages: PrintPage[], title: string): Promise<PrintResult>
    /** The PDFs in a folder (and its subfolders when `sub`), sorted by path; at most 5,000. */
    listPdfs(dir: string, sub: boolean): Promise<string[]>
    /** Checks the certificate signatures in a PDF's bytes against the root certificates Windows trusts. Offline. */
    checkSignatures(bytes: Uint8Array): Promise<SignatureCheck[]>
    /** Saves a certificate (.cer) or comments (.fdf, .xfdf) through a save dialog. Returns the path, or null when cancelled. */
    saveDataFile(bytes: Uint8Array, name: string, ext: 'cer' | 'fdf' | 'xfdf'): Promise<string | null>
  }
  /** Test runs only (PRESS_TEST=1): the answers file dialogs give, and what Print stopped at. Fails in a normal run. */
  test: {
    queuePick(kind: 'pdf' | 'merge' | 'image' | 'comments' | 'save' | 'folder' | 'clipboard' | 'package' | 'doc' | 'open' | 'docsave', value: unknown): Promise<void>
    lastPrint(): Promise<PrintResult | null>
    lastCopied(): Promise<string | null>
    /** What the last Print of a Word document laid out. */
    lastWordPrint(): Promise<WordPrintResult | null>
  }
  signatures: {
    list(): Promise<SavedSignature[]>
    save(name: string, kind: 'signature' | 'initials', png: Uint8Array): Promise<SavedSignature>
    remove(id: string): Promise<void>
  }
  settings: {
    get(): Promise<Settings>
    /** Merges top-level fields into the settings, writes them atomically and returns the result. */
    set(patch: Partial<Settings>): Promise<Settings>
  }
  theme: {
    /** Asks for a .presstheme.json file and returns its text, or null when the user cancels. */
    importFile(): Promise<string | null>
    /** Asks where to save, writes `text` there atomically and returns the path, or null when the user cancels. */
    exportFile(suggestedName: string, text: string): Promise<string | null>
  }
  templates: {
    /** Built-in templates, then the user's own, with thumbnails. */
    list(): Promise<TemplateEntry[]>
    /** The template file's text, placeholders and `template:` key included. */
    read(kind: TemplateEntry['kind'], id: string): Promise<string>
    /** Saves a document as the user's template (File > Save as template). */
    save(req: SaveTemplateRequest): Promise<SaveTemplateResult>
    /** Copies a user template's figures beside the document made from it, once the document has a folder. */
    copyFiles(id: string, docPath: string): Promise<number>
  }
  styles: {
    /** Reads the user's styles folder again and lists what it holds; main uses that list from then on. */
    list(): Promise<StyleListing>
    /** Copies a style (built in or the user's) into the user's styles folder under a new id, and returns the copy. */
    duplicate(id: string): Promise<import('./styles/manifest').StyleManifest>
  }
  fonts: {
    /** The installed fonts and the ones LeafWorks ships, read from their headers (built once, on the first call). */
    faces(): Promise<import('./pdf/fonts').FaceInfo[]>
    /** A face's font file, by an id `faces` gave. */
    read(id: string): Promise<Uint8Array>
  }
  kits: {
    /** The writing kits, with their templates and examples as text (Library > Templates > Guided). */
    list(): Promise<KitListing>
  }
  packages: {
    /** Asks where to save, packs the document there (docs/spec/files.md, Packages) and says what is in it. Null when the user cancels. */
    export(req: PackageRequest): Promise<PackageResult | null>
    /** The open dialog for a .leafworks (or .press) file. Null when the user cancels. */
    pick(): Promise<string | null>
    /** What the package holds and the new folder it would be unpacked into inside `parent` (default: the work folder). Unpacks nothing. */
    inspect(file: string, parent?: string): Promise<import('./packages').PackageInfo>
    /** Unpacks the package into a new folder inside `parent`. A folder or file that is there is never touched or reused. */
    import(file: string, parent?: string): Promise<import('./packages').Imported>
  }
  suite: {
    /**
     * Starts the delivery of payloads that reached the inbox (or BaseWorks) and returns those that came in before the
     * interface was ready. Call once, after `onPayload` is set.
     */
    ready(): Promise<Payload[]>
    /** A payload arrived. Channel `press:suite.payload`. */
    onPayload(cb: (p: Payload) => void): () => void
    /** A file in the inbox was refused. Channel `press:suite.refused`. */
    onRefused(cb: (r: RefusedPayload) => void): () => void
    /** The member's name: the profile name. */
    member(): Promise<{ name: string } | null>
    /** Copies the figure's picture into `figures/` beside the document and records its source in the sidecar. Returns the path to write in the document; `warning` says why the source could not be recorded. */
    addFigure(docPath: string, payload: Extract<Payload, { kind: 'figure' }>): Promise<{ path: string; warning?: string }>
    /** The figure sources the document's sidecar records, by figure path. */
    figureSources(docPath: string): Promise<Record<string, FigureSource>>
    /** A fresh picture of a figure's source (a PNG path), or null when this link can't make one. */
    requestRender(source: FigureSource): Promise<string | null>
    /** Notifications asked for so far. Only in test runs (PRESS_TEST=1); otherwise empty. */
    notified(): Promise<SuiteNotice[]>
  }
}

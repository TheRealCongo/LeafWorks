/**
 * `window.__press`, only when Press runs with PRESS_TEST=1 (end-to-end tests). Tests read state through it instead of
 * scraping the DOM. Later milestones add their parts (`store`, `open`, `lastExport`) with exposeForTests.
 */
import { appInfo } from './appInfo'

export interface PressTestHook {
  /** The settings store: getState().settings. */
  settings: unknown
  /** Resolves once every settings change so far is written. */
  settingsSaved: () => Promise<void>
  /** The shell's page and pane state. */
  pages: unknown
  /** The registered pages, panes, commands, settings tabs, readouts and bottom-bar items. */
  registry: unknown
  runCommand: (id: string) => boolean
  /** Whether a command can run now (its `when` allows it). */
  available: (id: string) => boolean
  /** The view state: `getState().focus` is true in Focus mode. */
  view: unknown
  /** The shared dialogs (ui/dialogs.tsx), so that a test can open each kind. */
  dialogs?: unknown
  /** Switches to a page by id. */
  page: (name: string) => void
  /** The documents store (brief 03). */
  store?: unknown
  /** Opens a document or PDF by path (brief 03). */
  open?: (path: string) => Promise<void>
  /** Where each open request went, oldest first: { path, at?, route: 'write' | 'pdf' | 'package' | 'unsupported' } (brief 06). */
  opened?: () => unknown
  /** The last export's result (brief 04). */
  lastExport?: () => unknown
  /** Exports the focused document as Ctrl+E does (brief 04). */
  exportPdf?: () => Promise<void>
  /** The PDF page's stores and actions (brief 07): open PDFs, the page's settings, the viewer and the marks. */
  pdf?: unknown
  /** The guided documents store: the kits, the form that is open and the answers (milestone 10). */
  guided?: unknown
  /** The review store (comments: threads, drafts, where each is) and a call that writes the waiting sidecars (brief 08). */
  review?: unknown
  /** Word documents: the store, the document in front as editor JSON and text, saving to a path, a new document. */
  word?: unknown
}

/** Adds `part` to window.__press when this is a test run; does nothing otherwise. */
export function exposeForTests(part: Partial<PressTestHook>): void {
  if (!appInfo().test) return
  const w = window as unknown as { __press?: Partial<PressTestHook> }
  w.__press = { ...w.__press, ...part }
}

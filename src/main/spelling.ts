// Local spell checking. Press never downloads a dictionary: the download address points at a place that cannot be
// reached, so the checker uses only what the system already has. The right-click menu offers suggestions and Add to
// dictionary on a misspelt word. The menu logic is plain data so tests can load it without Electron.
import type { BrowserWindow, Menu, MenuItemConstructorOptions, Session } from 'electron'
import type { SpellingHit } from '@shared/api'

/** Where Chromium is told to look for dictionaries. Nothing answers here, so no dictionary is ever fetched. */
export const NO_DOWNLOAD_URL = 'http://127.0.0.1:9/press-no-dictionary-download/'

/** At most this many suggestions are listed. */
export const MAX_SUGGESTIONS = 5

export interface SpellParams {
  misspelledWord: string
  dictionarySuggestions: string[]
  isEditable: boolean
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean }
}

export interface SpellActions {
  /** Replaces the misspelt word with `word`. */
  replace(word: string): void
  /** Adds `word` to the user's dictionary. */
  add(word: string): void
  cut(): void
  copy(): void
  paste(): void
  selectAll(): void
}

/** Whether a right-click is a spelling menu: an editable place with a misspelt word under the pointer. */
export function wantsSpellingMenu(p: Pick<SpellParams, 'misspelledWord' | 'isEditable'>): boolean {
  return p.isEditable && p.misspelledWord.trim().length > 0
}

/** Whether a right-click is in the document editor, which draws its own menu, and not in a form field. */
export function isEditorText(p: { isEditable: boolean; formControlType: string }): boolean {
  return p.isEditable && p.formControlType === 'none'
}

/** What the page is told about a right-click: where, and the misspelt word under the pointer with its suggestions. */
export function spellingHit(p: { x: number; y: number; misspelledWord: string; dictionarySuggestions: string[] }): SpellingHit {
  return { x: p.x, y: p.y, word: p.misspelledWord, suggestions: p.dictionarySuggestions.filter(Boolean).slice(0, MAX_SUGGESTIONS) }
}

/** The menu for a misspelt word: suggestions, Add to dictionary, then the editing items. */
export function spellingMenuTemplate(p: SpellParams, a: SpellActions): MenuItemConstructorOptions[] {
  const out: MenuItemConstructorOptions[] = []
  const suggestions = p.dictionarySuggestions.filter(Boolean).slice(0, MAX_SUGGESTIONS)
  if (suggestions.length) {
    for (const s of suggestions) out.push({ label: s, click: () => a.replace(s) })
  } else {
    out.push({ label: 'No suggestions', enabled: false })
  }
  out.push({ type: 'separator' })
  out.push({ label: 'Add to dictionary', click: () => a.add(p.misspelledWord) })
  out.push({ type: 'separator' })
  out.push({ label: 'Cut', enabled: p.editFlags.canCut, click: a.cut })
  out.push({ label: 'Copy', enabled: p.editFlags.canCopy, click: a.copy })
  out.push({ label: 'Paste', enabled: p.editFlags.canPaste, click: a.paste })
  out.push({ label: 'Select all', enabled: p.editFlags.canSelectAll, click: a.selectAll })
  return out
}

/** What a test run records, on `globalThis.__pressSpelling` in main (PRESS_TEST=1 only). */
export interface SpellingProbe {
  /** Every request the session made, as `scheme://host/path`, to check that none went online. */
  requests: string[]
  /** Dictionary events: `begin en-US`, `success`, `failure`, `initialized`. */
  events: string[]
  /** The last right-click on a misspelt word: what the menu would have shown. */
  last: { word: string; suggestions: string[]; items: string[] } | null
  /** Words added to the dictionary from the menu. */
  added: string[]
  /** The languages the checker is set to. */
  languages: string[]
}

const probe: SpellingProbe = { requests: [], events: [], last: null, added: [], languages: [] }

/**
 * Makes the session spell-check without any download. The language is the system's (Electron fills it in from the
 * operating system's locale). On Windows the checker is the system's own for a language Windows has installed, which
 * needs no dictionary file; for a language it lacks, nothing is marked and nothing is fetched. Call before the first
 * window is created.
 */
export function configureSpelling(ses: Session, test: boolean): void {
  ses.setSpellCheckerDictionaryDownloadURL(NO_DOWNLOAD_URL)
  ses.setSpellCheckerEnabled(true)
  if (!test) return
  ;(globalThis as { __pressSpelling?: SpellingProbe }).__pressSpelling = probe
  probe.languages = ses.getSpellCheckerLanguages()
  ses.webRequest.onBeforeRequest((details, done) => {
    try {
      const u = new URL(details.url)
      probe.requests.push(`${u.protocol}//${u.host}${u.pathname}`)
    } catch {
      probe.requests.push(details.url.slice(0, 80))
    }
    done({})
  })
  ses.on('spellcheck-dictionary-download-begin', (_e, lang) => probe.events.push(`begin ${lang}`))
  ses.on('spellcheck-dictionary-download-success', (_e, lang) => probe.events.push(`success ${lang}`))
  ses.on('spellcheck-dictionary-download-failure', (_e, lang) => probe.events.push(`failure ${lang}`))
  ses.on('spellcheck-dictionary-initialized', (_e, lang) => probe.events.push(`initialized ${lang}`))
}

/** Add to dictionary and Paste from the editor's own menu. */
export function registerSpellingIpc(ipc: { handle(ch: string, fn: (e: { sender: { session: Session; paste(): void } }, ...a: unknown[]) => unknown): void }): void {
  ipc.handle('press:spelling.add', (e, word) => {
    if (typeof word !== 'string' || !word.trim()) return
    e.sender.session.addWordToSpellCheckerDictionary(word)
    probe.added.push(word)
  })
  ipc.handle('press:spelling.paste', (e) => e.sender.paste())
}

/**
 * Right-click on a misspelt word in a text field shows the spelling menu. The editor has its own right-click menu in
 * the page, which cannot ask the checker itself (the page's own check needs a dictionary file, and none is downloaded),
 * so the answer is sent to it as `press:spelling.hit` on every right-click in the editor. In a test run the menu is not
 * shown: what it would have listed is recorded instead.
 */
export function attachSpelling(win: BrowserWindow, deps: { Menu: typeof Menu; test: boolean }): void {
  const wc = win.webContents
  const ses = wc.session
  wc.on('context-menu', (_e, params) => {
    const p: SpellParams = {
      misspelledWord: params.misspelledWord,
      dictionarySuggestions: params.dictionarySuggestions,
      isEditable: params.isEditable,
      editFlags: params.editFlags
    }
    const inEditor = isEditorText(params)
    if (inEditor) wc.send('press:spelling.hit', spellingHit(params))
    if (!wantsSpellingMenu(p)) return
    const template = spellingMenuTemplate(p, {
      replace: (w) => wc.replaceMisspelling(w),
      add: (w) => {
        ses.addWordToSpellCheckerDictionary(w)
        probe.added.push(w)
      },
      cut: () => wc.cut(),
      copy: () => wc.copy(),
      paste: () => wc.paste(),
      selectAll: () => wc.selectAll()
    })
    if (deps.test) {
      probe.last = { word: p.misspelledWord, suggestions: p.dictionarySuggestions.slice(0, MAX_SUGGESTIONS), items: template.map((t) => t.label ?? '-') }
      return
    }
    if (inEditor) return
    deps.Menu.buildFromTemplate(template).popup({ window: win })
  })
}

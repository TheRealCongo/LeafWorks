/**
 * Templates in the interface: the list the Library shows, New from a template, File > Save as template, and the
 * figures of a user template following a document made from it when that is first saved. The files and the
 * thumbnails are main's (src/main/templates.ts); the placeholders are src/shared/templates.ts. The Word templates
 * (letter, memo, report, essay) are built in the renderer (word/template.ts) and open as Word documents.
 */
import { create } from 'zustand'
import type { TemplateEntry } from '@shared/api'
import { fillTemplate, longDate } from '@shared/templates'
import { getMeta } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { currentText, focusedSession, info, newDocumentFromText, onFirstSave, useDocs } from '../../store/documents'
import { newWordFromTemplate } from '../../store/words'
import { WORD_TEMPLATES, type WordTemplateId } from '../../word/template'
import { notify } from '../../store/notices'
import { setPage } from '../../store/pages'
import { useSettings } from '../../store/settings'
import { confirmDialog, promptText } from '../../ui/dialogs'
import { registerCommand } from '../../ui/registry'

interface TemplatesState {
  entries: TemplateEntry[]
  loaded: boolean
  /** Why the list could not be read, in plain words. */
  error: string | null
}

export const useTemplates = create<TemplatesState>(() => ({ entries: [], loaded: false, error: null }))

const plain = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** Reads the list again (after Save as template, or when the Library opens). */
export async function refreshTemplates(): Promise<TemplateEntry[]> {
  try {
    const entries = await window.press.templates.list()
    useTemplates.setState({ entries, loaded: true, error: null })
    registerTemplateCommands(entries)
    return entries
  } catch (e) {
    useTemplates.setState({ loaded: true, error: `The templates couldn't be read: ${plain(e)}` })
    return []
  }
}

/** The files a user template carries, waiting for the document made from it to get a folder: document id -> template id. */
const waiting = new Map<string, string>()

/** Opens a new, unsaved document from a template, with its title, date and author filled in. */
export async function newFromTemplate(entry: TemplateEntry): Promise<string | null> {
  let raw: string
  try {
    raw = await window.press.templates.read(entry.kind, entry.id)
  } catch (e) {
    notify('error', plain(e))
    return null
  }
  const member = await window.press.suite.member().catch(() => null)
  const author = member?.name ?? useSettings.getState().settings.profile.name
  const id = newDocumentFromText(fillTemplate(raw, { title: `Untitled ${entry.name}`, date: longDate(new Date()), author }))
  if (entry.kind === 'user' && entry.hasFiles) waiting.set(id, entry.id)
  setPage('write')
  return id
}

/** File > Save as template: asks for a name and a one-line description, then keeps the document and its figures as a template. */
export async function saveAsTemplate(): Promise<void> {
  const s = focusedSession()
  const docId = useDocs.getState().focused
  const text = docId ? currentText(docId) : null
  if (!s || !docId || text === null) return
  const meta = parseTg(text, s.path)
  const fallback = (getMeta(meta, 'title') ?? info(docId)?.name.replace(/\.md$/i, '') ?? '').trim()
  const name = await promptText('Save as template', 'Name of the template', fallback)
  if (!name) return
  const description = (await promptText('Save as template', 'One line that says what it is for (you can leave this empty)')) ?? ''
  const author = (await window.press.suite.member().catch(() => null))?.name ?? useSettings.getState().settings.profile.name
  let replace = false
  for (;;) {
    let result
    try {
      result = await window.press.templates.save({ name, description, text, docPath: s.path, author, replace })
    } catch (e) {
      notify('error', `Couldn't save the template: ${plain(e)}`)
      return
    }
    if (result.ok) {
      await refreshTemplates()
      notify('ok', `Saved the template ${name}. It is in Library › Templates.`, {
        label: 'Show',
        run: () => setPage('library')
      })
      return
    }
    const again = await confirmDialog({
      title: 'Replace the template?',
      message: `You already have a template called ${name}. Replace it with this document?`,
      confirmLabel: 'Replace',
      danger: true
    })
    if (!again) return
    replace = true
  }
}

let registered: (() => void)[] = []

/** One palette command per template: "New from template: Minutes". Run again whenever the list changes. */
function registerTemplateCommands(entries: TemplateEntry[]): void {
  for (const off of registered) off()
  registered = entries.map((e) =>
    registerCommand({
      id: `template.new.${e.kind}.${e.id}`,
      label: `New from template: ${e.name}${e.kind === 'user' ? ' (yours)' : ''}`,
      run: async () => void (await newFromTemplate(e))
    })
  )
}

/** Opens a new, unsaved Word document from a Word template on the Write page. */
export async function newFromWordTemplate(id: WordTemplateId): Promise<string> {
  const docId = await newWordFromTemplate(id)
  setPage('write')
  return docId
}

/** Registers the template commands and loads the list. Run once at start. */
export function installTemplates(): void {
  for (const t of WORD_TEMPLATES) registerCommand({ id: `template.word.${t.id}`, label: `New Word document: ${t.name}`, group: 'File', run: async () => void (await newFromWordTemplate(t.id)) })
  registerCommand({
    id: 'file.newFromTemplate',
    label: 'New from a template',
    run: () => {
      setPage('library')
      void refreshTemplates()
    }
  })
  registerCommand({ id: 'file.saveAsTemplate', label: 'Save as template', when: () => !!useDocs.getState().focused, run: saveAsTemplate })
  onFirstSave(async (docId, path) => {
    const template = waiting.get(docId)
    if (!template) return
    waiting.delete(docId)
    await window.press.templates.copyFiles(template, path).catch(() => 0)
  })
  void refreshTemplates()
}

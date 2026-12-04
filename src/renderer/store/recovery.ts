/**
 * Recovery, the renderer's half. While a document has unsaved changes, main is told its text shortly after each
 * pause in typing (and at least every 10 s while typing goes on), and writes a copy 30 s after the last edit
 * (src/main/recovery.ts). When the document is saved or closed, main is told to drop the copy.
 *
 * After Press stopped with unsaved changes, `useRecovery` holds what the last run left, and `openRecovered` puts a
 * copy's text in a tab marked as changed. Nothing is written to the file until the writer saves.
 */
import { create } from 'zustand'
import type { RecoveryItem } from '@shared/api'
import { parseTg } from '@shared/tg/parse'
import { currentText, info, newDocument, openDocument, replaceContent, session, useDocs } from './documents'
import { notify } from './notices'
import { setPage } from './pages'
import { openRecoveredWord, useWords, wordBytes, wordInfo, wordSession } from './words'

/** Quiet time after an edit before the text is sent, and the longest a stretch of typing goes unsent. */
export const SEND_AFTER_MS = 1000
export const SEND_AT_LEAST_EVERY_MS = 10_000

interface Track {
  off: () => void
  quiet: ReturnType<typeof setTimeout> | null
  cap: ReturnType<typeof setTimeout> | null
  editedAt: number
  dirty: boolean
}

const tracks = new Map<string, Track>()

function send(id: string): void {
  const t = tracks.get(id)
  if (!t) return
  if (t.quiet) clearTimeout(t.quiet)
  if (t.cap) clearTimeout(t.cap)
  t.quiet = t.cap = null
  const w = wordSession(id)
  if (w) {
    // A Word document's copy is the whole file, as Save would write it.
    const d = wordInfo(id)
    if (!d?.dirty) return
    let bytes: Uint8Array
    try {
      bytes = wordBytes(w)
    } catch {
      return
    }
    void window.press.recovery.dirty(id, { path: d.path, name: d.name, text: '', bytes, editedAt: t.editedAt }).catch(() => {})
    return
  }
  const d = info(id)
  const text = d?.dirty ? currentText(id) : null
  if (!d || text === null) return
  void window.press.recovery.dirty(id, { path: d.path, name: d.name, text, editedAt: t.editedAt }).catch(() => {})
}

function schedule(id: string): void {
  const t = tracks.get(id)
  if (!t) return
  t.editedAt = Date.now()
  if (t.quiet) clearTimeout(t.quiet)
  t.quiet = setTimeout(() => send(id), SEND_AFTER_MS)
  t.cap ??= setTimeout(() => send(id), SEND_AT_LEAST_EVERY_MS)
}

function follow(id: string): void {
  const s = session(id) ?? wordSession(id)
  if (!s || tracks.has(id)) return
  const onUpdate = (): void => schedule(id)
  s.editor.on('update', onUpdate)
  tracks.set(id, { off: () => s.editor.off('update', onUpdate), quiet: null, cap: null, editedAt: Date.now(), dirty: false })
}

function forget(id: string): void {
  const t = tracks.get(id)
  if (!t) return
  if (t.quiet) clearTimeout(t.quiet)
  if (t.cap) clearTimeout(t.cap)
  t.off()
  tracks.delete(id)
  void window.press.recovery.clean(id).catch(() => {})
}

/**
 * Reports every open document's unsaved text (a Word document's whole file) to main, and tells it when one is saved or
 * closed. Call once.
 */
export function installRecovery(): void {
  const sync = (): void => {
    const docs: { id: string; dirty: boolean }[] = [...useDocs.getState().docs, ...useWords.getState().docs]
    for (const d of docs) {
      follow(d.id)
      const t = tracks.get(d.id)
      if (!t) continue
      if (d.dirty && !t.dirty) schedule(d.id)
      if (!d.dirty && t.dirty) {
        // Saved, or undone back to the saved text: the copy is no longer needed.
        if (t.quiet) clearTimeout(t.quiet)
        if (t.cap) clearTimeout(t.cap)
        t.quiet = t.cap = null
        void window.press.recovery.clean(d.id).catch(() => {})
      }
      t.dirty = d.dirty
    }
    for (const id of [...tracks.keys()]) if (!docs.some((d) => d.id === id)) forget(id)
  }
  useDocs.subscribe(sync)
  useWords.subscribe(sync)
  sync()
}

// ---------------------------------------------------------------- what the last run left behind

export const useRecovery = create<{ items: RecoveryItem[] }>(() => ({ items: [] }))

/** Reads the copies the last run left. */
export async function refreshRecovery(): Promise<RecoveryItem[]> {
  let items: RecoveryItem[] = []
  try {
    items = await window.press.recovery.list()
  } catch {
    items = []
  }
  useRecovery.setState({ items })
  return items
}

/** Opens a left-over copy in a tab marked as changed: the file first when it still exists, then the copy's text over it. */
export async function openRecovered(item: RecoveryItem): Promise<void> {
  if (item.kind === 'word') {
    const ok = await openRecoveredWord(item)
    setPage('write')
    await refreshRecovery()
    if (ok) notify('ok', `${item.name} is back with the changes LeafWorks kept. It is marked as changed; save it when you are ready.`)
    return
  }
  let id: string | null
  let path = item.path
  if (path && (await window.press.files.exists(path))) {
    id = await openDocument(path)
  } else {
    if (path) notify('info', `${item.name} isn't where it was, so its recovered text opens as a new document. Save it to put it somewhere.`)
    path = null
    id = newDocument()
  }
  if (!id) return
  let taken: { text: string }
  try {
    taken = await window.press.recovery.take(item.id, id)
  } catch (e) {
    notify('error', `LeafWorks couldn't open the recovered text of ${item.name}: ${e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)}`)
    await refreshRecovery()
    return
  }
  replaceContent(id, parseTg(taken.text, path))
  if (path) void window.press.history.snapshot(path, taken.text, 'recovery').catch(() => {})
  setPage('write')
  await refreshRecovery()
  notify('ok', `${item.name} is back with the changes LeafWorks kept. It is marked as changed; save it when you are ready.`)
}

export async function discardRecovered(item: RecoveryItem): Promise<void> {
  await window.press.recovery.discard(item.id).catch(() => {})
  await refreshRecovery()
}

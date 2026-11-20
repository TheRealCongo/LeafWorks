// The Electron side of Review: the window's comment threads, the file at git HEAD, and the picker for Compare's second
// file. The window writes threads only, through the same SidecarStore as the agents and the Suggestions list, so a
// suggestion an agent wrote meanwhile is never undone. The logic is in review.ts and git.ts, which tests load without
// Electron.
import { BrowserWindow, dialog } from 'electron'
import { validateSidecar, type Suggestion, type Thread } from '@shared/review/sidecar'
import { requirePath } from './files'
import { gitHeadText } from './git'
import { handle } from './ipc'
import { takeTestPick } from './pdfIpc'
import type { SidecarStore } from './review'

export function registerReviewIpc(getWin: () => BrowserWindow | null, sidecars: SidecarStore): void {
  handle('press:review.read', async (docPath: string) => {
    const { threads, warnings } = await sidecars.review(requirePath(docPath))
    return { threads, warnings }
  })
  handle('press:review.writeThreads', async (docPath: string, threads: Thread[]): Promise<void> => {
    if (!Array.isArray(threads)) throw new Error('The comments were incomplete, so nothing was saved.')
    const clean = validateSidecar({ threads }).sidecar.threads
    await sidecars.update(requirePath(docPath), (s) => ({ ...s, threads: clean }))
  })
  handle('press:review.addSuggestions', (docPath: string, list: Suggestion[]): Promise<Suggestion[]> => sidecars.addSuggestions(requirePath(docPath), list))
  handle('press:review.gitHead', (docPath: string) => gitHeadText(requirePath(docPath)))
  // Compare's other side can be any .md file. A test run answers from the queue (kind 'doc') and never opens a dialog.
  handle('press:review.pickDoc', async (): Promise<string | null> => {
    if (process.env.PRESS_TEST === '1') return takeTestPick<string>('doc') ?? null
    const win = getWin() ?? BrowserWindow.getAllWindows()[0]
    const opts = { title: 'Compare with', filters: [{ name: 'TG Markdown', extensions: ['md'] }], properties: ['openFile' as const] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
  })
}

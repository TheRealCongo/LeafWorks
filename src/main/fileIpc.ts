// The Electron side of files, history, the watcher and the window's close and title: dialogs and IPC handlers. The
// logic is in files.ts, watch.ts, history.ts and docProtocol.ts, which tests load without Electron.
import { app, BrowserWindow, dialog, protocol, shell } from 'electron'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import { promises as fsp } from 'fs'
import path from 'path'
import type { FileChange, HistoryEntry } from '@shared/api'
import { createCloseGuard } from './closeGuard'
import type { CloseGuard } from './closeGuard'
import { registerDocProtocol, registerDocScheme as declareDocScheme } from './docProtocol'
import {
  SAVE_FILTERS,
  addToRecent,
  fileExists,
  figureStatus,
  importFigure,
  openFilters,
  readDocument,
  requirePath,
  saveDocument
} from './files'
import { currentWorkFolder } from './general'
import { appHistory } from './history'
import { RES_PRIVILEGES, RES_SCHEME, registerResProtocol } from './render/resProtocol'
import { handle } from './ipc'
import type { SettingsStore } from './settings'
import { styleDir, userStylesDir } from './userStyles'
import { Watcher } from './watch'

const guards = new WeakMap<BrowserWindow, CloseGuard>()

/** Holds back the window's close until the renderer says so (it asks about unsaved changes). Call once per window. */
export function guardClose(win: BrowserWindow): void {
  const guard = createCloseGuard(
    () => {
      if (win.isDestroyed() || win.webContents.isDestroyed()) return guard.allow(true)
      win.webContents.send('press:app.closeRequested')
    },
    () => {
      if (!win.isDestroyed()) win.close()
    }
  )
  guards.set(win, guard)
  win.on('close', (e) => guard.onClose(e))
}

/** Declares press-doc:// and press-res://. Run before the app is ready. */
export function registerDocScheme(): void {
  declareDocScheme(protocol, [{ scheme: RES_SCHEME, privileges: RES_PRIVILEGES }])
}

const renderDocs = new Map<string, number>()
const docKey = (p: string): string => p.replace(/\//g, '\\').toLowerCase()

/**
 * Lets press-doc:// serve the figures beside a document that is not open in a window, for as long as `fn` runs (an
 * agent export or page render of a file, the command line's export).
 */
export async function withDocAllowed<T>(docPath: string, fn: () => Promise<T>): Promise<T> {
  const key = docKey(docPath)
  renderDocs.set(key, (renderDocs.get(key) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    const n = (renderDocs.get(key) ?? 1) - 1
    if (n <= 0) renderDocs.delete(key)
    else renderDocs.set(key, n)
  }
}

/** Serves press-doc:// (figures beside an open document) and press-res:// (styles and fonts). Run once, after ready. */
export function registerRenderProtocols(isOpen: (docPath: string) => boolean = () => false): void {
  registerDocProtocol(protocol, (docPath) => isOpen(docPath) || renderDocs.has(docKey(docPath)))
  registerResProtocol(protocol, resourcesDir(), userStylesDir(app.getPath('userData')))
}

/** Press's resources folder: styles and fonts. Beside the app when installed, in the project when not. */
export function resourcesDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'resources') : path.join(app.getAppPath(), 'resources')
}

/** The folder of a style's files: the built-in style's in resources, or the user style's in `%APPDATA%\LeafWorks\styles`. */
export function styleFolder(id: string): string {
  return styleDir(id, resourcesDir(), app.getPath('userData'))
}

/**
 * Registers the handlers for `window.press.files`, `.history` and the app calls for the files given at start, the
 * title and closing, and serves press-doc://. Run once, after the app is ready. `getWin` is the main window.
 */
export function registerFileIpc(settings: SettingsStore, getWin: () => BrowserWindow | null): void {
  // History lives in the user-data folder, `%APPDATA%\LeafWorks`.
  const history = appHistory(app.getPath('userData'))
  const watcher = new Watcher((change: FileChange) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send('press:files.changed', change)
    }
  })
  app.on('will-quit', () => watcher.close())
  registerRenderProtocols((docPath) => watcher.isWatched(docPath))

  const parent = (): BrowserWindow | undefined => getWin() ?? BrowserWindow.getAllWindows()[0]

  // ---- app (the files Press is asked to open are handled in general.ts)
  handle('press:app.setTitle', (title: string) => {
    getWin()?.setTitle(String(title))
  })
  handle('press:app.allowClose', (ok: boolean) => {
    const win = getWin()
    if (win) guards.get(win)?.allow(ok === true)
  })

  // ---- dialogs
  handle('press:files.pickOpen', async (kind: 'doc' | 'pdf' | 'any'): Promise<string[] | null> => {
    const opts: OpenDialogOptions = {
      title: 'Open',
      filters: openFilters(kind === 'doc' || kind === 'pdf' ? kind : 'any'),
      properties: ['openFile', 'multiSelections']
    }
    const win = parent()
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths
  })
  handle('press:files.pickSave', async (suggestedPath: string): Promise<string | null> => {
    const suggested = String(suggestedPath ?? '')
    // A document that was never saved starts in the work folder.
    const folder = path.isAbsolute(suggested) ? '' : (await currentWorkFolder()).path
    if (folder) await fsp.mkdir(folder, { recursive: true }).catch(() => {})
    const opts: SaveDialogOptions = {
      title: 'Save as',
      defaultPath: path.isAbsolute(suggested) ? suggested : path.join(folder, suggested),
      filters: SAVE_FILTERS
    }
    const win = parent()
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    return r.canceled || !r.filePath ? null : r.filePath
  })

  // ---- files
  handle('press:files.read', async (file: string) => {
    const r = await readDocument(file)
    watcher.noteText(r.path, r.text)
    return r
  })
  handle('press:files.save', (file: string, text: string) =>
    watcher.writing(requirePath(file), text, () => saveDocument(file, text))
  )
  handle('press:files.exists', (file: string) => fileExists(file))
  handle('press:files.watch', (file: string) => watcher.watch(requirePath(file)))
  handle('press:files.unwatch', (file: string) => watcher.unwatch(requirePath(file)))
  handle('press:files.addRecent', async (file: string, kind: 'doc' | 'pdf') => {
    const recent = addToRecent((await settings.load()).recent, requirePath(file), kind, new Date().toISOString())
    return (await settings.save({ recent })).recent
  })
  handle('press:files.importFigure', (docPath: string, imagePath: string) => importFigure(docPath, imagePath))
  handle('press:files.figures', (docPath: string, paths: string[]) => {
    const doc = requirePath(docPath)
    return Object.fromEntries((Array.isArray(paths) ? paths : []).map((p) => [String(p), figureStatus(doc, String(p))]))
  })
  handle('press:files.showInFolder', (file: string) => {
    // Tests never open Explorer windows.
    if (process.env.PRESS_TEST === '1') return
    shell.showItemInFolder(requirePath(file))
  })

  // ---- history
  handle('press:history.list', (docPath: string) => history.list(requirePath(docPath)))
  handle('press:history.read', (docPath: string, file: string) => history.read(requirePath(docPath), String(file)))
  handle('press:history.snapshot', (docPath: string, text: string, reason: HistoryEntry['reason']) =>
    history.snapshot(requirePath(docPath), String(text), reason)
  )

}

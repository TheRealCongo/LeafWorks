import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import { promises as fsp } from 'fs'
import { join } from 'path'
import type { AppInfo, Settings } from '@shared/api'
import { safeFileName } from '@shared/fileNames'
import { writeAtomic } from './fsAtomic'
import type { SettingsStore } from './settings'

/** Registers `fn` as the handler for `window.press.<ns>.<fn>` (channel `press:<ns>.<fn>`). */
export function handle(channel: string, fn: (...args: never[]) => unknown): void {
  ipcMain.handle(channel, (_e, ...args: unknown[]) => fn(...(args as never[])))
}

const THEME_FILTERS = [{ name: 'LeafWorks theme', extensions: ['presstheme.json', 'json'] }]

function parentWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
}

export function registerIpc(settings: SettingsStore): void {
  handle(
    'press:app.info',
    (): AppInfo => {
      const test = process.env.PRESS_TEST === '1'
      return { version: app.getVersion(), platform: process.platform, test, showIntro: !test || process.env.PRESS_SHOW_WELCOME === '1' }
    }
  )

  handle('press:settings.get', () => settings.load())
  // The window's size and place are main's to record; the renderer can't overwrite them.
  handle('press:settings.set', (patch: Partial<Settings> | undefined) => {
    const { window: _window, ...rest } = patch ?? {}
    return settings.save(rest)
  })

  handle('press:theme.import', async (): Promise<string | null> => {
    const opts: OpenDialogOptions = { title: 'Import a theme', filters: THEME_FILTERS, properties: ['openFile'] }
    const win = parentWindow()
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    return fsp.readFile(r.filePaths[0], 'utf8')
  })

  handle('press:theme.export', async (suggestedName: string, text: string): Promise<string | null> => {
    const opts: SaveDialogOptions = {
      title: 'Export the theme',
      defaultPath: join(app.getPath('documents'), `${safeFileName(String(suggestedName), 'Theme')}.presstheme.json`),
      filters: THEME_FILTERS
    }
    const win = parentWindow()
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    await writeAtomic(r.filePath, String(text))
    return r.filePath
  })
}

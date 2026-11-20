// The Electron side of packages: the dialogs and IPC for Export › Package and Import. The zip work and the files are
// in packages.ts, which tests load without Electron. Test runs (PRESS_TEST=1) never open a native dialog: the save and
// open dialogs answer from the queue the test fills with `press:test.queuePick` ('save' and 'package').
import { app, BrowserWindow, dialog } from 'electron'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import path from 'path'
import type { PackageRequest, PackageResult } from '@shared/api'
import type { Imported, PackageInfo } from '@shared/packages'
import { requirePath } from './files'
import { currentWorkFolder } from './general'
import { handle } from './ipc'
import { importPackage, inspectPackage, writePackage } from './packages'
import { nextPick } from './pdfIpc'
import type { SidecarStore } from './review'

const isTest = (): boolean => process.env.PRESS_TEST === '1'
/** New packages are .leafworks; Import also takes .press packages made before the rename. */
const PACKAGE = { name: 'LeafWorks package', extensions: ['leafworks'] }
const ANY_PACKAGE = { name: 'LeafWorks package', extensions: ['leafworks', 'press'] }

/**
 * Where an imported package goes unless the person picks another folder: the work folder (BaseWorks' `DataFolder` in
 * LeafWorks.settings.json when BaseWorks installed LeafWorks, a test run's own folder in a test run, else
 * Documents\LeafWorks; src/main/workFolder.ts).
 */
const defaultParent = async (): Promise<string> => (await currentWorkFolder()).path
const parentOrDefault = async (parent: unknown): Promise<string> => (parent === undefined || parent === null || parent === '' ? defaultParent() : requirePath(parent))

export function registerPackagesIpc(getWin: () => BrowserWindow | null, sidecars: SidecarStore): void {
  const parent = (): BrowserWindow | undefined => getWin() ?? BrowserWindow.getAllWindows()[0]

  handle('press:packages.export', async (req: PackageRequest): Promise<PackageResult | null> => {
    const docPath = requirePath(req?.docPath)
    let out: string | null
    if (isTest()) out = nextPick<string>('save') ?? null
    else {
      const opts: SaveDialogOptions = {
        title: 'Export package',
        defaultPath: path.join(path.dirname(docPath), path.basename(docPath).replace(/\.md$/i, '') + '.leafworks'),
        filters: [PACKAGE]
      }
      const win = parent()
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      out = r.canceled || !r.filePath ? null : r.filePath
    }
    if (!out) return null
    return writePackage(
      {
        docPath,
        ...(typeof req.text === 'string' ? { text: req.text } : {}),
        leaveOutReview: req.leaveOutReview === true,
        createdBy: String(req.createdBy ?? ''),
        app: app.getVersion()
      },
      out
    )
  })

  handle('press:packages.pick', async (): Promise<string | null> => {
    if (isTest()) return nextPick<string>('package') ?? null
    const opts: OpenDialogOptions = { title: 'Import a package', filters: [ANY_PACKAGE], properties: ['openFile'] }
    const win = parent()
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]
  })

  handle('press:packages.inspect', async (file: string, folder?: string): Promise<PackageInfo> => inspectPackage(requirePath(file), await parentOrDefault(folder)))

  handle('press:packages.import', async (file: string, folder?: string): Promise<Imported> => importPackage(requirePath(file), await parentOrDefault(folder), sidecars))
}

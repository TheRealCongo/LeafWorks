// The Electron side of the work folder, the sample guide and the files Press is asked to open: IPC handlers for
// `window.press.app`. The logic is in workFolder.ts, sample.ts and openFiles.ts, which tests load without Electron.
import { app, shell } from 'electron'
import { promises as fsp } from 'fs'
import path from 'path'
import type { GeneralInfo } from '@shared/api'
import type { OpenRequest } from '@shared/openRequest'
import { handle } from './ipc'
import type { OpenInbox } from './openFiles'
import { copySampleGuide } from './sample'
import { readSuiteSettings } from './suite/suiteSettings'
import { resolveWorkFolder, type WorkFolder } from './workFolder'

/** Where Press keeps new documents, the sample guide and imported packages (the folder may not exist yet). */
export async function currentWorkFolder(): Promise<WorkFolder> {
  return resolveWorkFolder({ suite: await readSuiteSettings(), documents: app.getPath('documents'), userData: app.getPath('userData') })
}

/** The sample guide to copy from: resources/sample, beside the installed program or in the project. */
function sampleSource(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'resources', 'sample') : path.join(app.getAppPath(), 'resources', 'sample')
}

/** Registers `window.press.app.startFiles`, `.general`, `.openWorkFolder` and `.sampleGuide`. Run once, after the app is ready. */
export function registerGeneralIpc(inbox: OpenInbox): void {
  handle('press:app.startFiles', (): OpenRequest[] => inbox.take())

  handle('press:app.general', async (): Promise<GeneralInfo> => {
    const [folder, suite] = await Promise.all([currentWorkFolder(), readSuiteSettings()])
    return { workFolder: folder.path, workFolderSource: folder.source, suiteManaged: !!suite.SuitePath }
  })

  handle('press:app.openWorkFolder', async (): Promise<void> => {
    const folder = await currentWorkFolder()
    await fsp.mkdir(folder.path, { recursive: true })
    // Tests never open Explorer windows.
    if (process.env['PRESS_TEST'] === '1') return
    const problem = await shell.openPath(folder.path)
    if (problem) throw new Error(`LeafWorks couldn't open ${folder.path}. Open it from Explorer instead.`)
  })

  handle('press:app.sampleGuide', async (): Promise<string> => copySampleGuide(sampleSource(), (await currentWorkFolder()).path))
}

// Press's work folder: where new documents, the sample guide and imported packages go. Pure (no Electron), so tests
// load it. docs/spec/files.md, "BaseWorks' file".
import path from 'path'
import type { SuiteSettings } from './suite/suiteSettings'

export type WorkFolderSource = 'suite' | 'default' | 'test'

export interface WorkFolder {
  path: string
  /** `suite`: DataFolder from LeafWorks.settings.json. `default`: Documents\LeafWorks. `test`: a test run's own folder. */
  source: WorkFolderSource
}

export interface WorkFolderInput {
  suite: SuiteSettings
  /** The user's Documents folder. */
  documents: string
  /** Press's settings folder; a test run keeps its work folder inside it. */
  userData: string
  env?: NodeJS.ProcessEnv
}

/**
 * The work folder. A test run (PRESS_TEST=1) never uses the real Documents folder: it uses PRESS_WORK_FOLDER, else the
 * BaseWorks file's DataFolder, else a folder inside its own settings folder. Otherwise DataFolder, else
 * `Documents\LeafWorks`. A DataFolder that is not an absolute path is ignored.
 */
export function resolveWorkFolder(input: WorkFolderInput, p: Pick<typeof path, 'isAbsolute' | 'join'> = path): WorkFolder {
  const env = input.env ?? process.env
  const test = env['PRESS_TEST'] === '1'
  const forced = (env['PRESS_WORK_FOLDER'] ?? '').trim()
  if (test && forced && p.isAbsolute(forced)) return { path: forced, source: 'test' }
  const data = input.suite.DataFolder
  if (data && p.isAbsolute(data)) return { path: data, source: 'suite' }
  if (test) return { path: p.join(input.userData, 'work'), source: 'test' }
  return { path: p.join(input.documents, 'LeafWorks'), source: 'default' }
}

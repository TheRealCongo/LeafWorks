// One temp folder for a whole test run, shared by the unit and e2e runners as their global setup. Every temp folder a
// test makes (tmpDir, mkdtemp under os.tmpdir(), Playwright's artifacts, the app's own scratch files) lands inside it,
// because TEMP and TMP point at it for the run and the workers and launched apps inherit them. The returned teardown
// puts TEMP and TMP back and deletes the folder, so a run leaves nothing in the system temp folder.
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

export function tempRoot(prefix: string): () => Promise<void> {
  const was = { TEMP: process.env['TEMP'], TMP: process.env['TMP'] }
  const root = mkdtempSync(join(tmpdir(), prefix))
  process.env['TEMP'] = root
  process.env['TMP'] = root
  return async () => {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
    } catch {
      // A process that is still closing may hold a file; the folder's name lets a later clean-up find it.
    }
  }
}

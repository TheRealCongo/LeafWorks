// Ported from RoadWorks src/main/workspace/fsAtomic.ts (2.1.0).
import { promises as fsp } from 'fs'
import { dirname } from 'path'

export interface FsLike {
  writeFile: typeof fsp.writeFile
  rename: typeof fsp.rename
  rm: typeof fsp.rm
  readFile: typeof fsp.readFile
  mkdir: typeof fsp.mkdir
}

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RETRY_DELAYS = [50, 100, 200, 400, 800]

/**
 * Write `file` atomically: stage into `<file>.tmp`, then rename over the target.
 * Transient Windows rename failures (antivirus, file locks) are retried with
 * backoff. On failure the staging file is removed and the last error rethrown.
 */
export async function writeAtomic(
  file: string,
  data: string | Uint8Array,
  fs: FsLike = fsp,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<void> {
  await fs.mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  if (typeof data === 'string') await fs.writeFile(tmp, data, 'utf8')
  else await fs.writeFile(tmp, data)

  let lastError: unknown
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
    try {
      await fs.rename(tmp, file)
      return
    } catch (e) {
      lastError = e
      const code = (e as NodeJS.ErrnoException).code ?? ''
      if (!RETRY_CODES.has(code) || attempt === RETRY_DELAYS.length) break
      await sleep(RETRY_DELAYS[attempt])
    }
  }
  try {
    await fs.rm(tmp, { force: true })
  } catch {
    // best effort cleanup
  }
  throw lastError
}

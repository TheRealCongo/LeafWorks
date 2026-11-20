// The sample guide (resources/sample), copied into `<work folder>\Sample` when the user asks for it. Files that
// are already there are never replaced (the user may have edited them), and nothing outside Sample is touched.
import { promises as fsp } from 'fs'
import { join } from 'path'
import { writeAtomic } from './fsAtomic'

/** The guide's file name, in resources/sample and in Sample. */
export const SAMPLE_FILE = 'LeafWorks Sample Guide.md'

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file)
    return true
  } catch {
    return false
  }
}

async function copyMissing(from: string, to: string): Promise<boolean> {
  if (await exists(to)) return false
  await writeAtomic(to, await fsp.readFile(from))
  return true
}

/**
 * Copies the guide and its figures from `source` (resources/sample) into
 * `<workFolder>\Sample`, leaving what is already there. Returns the path of the guide.
 */
export async function copySampleGuide(source: string, workFolder: string): Promise<string> {
  const dest = join(workFolder, 'Sample')
  const guide = join(source, SAMPLE_FILE)
  if (!(await exists(guide))) {
    throw new Error("LeafWorks couldn't find its sample guide. Reinstall LeafWorks from BaseWorks, or open a document of your own.")
  }
  await copyMissing(guide, join(dest, SAMPLE_FILE))
  const figures = join(source, 'figures')
  const names = await fsp.readdir(figures).catch(() => [] as string[])
  for (const name of names) await copyMissing(join(figures, name), join(dest, 'figures', name))
  return join(dest, SAMPLE_FILE)
}

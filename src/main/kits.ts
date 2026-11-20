// The writing kits main keeps (docs/spec/kits.md): the shipped ones in <resources>/kits/<kit>/ and, in a test run
// only, the folder PRESS_KITS_DIR names. Without Electron, so tests load it.
//
//   kit.json, templates\<type>.md, examples\<name>.md, terms.json
import { promises as fsp } from 'fs'
import path from 'path'
import type { KitListing } from '@shared/api'
import { KitError, loadKit } from '@shared/kits'
import type { Kit } from '@shared/kits'

/** A kit file bigger than this is left out (a template or an example is a few kilobytes). */
const MAX_FILE_BYTES = 1024 * 1024
const MAX_FILES = 500

/** The folder PRESS_KITS_DIR names, only when Press runs as a test (PRESS_TEST=1). Else undefined. */
export function testKitsDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.PRESS_TEST === '1' && env.PRESS_KITS_DIR ? path.resolve(env.PRESS_KITS_DIR) : undefined
}

/** Every `.md` and `.json` file under a kit folder as text, by path relative to the folder (forward slashes). */
export async function readKitFolder(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  let count = 0
  async function walk(rel: string): Promise<void> {
    const entries = await fsp.readdir(path.join(dir, rel), { withFileTypes: true })
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.')) continue
      const relPath = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(relPath)
      else if (e.isFile() && /\.(md|json)$/i.test(e.name) && count < MAX_FILES) {
        const file = path.join(dir, ...relPath.split('/'))
        if ((await fsp.stat(file)).size > MAX_FILE_BYTES) continue
        files[relPath] = await fsp.readFile(file, 'utf8')
        count++
      }
    }
  }
  await walk('')
  return files
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fsp.stat(p)).isFile()
  } catch {
    return false
  }
}

/** The kit folders in `dir`: `dir` itself when it has a kit.json, else each folder inside it. A folder that isn't there gives none. */
async function kitFolders(dir: string): Promise<string[]> {
  if (await isFile(path.join(dir, 'kit.json'))) return [dir]
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => path.join(dir, e.name))
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

/**
 * Every kit that loads, from `<resources>/kits` and then from `extra`, and a message for each folder that doesn't. A
 * later kit with the same id replaces an earlier one, so a test can stand in for a shipped kit.
 */
export async function listKits(resources: string, extra?: string): Promise<KitListing> {
  const kits = new Map<string, Kit>()
  const problems: KitListing['problems'] = []
  for (const dir of [path.join(resources, 'kits'), ...(extra ? [extra] : [])]) {
    for (const folder of await kitFolders(dir)) {
      const name = path.basename(folder)
      try {
        const kit = loadKit(name, await readKitFolder(folder))
        kits.set(kit.id, kit)
      } catch (e) {
        problems.push({ folder: name, message: e instanceof KitError ? e.message : `Couldn't read the kit ${name}: ${(e as Error).message}. Check the folder and open the Library again.` })
      }
    }
  }
  return { kits: [...kits.values()], problems }
}

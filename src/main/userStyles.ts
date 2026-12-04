// The user's own styles (docs/spec/files.md, Styles): `%APPDATA%\LeafWorks\styles\<id>\`, each a folder like a built-in
// style's (style.json, print.css, screen.css, optional cover.html and fonts/). Built-in styles can't be edited;
// Duplicate copies one into that folder under a new id. Without Electron, so tests load it.
import { promises as fsp } from 'fs'
import path from 'path'
import type { StyleListing, StyleProblem, UserStyleEntry } from '@shared/api'
import { allStyles, isBuiltinStyle, setUserStyles, validateStyle, type StyleManifest } from '@shared/styles/manifest'

/** `%APPDATA%\LeafWorks\styles`. */
export function userStylesDir(userData: string): string {
  return path.join(userData, 'styles')
}

/** The folder that holds a style's files: `resources/styles/<id>` for a built-in style, the user's folder otherwise. */
export function styleDir(id: string, resources: string, userData: string): string {
  return isBuiltinStyle(id) ? path.join(resources, 'styles', id) : path.join(userStylesDir(userData), id)
}

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.access(p)
    return true
  } catch {
    return false
  }
}

/**
 * One style folder: its manifest, or why it can't be used. A folder is a style when its style.json is a
 * `press-style` manifest whose id is the folder's name and no built-in style's, and it has a print.css (the Pages
 * view and the PDF need one). Fields style.json leaves out or gets wrong come from Paper (validateStyle); what was
 * replaced goes to `warnings`.
 */
async function readStyleFolder(dir: string, folder: string, warnings: string[]): Promise<StyleManifest | string> {
  let raw: unknown
  try {
    raw = JSON.parse((await fsp.readFile(path.join(dir, 'style.json'), 'utf8')).replace(/^\uFEFF/, ''))
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === 'ENOENT'
    return missing ? 'There is no style.json in this folder.' : `style.json is not valid JSON (${e instanceof Error ? e.message : String(e)}).`
  }
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  if (r.format !== 'press-style') return 'style.json is not a LeafWorks style: its "format" must be "press-style".'
  if (r.version !== undefined && r.version !== 1) return `style.json is version ${String(r.version)}; this LeafWorks reads version 1.`
  if (r.id !== folder) return `The style's id ("${String(r.id)}") must be the folder's name ("${folder}").`
  if (isBuiltinStyle(folder)) return `"${folder}" is a built-in style's id, and built-in styles can't be replaced. Give this style another id and folder name.`
  const style = validateStyle(raw, warnings)
  if (style.id !== folder) return `The style id must be 2 to 40 of a-z, 0-9 and -; "${folder}" is not.`
  if (!(await exists(path.join(dir, 'print.css')))) return 'There is no print.css in this folder, so the style has no pages.'
  return style
}

/** Reads every folder in the user's styles folder. Never throws: a folder that can't be used is listed in `problems`. */
export async function readUserStyles(userData: string): Promise<StyleListing> {
  const folder = userStylesDir(userData)
  const user: UserStyleEntry[] = []
  const problems: StyleProblem[] = []
  let names: string[] = []
  try {
    names = (await fsp.readdir(folder, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return { user, problems, folder }
  }
  for (const name of names.sort()) {
    const dir = path.join(folder, name)
    const warnings: string[] = []
    const r = await readStyleFolder(dir, name, warnings)
    if (typeof r === 'string') problems.push({ folder: name, message: r })
    else {
      user.push({ style: r, dir })
      for (const w of warnings) problems.push({ folder: name, message: `style.json: ${w}` })
    }
  }
  user.sort((a, b) => a.style.name.localeCompare(b.style.name) || a.style.id.localeCompare(b.style.id))
  return { user, problems, folder }
}

/** Reads the user's styles and makes them the ones this process knows (setUserStyles). */
export async function loadUserStyles(userData: string): Promise<StyleListing> {
  const listing = await readUserStyles(userData)
  setUserStyles(listing.user.map((e) => e.style))
  return listing
}

/** The selectors a style's CSS uses for its own id (`[data-style='paper']`), moved to `to`. */
export function renameStyleSelectors(css: string, from: string, to: string): string {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.replace(new RegExp(`data-style=(['"]?)${esc}\\1(?=\\])`, 'g'), (_m, q: string) => `data-style=${q}${to}${q}`)
}

/** A free id and name for a copy of `style`: `<id>-copy`, `<id>-copy-2`... and "<name> copy", "<name> copy 2"... */
async function copyName(style: StyleManifest, folder: string): Promise<{ id: string; name: string }> {
  const taken = new Set(allStyles().map((s) => s.id))
  for (let n = 1; n < 1000; n++) {
    const suffix = n === 1 ? '-copy' : `-copy-${n}`
    const id = `${style.id.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`
    if (!taken.has(id) && !(await exists(path.join(folder, id)))) return { id, name: n === 1 ? `${style.name} copy` : `${style.name} copy ${n}` }
  }
  throw new Error(`Couldn't find a free name for a copy of ${style.name}.`)
}

/**
 * Duplicate (docs/spec/files.md, Styles): copies the style `id` (built in or the user's) into a new folder of the
 * user's styles folder under a new id, then reads the user's styles again. The copy's style.json is the manifest with
 * the new id and name; its CSS files have their `[data-style='<id>']` selectors moved to the new id. Nothing is left
 * behind when a step fails.
 */
export async function duplicateStyle(id: string, resources: string, userData: string): Promise<StyleManifest> {
  const from = allStyles().find((s) => s.id === id)
  if (!from) throw new Error(`There is no style "${id}" to duplicate.`)
  const folder = userStylesDir(userData)
  await fsp.mkdir(folder, { recursive: true })
  const { id: newId, name } = await copyName(from, folder)
  const src = styleDir(from.id, resources, userData)
  const dest = path.join(folder, newId)
  await fsp.mkdir(dest)
  try {
    const manifest: StyleManifest = { ...from, id: newId, name }
    await fsp.writeFile(path.join(dest, 'style.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    for (const file of ['print.css', 'screen.css', 'cover.html']) {
      let text: string
      try {
        text = await fsp.readFile(path.join(src, file), 'utf8')
      } catch {
        continue
      }
      await fsp.writeFile(path.join(dest, file), file.endsWith('.css') ? renameStyleSelectors(text, from.id, newId) : text, 'utf8')
    }
    if (await exists(path.join(src, 'fonts'))) await fsp.cp(path.join(src, 'fonts'), path.join(dest, 'fonts'), { recursive: true })
  } catch (e) {
    await fsp.rm(dest, { recursive: true, force: true })
    throw e
  }
  const listing = await loadUserStyles(userData)
  const made = listing.user.find((e) => e.style.id === newId)
  if (!made) throw new Error(`The copy of ${from.name} was made in ${dest}, but it can't be read back: ${listing.problems.find((p) => p.folder === newId)?.message ?? 'unknown problem'}`)
  return made.style
}

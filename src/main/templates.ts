// The templates main keeps: the built-in ones in resources/templates and
// the user's own in `%APPDATA%\LeafWorks\templates\`. Without Electron, so tests load it.
//
//   templates\<id>.md     the template: a document with a `template:` key and {{title}}, {{date}}, {{author}}
//   templates\<id>.png    its thumbnail (page 1)
//   templates\<id>\...    the figures the document uses, at the same relative paths
import { constants, promises as fsp } from 'fs'
import path from 'path'
import type { SaveTemplateRequest, SaveTemplateResult, TemplateEntry } from '@shared/api'
import { safeFileName } from '@shared/fileNames'
import { styleForDoc } from '@shared/styles/manifest'
import { BUILTIN_TEMPLATES, fillTemplate, longDate, makeTemplateText, templateInfo } from '@shared/templates'
import { parseTg } from '@shared/tg/parse'
import { writeAtomic } from './fsAtomic'

/** The thumbnails are this wide, in pixels. */
export const THUMB_WIDTH = 360

/** `%APPDATA%\LeafWorks\templates`. */
export function userTemplatesDir(userData: string): string {
  return path.join(userData, 'templates')
}

/** A template id is a plain file name stem: the name of the template made safe for Windows. */
export function templateId(name: string): string {
  return safeFileName(name, 'Template').replace(/\s+/g, ' ')
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id === safeFileName(id, '') && !/[\\/]/.test(id)
}

async function thumbOf(dir: string, id: string): Promise<string | null> {
  try {
    const file = path.join(dir, `${id}.png`)
    const st = await fsp.stat(file)
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return null
    return `data:image/png;base64,${(await fsp.readFile(file)).toString('base64')}`
  } catch {
    return null
  }
}

async function entriesIn(dir: string, kind: TemplateEntry['kind'], only?: readonly string[]): Promise<TemplateEntry[]> {
  let names: string[]
  try {
    names = (await fsp.readdir(dir)).filter((n) => /\.md$/i.test(n)).map((n) => n.replace(/\.md$/i, ''))
  } catch {
    return []
  }
  const out: TemplateEntry[] = []
  for (const id of names) {
    if (only && !only.includes(id)) continue
    if (!validId(id)) continue
    let text: string
    try {
      text = await fsp.readFile(path.join(dir, `${id}.md`), 'utf8')
    } catch {
      continue
    }
    const info = templateInfo(text)
    if (!info) continue
    let hasFiles = false
    try {
      hasFiles = (await fsp.stat(path.join(dir, id))).isDirectory()
    } catch {
      hasFiles = false
    }
    out.push({ id, kind, name: info.name, description: info.description, style: styleForDoc(parseTg(text)).name, thumb: await thumbOf(dir, id), hasFiles })
  }
  return out
}

/** Built-in templates in the Library's order, then the user's own by name. */
export async function listTemplates(resources: string, userData: string): Promise<TemplateEntry[]> {
  const built = await entriesIn(path.join(resources, 'templates'), 'builtin')
  built.sort((a, b) => BUILTIN_TEMPLATES.indexOf(a.id as never) - BUILTIN_TEMPLATES.indexOf(b.id as never) || a.name.localeCompare(b.name))
  const own = await entriesIn(userTemplatesDir(userData), 'user')
  own.sort((a, b) => a.name.localeCompare(b.name))
  return [...built, ...own]
}

/** The text of a template file. A plain-words error when it isn't there. */
export async function readTemplate(resources: string, userData: string, kind: TemplateEntry['kind'], id: string): Promise<string> {
  if (!validId(id)) throw new Error("Couldn't open that template: its name isn't valid. Pick one from the list.")
  const dir = kind === 'builtin' ? path.join(resources, 'templates') : userTemplatesDir(userData)
  try {
    return await fsp.readFile(path.join(dir, `${id}.md`), 'utf8')
  } catch {
    throw new Error(`Couldn't open the template ${id}: its file isn't there any more. Pick another one from the list.`)
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fsp.stat(p)
    return true
  } catch {
    return false
  }
}

/** The relative figure paths a template's text uses, safe ones only (no drive, no `..`). */
function figurePaths(text: string): string[] {
  const out = new Set<string>()
  for (const b of parseTg(text).blocks) {
    if (b.type !== 'figure') continue
    const rel = b.path.replace(/\\/g, '/')
    if (!rel || rel.startsWith('/') || /^[a-z]:/i.test(rel) || /^[a-z][a-z0-9+.-]*:\/\//i.test(rel)) continue
    if (rel.split('/').some((s) => s === '..' || s === '.' || s === '')) continue
    out.add(rel)
  }
  return [...out]
}

/**
 * File > Save as template: `req.text` (the document) becomes `<id>.md` with the template key and placeholders, its
 * figures are copied beside it (from the folder of `req.docPath`), and `render` makes the thumbnail from the text
 * with the placeholders filled. A template of that name that exists is kept unless `req.replace` says to replace it.
 */
export async function saveUserTemplate(
  userData: string,
  req: SaveTemplateRequest,
  render: (filledText: string, docPath: string | null) => Promise<Buffer>
): Promise<SaveTemplateResult> {
  const name = String(req.name ?? '').replace(/\s+/g, ' ').trim()
  if (!name) throw new Error("Couldn't save the template: it needs a name. Type one and save again.")
  const id = templateId(name)
  const dir = userTemplatesDir(userData)
  const file = path.join(dir, `${id}.md`)
  if (!req.replace && (await exists(file))) return { ok: false, exists: true, id }

  const text = makeTemplateText(String(req.text ?? ''), { name, description: String(req.description ?? '') })
  await writeAtomic(file, text)

  // Figures: replaced along with the template, so a smaller template doesn't keep the old ones.
  const assets = path.join(dir, id)
  await fsp.rm(assets, { recursive: true, force: true })
  let figures = 0
  if (req.docPath && path.isAbsolute(req.docPath)) {
    for (const rel of figurePaths(text)) {
      const from = path.join(path.dirname(req.docPath), ...rel.split('/'))
      const to = path.join(assets, ...rel.split('/'))
      try {
        await fsp.mkdir(path.dirname(to), { recursive: true })
        await fsp.copyFile(from, to)
        figures++
      } catch {
        // a figure that isn't there is a preflight matter in the document, not a reason to lose the template
      }
    }
  }

  try {
    const filled = fillTemplate(text, { title: name, date: longDate(new Date()), author: String(req.author ?? '') })
    await writeAtomic(path.join(dir, `${id}.png`), await render(filled, req.docPath && path.isAbsolute(req.docPath) ? req.docPath : null))
  } catch {
    await fsp.rm(path.join(dir, `${id}.png`), { force: true }) // no thumbnail is better than an old one
  }
  return { ok: true, id, figures }
}

/**
 * Copies the figures of a user template next to a document made from it, once it has a folder (its first save).
 * Files already there are kept. Returns how many were copied.
 */
export async function copyTemplateFiles(userData: string, id: string, docPath: string): Promise<number> {
  if (!validId(id) || !path.isAbsolute(docPath)) return 0
  const from = path.join(userTemplatesDir(userData), id)
  const to = path.dirname(docPath)
  let copied = 0
  async function walk(rel: string): Promise<void> {
    let entries
    try {
      entries = await fsp.readdir(path.join(from, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const r = path.join(rel, e.name)
      if (e.isDirectory()) await walk(r)
      else if (e.isFile()) {
        try {
          await fsp.mkdir(path.dirname(path.join(to, r)), { recursive: true })
          await fsp.copyFile(path.join(from, r), path.join(to, r), constants.COPYFILE_EXCL)
          copied++
        } catch {
          // already there, or not writable: the document keeps working
        }
      }
    }
  }
  await walk('')
  return copied
}

// create_document: a new .md from a built-in template or from a writing-kit type (docs/spec/agent-tools.md). Without
// Electron, so tests load it. It never overwrites a file.
import { promises as fsp } from 'fs'
import path from 'path'
import type { Kit } from '@shared/kits'
import { kitDocument } from '@shared/agent/kitDocs'
import { TEMPLATES, templateText, type TemplateId } from '@shared/agent/templates'
import { writeAtomic } from '../fsAtomic'

export interface CreateDocumentEnv {
  /** The folder a relative path starts from: the focused document's, or null. */
  base: string | null
  kits: readonly Kit[]
  /** The name for a document's author when `meta.author` gives none. */
  author: string
  now: Date
  platform?: NodeJS.Platform
}

export interface CreatedDocument {
  ok: true
  path: string
  /** The kit parts left as `[question]` placeholders; 0 for a built-in template or a copy of an example. */
  unanswered: number
}

/** Makes the document the call describes and returns where it is. Throws one plain sentence when the call can't be done. */
export async function createDocument(a: Record<string, unknown>, env: CreateDocumentEnv): Promise<CreatedDocument> {
  const p = String(a.path)
  const full = path.isAbsolute(p) ? p : env.base ? path.resolve(env.base, p) : null
  if (!full) throw new Error(`"${p}" is a relative path and no saved document is focused to start from. Give the full path.`)
  if (!/\.md$/i.test(full)) throw new Error("A document's path ends in .md.")
  const exists = await fsp.access(full).then(() => true, () => false)
  if (exists) throw new Error(`${full} already exists. create_document never overwrites; pick another path.`)

  const template = String(a.template)
  const title = String(a.title)
  const meta = (a.meta ?? {}) as Record<string, string>
  let text: string
  let unanswered = 0
  if ((TEMPLATES as readonly string[]).includes(template)) {
    if (a.answers !== undefined || a.example !== undefined) {
      throw new Error(`answers and example are for kit types such as example/tg; the template ${template} takes only a title and meta.`)
    }
    text = templateText(template as TemplateId, title, meta, env.now, (env.platform ?? process.platform) === 'win32' ? '\r\n' : '\n')
  } else {
    const doc = kitDocument(env.kits, template, {
      title,
      meta,
      ...(a.answers !== undefined ? { answers: a.answers as Record<string, string | string[]> } : {}),
      ...(a.example !== undefined ? { example: String(a.example) } : {}),
      today: env.now,
      author: env.author
    })
    text = doc.text
    unanswered = doc.unanswered
  }
  await writeAtomic(full, text)
  return { ok: true, path: full, unanswered }
}

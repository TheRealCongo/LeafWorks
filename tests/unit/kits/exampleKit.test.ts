// The example kit's content (resources/kits/example): every type has a template, parts and examples that agree with each other,
// and a document made from the template with plain sample answers passes preflight with no errors. Until the kit
// engine (src/shared/kits) exists in this tree the filling here is simple text replacement; it follows
// docs/spec/kits.md, Making the document.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { renumberOp } from '@shared/ops/docOps'
import { preflightSource } from '@shared/preflight/source'
import { fillTemplate, parseTemplateKey, templateInfo } from '@shared/templates'
import { BUILTIN_STYLES } from '@shared/styles/manifest'

const KIT_DIR = join(__dirname, '../../../resources/kits/example')
const read = (rel: string): string => readFileSync(join(KIT_DIR, rel), 'utf8').replace(/\r\n/g, '\n')

interface Part {
  id: string
  question: string
  help?: string
  kind: 'line' | 'text' | 'paragraphs' | 'pick'
  number?: 'tg' | 'list' | 'none'
  list?: string
  optional?: boolean
  example?: { file: string; heading: string }
}
interface KitType { id: string; label: string; group: string; template: string; examples: string[]; parts: Part[] }
interface Kit { id: string; unit: { name: string; short: string }; lists: Record<string, string[]>; types: KitType[] }

const kit = JSON.parse(read('kit.json')) as Kit
const GROUPS: Record<string, string> = { tg: 'Doctrine', qg: 'Doctrine', sop: 'Doctrine', drill: 'Doctrine', mfr: 'Memo', opord: 'S3', warno: 'S3', storyboard: 'S3' }
/** The style each type's template names, and why it is the one (see the report). */
const STYLES: Record<string, string> = { tg: 'training-guide', qg: 'training-guide', drill: 'training-guide', sop: 'memo', mfr: 'memo', storyboard: 'paper', opord: 'opord', warno: 'opord' }
const GENERAL = new Set(['title', 'date', 'author', 'unit.name', 'unit.short'])

const placeholders = (text: string): string[] => [...text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1])
const frontMatter = (text: string): Record<string, string> => {
  const m = /^---\n([\s\S]*?)\n---/.exec(text)
  const out: Record<string, string> = {}
  for (const line of (m?.[1] ?? '').split('\n')) {
    const c = line.indexOf(':')
    if (c > 0) out[line.slice(0, c).trim()] = line.slice(c + 1).trim()
  }
  return out
}

// ---------------------------------------------------------------- filling a template with sample answers

/** A plain sample answer for a part; a title, a heading or a name reads as a name, the rest as a sentence. */
function sample(p: Part, n = 3): string | string[] {
  if (p.kind === 'pick') return kit.lists[p.list!][0]
  if (p.kind === 'paragraphs') return Array.from({ length: n }, (_v, k) => `Sample item ${k + 1} for ${p.id}.`)
  if (p.id === 'subject') return 'sample subject'
  if (p.id === 'title' || p.id.endsWith('_title')) return 'Sample Subject'
  if (p.id === 'signature') return 'NAME | RANK, EXCO | Title'
  return p.kind === 'text' ? `Sample text for ${p.id}.` : `Sample line for ${p.id}.`
}

function expand(p: Part, items: string[]): string {
  const label = p.number === 'tg' ? (k: number): string => `1-${k + 1}. ` : p.number === 'list' ? (k: number): string => `${k + 1}. ` : (): string => ''
  return items.map((t, k) => label(k) + t).join('\n\n')
}

/**
 * The document the template makes from the answers: a `paragraphs` placeholder (alone on its line) becomes one
 * paragraph per item, an empty optional part takes its line out, and the TG renumbering sets the labels.
 */
function fill(t: KitType, answers: Record<string, string | string[]> = {}): string {
  const get = (p: Part): string | string[] => (p.id in answers ? answers[p.id] : sample(p))
  const byId = new Map(t.parts.map((p) => [p.id, p]))
  const out: string[] = []
  for (const line of read(t.template).split('\n')) {
    const ids = placeholders(line).filter((id) => byId.has(id) && id !== 'title')
    let text = line.replace(/\{\{\s*unit\.name\s*\}\}/g, kit.unit.name).replace(/\{\{\s*unit\.short\s*\}\}/g, kit.unit.short)
    if (!ids.length) {
      out.push(text)
      continue
    }
    const empty = ids.some((id) => {
      const a = get(byId.get(id)!)
      return Array.isArray(a) ? a.length === 0 : a === ''
    })
    if (empty && ids.every((id) => byId.get(id)!.optional)) continue
    for (const id of ids) {
      const p = byId.get(id)!
      const a = get(p)
      if (p.kind === 'paragraphs') {
        if (line.trim() !== `{{${id}}}`) throw new Error(`${t.id}: the ${id} placeholder must stand alone on its line`)
        text = expand(p, a as string[])
      } else text = text.replace(new RegExp(`\\{\\{\\s*${id}\\s*\\}\\}`, 'g'), () => a as string)
    }
    out.push(text)
  }
  const title = get(byId.get('title')!) as string
  const filled = fillTemplate(out.join('\n'), { title, date: '19 October 2026', author: 'Sample Author' })
  return serializeTg(renumberOp(parseTg(filled)).doc)
}

/** The same, with the parts in `blank` left unanswered: each leaves its question in square brackets. */
function fillBlank(t: KitType, blank: string[]): string {
  const answers: Record<string, string | string[]> = {}
  for (const id of blank) {
    const p = t.parts.find((x) => x.id === id)!
    answers[id] = p.kind === 'paragraphs' ? [`[${p.question}]`] : `[${p.question}]`
  }
  return fill(t, answers)
}

// ---------------------------------------------------------------- the kit

describe('the example kit', () => {
  it('names the unit once and has the eight types in their groups', () => {
    expect(kit.id).toBe('example')
    expect(kit.unit).toEqual({ name: '1st Example Company', short: 'EXCO' })
    expect(kit.types.map((t) => t.id)).toEqual(['tg', 'qg', 'sop', 'drill', 'mfr', 'opord', 'warno', 'storyboard'])
    for (const t of kit.types) expect(t.group).toBe(GROUPS[t.id])
    expect(new Set(kit.types.map((t) => t.label)).size).toBe(8)
  })

  it('has pick-lists of plain, unique strings', () => {
    expect(Object.keys(kit.lists)).toEqual(expect.arrayContaining(['roles', 'equipment']))
    for (const [name, list] of Object.entries(kit.lists)) {
      expect(list.length, name).toBeGreaterThan(1)
      expect(new Set(list).size, name).toBe(list.length)
      for (const s of list) expect(s.trim() && !/[\n[\]]/.test(s), `${name}: ${s}`).toBe(true)
    }
  })

  for (const t of kit.types) {
    describe(`type ${t.id}`, () => {
      const template = read(t.template)
      const meta = frontMatter(template)

      it('has parts with a plain question, a help text and a valid kind', () => {
        expect(t.parts.length).toBeGreaterThan(4)
        expect(new Set(t.parts.map((p) => p.id)).size).toBe(t.parts.length)
        for (const p of t.parts) {
          expect(p.id, p.id).toMatch(/^[a-z][a-z0-9_]*$/)
          // An unanswered part leaves [<question>] in the text, which the kit checks recognise by its shape.
          expect(p.question, p.id).toMatch(/^[A-Z][^[\]\n]+[?.]$/)
          expect(p.question.split(/\s+/).length, p.id).toBeGreaterThanOrEqual(3)
          expect(p.help?.trim(), `${p.id} has no help`).toBeTruthy()
          expect(['line', 'text', 'paragraphs', 'pick']).toContain(p.kind)
          if (p.kind === 'pick') expect(kit.lists[p.list!], `${p.id}: list ${p.list}`).toBeDefined()
          else expect(p.list, p.id).toBeUndefined()
          if (p.kind === 'paragraphs') expect(['tg', 'list', 'none'], p.id).toContain(p.number)
          else expect(p.number, p.id).toBeUndefined()
        }
      })

      it('points its examples and part examples at real headings of real files', () => {
        for (const f of t.examples) expect(existsSync(join(KIT_DIR, f)), f).toBe(true)
        for (const p of t.parts.filter((x) => x.example)) {
          const file = p.example!.file
          expect(existsSync(join(KIT_DIR, file)), `${p.id}: ${file}`).toBe(true)
          const headings = read(file).split('\n').filter((l) => /^#{1,3} /.test(l)).map((l) => l.replace(/^#+ /, '').trim())
          expect(headings, `${p.id}: ${p.example!.heading} in ${file}`).toContain(p.example!.heading)
        }
      })

      it('has a template whose placeholders match its parts exactly', () => {
        const names = placeholders(template)
        const ids = new Set(t.parts.map((p) => p.id))
        for (const n of names) expect(GENERAL.has(n) || ids.has(n), `{{${n}}} is neither general nor a part`).toBe(true)
        for (const id of ids) expect(names, `part ${id} is not in the template`).toContain(id)
        expect(meta.kit).toBe(`example/${t.id}`)
        expect(meta.release).toBe('unit')
        expect(meta.style).toBe(STYLES[t.id])
        expect(BUILTIN_STYLES.map((s) => s.id)).toContain(meta.style)
        expect(templateInfo(template)?.name, 'template: key').toBeTruthy()
        expect(parseTemplateKey(meta.template)?.description).toBeTruthy()
        for (const key of ['title', 'date', 'author']) expect(meta[key], key).toBeDefined()
        for (const p of t.parts.filter((x) => x.kind === 'paragraphs')) {
          const lines = template.split('\n').filter((l) => l.includes(`{{${p.id}}}`))
          expect(lines, `${p.id} stands alone on its line`).toEqual([`{{${p.id}}}`])
        }
      })

      it('keeps the unit name in kit.json: the template says {{unit.name}} and {{unit.short}}', () => {
        expect(template).not.toMatch(/1st Example Company|\bEXCO\b/)
      })

      it('makes a document with no errors from sample answers', () => {
        const text = fill(t)
        expect(text).not.toMatch(/\{\{/)
        const doc = parseTg(text)
        const r = preflightSource(doc)
        expect(r.issues.filter((i) => i.severity === 'error').map((i) => `${i.code}: ${i.message}`)).toEqual([])
        expect(r.issues.filter((i) => i.code.startsWith('kit-'))).toEqual([])
        expect(text).toContain(`kit: example/${t.id}`)
        expect(text).toContain(kit.unit.name)
        expect(text).not.toMatch(/^template:/m)
      })

      it('makes the same with a single paragraph per list and with the optional parts empty', () => {
        const answers: Record<string, string | string[]> = {}
        for (const p of t.parts) {
          if (p.optional) answers[p.id] = p.kind === 'paragraphs' ? [] : ''
          else if (p.kind === 'paragraphs') answers[p.id] = (sample(p, 1) as string[])
        }
        const r = preflightSource(parseTg(fill(t, answers)))
        expect(r.issues.filter((i) => i.severity === 'error').map((i) => `${i.code}: ${i.message}`)).toEqual([])
      })

      it('lists every unanswered required part as an error', () => {
        const required = t.parts.filter((p) => !p.optional)
        const text = fillBlank(t, required.map((p) => p.id))
        const unanswered = preflightSource(parseTg(text)).issues.filter((i) => i.code === 'kit-unanswered' && i.severity === 'error')
        // In the text the question is quoted in its brackets; on the cover the message names the field ("still asks").
        const quoted = new Set(unanswered.map((i) => /"\[(.*)\]"|still asks "(.*)":/.exec(i.message)?.slice(1).find(Boolean)))
        for (const p of required) expect(quoted, `part ${p.id} left no error`).toContain(p.question)
      })

      it('fails a document with a part left out', () => {
        for (const p of t.parts.filter((x) => !x.optional)) {
          const r = preflightSource(parseTg(fillBlank(t, [p.id])))
          expect(r.errors, `${p.id} unanswered`).toBeGreaterThan(0)
        }
      })
    })
  }
})

describe('the example documents', () => {
  it('start with a one-line source note in an HTML comment, after the front matter', () => {
    const used = new Set(kit.types.flatMap((t) => t.examples))
    expect(used.size).toBe(8)
    for (const f of used) {
      const body = read(f).replace(/^---\n[\s\S]*?\n---\n\n/, '')
      expect(body.split('\n')[0], f).toMatch(/^<!-- Source: .+ -->$/)
      expect(parseTg(read(f)).meta.length, `${f} has front matter`).toBeGreaterThan(3)
    }
  })

  it('are one per type, each saying it is made up', () => {
    for (const t of kit.types) {
      expect(t.examples, t.id).toHaveLength(1)
      expect(read(t.examples[0]), t.id).toContain('<!-- Source: A made-up example for the example kit.')
    }
  })
})

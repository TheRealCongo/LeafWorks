// Loads a writing kit and checks it against docs/spec/kits.md. Pure: main reads the folder into a `KitFiles` map
// (src/main/kits.ts). A kit that breaks a rule is refused with a message that names the file and the field.

import { lf, placeholderPattern, placeholdersIn, sectionUnder } from './text'
import { KitError, NUMBER_MODES, PART_KINDS } from './types'
import type { Kit, KitFiles, KitPart, KitProblem, KitType, NumberMode, PartExample, PartKind } from './types'

/** Ids (of the kit, a type, a part) are plain words: they end up in `{{placeholders}}` and in the `kit:` key. */
const ID = /^[A-Za-z][A-Za-z0-9_-]*$/

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
function show(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v)
  if (v === undefined) return 'missing'
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'a list'
  return typeof v === 'object' ? 'an object' : String(v)
}

/** What the checks share: the problems found so far and the kit's files. */
interface Ctx {
  files: KitFiles
  problems: KitProblem[]
  add(file: string, field: string, message: string): void
  /** A path inside the kit folder that exists there; adds a problem (in kit.json at `field`) when it doesn't. */
  checkPath(value: unknown, field: string): value is string
}

function context(files: KitFiles): Ctx {
  const problems: KitProblem[] = []
  const add = (file: string, field: string, message: string): void => void problems.push({ file, field, message })
  return {
    files,
    problems,
    add,
    checkPath(value, field): value is string {
      if (!isText(value)) {
        add('kit.json', field, `must be the path of a file in the kit folder, but it is ${show(value)}`)
        return false
      }
      if (/^[A-Za-z]:|^[\\/]|\\/.test(value) || value.split('/').some((s) => s === '' || s === '.' || s === '..')) {
        add('kit.json', field, `must be a path inside the kit folder written with forward slashes (like templates/tg.md), but it is ${show(value)}`)
        return false
      }
      if (files[value] === undefined) {
        add('kit.json', field, `names ${show(value)}, which isn't in the kit folder`)
        return false
      }
      return true
    }
  }
}

/** Checks a kit's files. `kit` is null when there is any problem. */
export function checkKit(files: KitFiles): { kit: Kit | null; problems: KitProblem[] } {
  const ctx = context(files)
  const { problems, add } = ctx
  const refuse = (): { kit: null; problems: KitProblem[] } => ({ kit: null, problems })

  const raw = files['kit.json']
  if (raw === undefined) {
    add('kit.json', 'the file', "isn't in the kit folder. A kit needs a kit.json")
    return refuse()
  }
  let json: unknown
  try {
    json = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (e) {
    add('kit.json', 'the file', `isn't valid JSON (${(e as Error).message})`)
    return refuse()
  }
  if (!isObject(json)) {
    add('kit.json', 'the file', 'must hold one JSON object with id, unit, lists and types')
    return refuse()
  }

  const id = json.id
  if (typeof id !== 'string' || !ID.test(id)) add('kit.json', 'id', `must be one word of letters, digits, - and _ that starts with a letter (like example), but it is ${show(id)}`)

  let unitName = ''
  let unitShort = ''
  if (!isObject(json.unit)) add('kit.json', 'unit', 'must be an object with name and short (like 1st Example Company and EXCO)')
  else {
    if (isText(json.unit.name)) unitName = json.unit.name.trim()
    else add('kit.json', 'unit.name', `must be the unit's name, but it is ${show(json.unit.name)}`)
    if (isText(json.unit.short)) unitShort = json.unit.short.trim()
    else add('kit.json', 'unit.short', `must be the unit's short name, but it is ${show(json.unit.short)}`)
  }

  const lists: Record<string, string[]> = {}
  let listsBroken = false
  if (json.lists !== undefined) {
    if (!isObject(json.lists)) {
      add('kit.json', 'lists', 'must be an object that maps each list name to a list of values')
      listsBroken = true // a part that picks from a list isn't reported as well
    } else {
      for (const [name, values] of Object.entries(json.lists)) {
        if (!Array.isArray(values) || !values.every(isText)) {
          add('kit.json', `lists.${name}`, 'must be a list of values, each a piece of text')
          lists[name] = [] // the list exists, so a part that picks from it isn't reported as well
        } else lists[name] = values.map((v) => (v as string).trim())
      }
    }
  }

  const types: KitType[] = []
  const rawTypes: unknown[] = Array.isArray(json.types) ? json.types : []
  if (rawTypes.length === 0) add('kit.json', 'types', 'must list at least one document type')
  rawTypes.forEach((t, ti) => {
    const type = checkType(ctx, t, ti, rawTypes, listsBroken ? null : lists)
    if (type) types.push(type)
  })

  if (problems.length) return refuse()
  return { kit: { id: id as string, unit: { name: unitName, short: unitShort }, lists, types, files: { ...files } }, problems }
}

function checkType(ctx: Ctx, t: unknown, ti: number, siblings: unknown[], lists: Record<string, string[]> | null): KitType | null {
  const { add } = ctx
  const start = ctx.problems.length
  const at = `types[${ti}]`
  if (!isObject(t)) {
    add('kit.json', at, 'must be an object with id, label, group, template, examples and parts')
    return null
  }
  const typeId = typeof t.id === 'string' && ID.test(t.id) ? t.id : null
  if (!typeId) add('kit.json', `${at}.id`, `must be one word of letters, digits, - and _ that starts with a letter (like tg), but it is ${show(t.id)}`)
  else if (siblings.slice(0, ti).some((o) => isObject(o) && o.id === typeId)) add('kit.json', `${at}.id`, `${show(typeId)} is used by an earlier type; each type needs its own id`)
  const where = typeId ? ` (type "${typeId}")` : ''
  if (!isText(t.label)) add('kit.json', `${at}.label`, `must be the name people pick, like Training Guide, but it is ${show(t.label)}${where}`)
  if (!isText(t.group)) add('kit.json', `${at}.group`, `must say where the type is listed (Doctrine, S3 or Memo), but it is ${show(t.group)}${where}`)
  const template = ctx.checkPath(t.template, `${at}.template`) ? t.template : null

  const examples: string[] = []
  if (t.examples !== undefined) {
    if (!Array.isArray(t.examples)) add('kit.json', `${at}.examples`, `must be a list of paths of finished documents${where}`)
    else t.examples.forEach((e, ei) => void (ctx.checkPath(e, `${at}.examples[${ei}]`) && examples.push(e)))
  }

  const parts: KitPart[] = []
  if (!Array.isArray(t.parts) || t.parts.length === 0) add('kit.json', `${at}.parts`, `must list at least one part (a question)${where}`)
  else {
    const raw = t.parts as unknown[]
    raw.forEach((p, pi) => {
      const part = checkPart(ctx, p, `${at}.parts[${pi}]`, typeId, raw, pi, lists)
      if (part) parts.push(part)
    })
  }

  if (ctx.problems.length > start || !typeId || !template) return null
  checkTemplate(ctx, template, ctx.files[template], typeId, parts)
  if (ctx.problems.length > start) return null
  return { id: typeId, label: (t.label as string).trim(), group: (t.group as string).trim(), template, examples, parts }
}

/** One part. Null when it has a problem (each is added to the list). */
function checkPart(ctx: Ctx, p: unknown, at: string, typeId: string | null, siblings: unknown[], index: number, lists: Record<string, string[]> | null): KitPart | null {
  const start = ctx.problems.length
  const add = (field: string, message: string): void => ctx.add('kit.json', field, message)
  if (!isObject(p)) {
    add(at, 'must be an object with id, question and kind')
    return null
  }
  const partId = typeof p.id === 'string' && ID.test(p.id) ? p.id : null
  const where = ` (${typeId ? `type "${typeId}", ` : ''}${partId ? `part "${partId}"` : `part ${index + 1}`})`
  if (!partId) add(`${at}.id`, `must be one word of letters, digits, - and _ that starts with a letter (like purpose), but it is ${show(p.id)}${where}`)
  else if (siblings.slice(0, index).some((o) => isObject(o) && o.id === partId)) add(`${at}.id`, `${show(partId)} is used by an earlier part of the same type; each part needs its own id${where}`)

  if (!isText(p.question)) add(`${at}.question`, `must be the question the member answers, but it is ${show(p.question)}${where}`)
  else if (/[\r\n]/.test(p.question)) add(`${at}.question`, `must be one line, because it stands in the document as [question] until it is answered${where}`)
  if (p.help !== undefined && typeof p.help !== 'string') add(`${at}.help`, `must be text, but it is ${show(p.help)}${where}`)
  if (p.optional !== undefined && typeof p.optional !== 'boolean') add(`${at}.optional`, `must be true or false, but it is ${show(p.optional)}${where}`)

  const kind = (PART_KINDS as readonly unknown[]).includes(p.kind) ? (p.kind as PartKind) : null
  if (!kind) add(`${at}.kind`, `must be one of ${PART_KINDS.join(', ')}, but it is ${show(p.kind)}${where}`)

  let number: NumberMode | undefined
  if (p.number !== undefined) {
    if (kind && kind !== 'paragraphs') add(`${at}.number`, `only goes with kind "paragraphs"${where}`)
    else if (!(NUMBER_MODES as readonly unknown[]).includes(p.number)) add(`${at}.number`, `must be one of ${NUMBER_MODES.join(', ')}, but it is ${show(p.number)}${where}`)
    else number = p.number as NumberMode
  }

  let list: string | undefined
  if (kind === 'pick') {
    if (!isText(p.list)) add(`${at}.list`, `kind "pick" needs the name of a list from "lists", but it is ${show(p.list)}${where}`)
    else if (lists && !Object.prototype.hasOwnProperty.call(lists, p.list)) add(`${at}.list`, `names the list ${show(p.list)}, which isn't in "lists"${where}`)
    else list = p.list
  } else if (p.list !== undefined && kind) add(`${at}.list`, `only goes with kind "pick"${where}`)

  let example: PartExample | undefined
  if (p.example !== undefined) {
    const e = p.example
    if (!isObject(e)) add(`${at}.example`, `must be an object with file and heading${where}`)
    else {
      const fileOk = ctx.checkPath(e.file, `${at}.example.file`)
      const headingOk = isText(e.heading)
      if (!headingOk) add(`${at}.example.heading`, `must be the heading to show, like Purpose, but it is ${show(e.heading)}${where}`)
      if (fileOk && headingOk) {
        const section = sectionUnder(ctx.files[e.file as string], e.heading as string)
        const what = `heading ${show(e.heading)}`
        if (section === null) ctx.add(e.file as string, what, `isn't a heading in this file, so the example of ${where.trim()} can't be shown (named in kit.json, ${at}.example.heading)`)
        else if (!section.trim()) ctx.add(e.file as string, what, `has no text under it, so the example of ${where.trim()} would be empty (named in kit.json, ${at}.example.heading)`)
        else example = { file: e.file as string, heading: (e.heading as string).trim() }
      }
    }
  }

  if (ctx.problems.length > start || !partId || !kind) return null
  return {
    id: partId,
    question: (p.question as string).trim(),
    ...(typeof p.help === 'string' && p.help.trim() ? { help: p.help.trim() } : {}),
    kind,
    ...(kind === 'paragraphs' ? { number: number ?? 'none' } : {}),
    ...(list ? { list } : {}),
    ...(example ? { example } : {}),
    optional: p.optional === true
  }
}

/** The placeholders of a template: each one is known, each part is used, and a `paragraphs` placeholder stands alone. */
function checkTemplate(ctx: Ctx, file: string, text: string, typeId: string, parts: KitPart[]): void {
  const known = new Set(['title', 'date', 'author', 'unit.name', 'unit.short', ...parts.map((p) => p.id)])
  const used = placeholdersIn(text)
  for (const name of used) {
    if (!known.has(name)) ctx.add(file, `{{${name}}}`, `isn't a placeholder this kit knows. Use title, date, author, unit.name, unit.short or the id of a part of the type "${typeId}"`)
  }
  for (const part of parts) {
    if (!used.includes(part.id)) ctx.add(file, `{{${part.id}}}`, `is missing from the template, so the answer to "${part.question}" would go nowhere`)
  }
  const stacked = new Set(parts.filter((p) => p.kind === 'paragraphs').map((p) => p.id))
  for (const line of lf(text).split('\n')) {
    for (const m of line.matchAll(placeholderPattern())) {
      if (stacked.has(m[1]) && !new RegExp(`^\\{\\{\\s*${m[1]}\\s*\\}\\}$`).test(line.trim())) ctx.add(file, `{{${m[1]}}}`, 'is a paragraphs part, so its placeholder must stand alone on its line')
    }
  }
}

/** The kit in `files`, or a KitError whose message names the file and the field of the first problem. `folder` is the kit folder's name. */
export function loadKit(folder: string, files: KitFiles): Kit {
  const { kit, problems } = checkKit(files)
  if (!kit) throw new KitError(folder, problems)
  return kit
}

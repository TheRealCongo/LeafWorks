// Writing-kit documents for create_document and get_context (docs/spec/agent-tools.md, "create_document"). A kit type is
// named `<kit id>/<type id>` (example/tg). Pure: the loaded kits go in, the document text or the context list comes out.
import { assemble, exampleName, startFrom } from '../kits'
import type { Answers, Kit, KitPart, KitType, PartKind } from '../kits'
import { frontMatter, longDate } from '../templates'
import { TEMPLATES } from './templates'
import type { ToolDef } from './tools'

/** A kit type as an agent names it. */
export interface KitTemplate {
  /** `example/tg`. */
  id: string
  kit: Kit
  type: KitType
}

/** Every type of every kit, in the kits' order. */
export function kitTemplates(kits: readonly Kit[]): KitTemplate[] {
  return kits.flatMap((kit) => kit.types.map((type) => ({ id: `${kit.id}/${type.id}`, kit, type })))
}

/** The ids create_document takes besides the built-in templates. */
export function kitTemplateIds(kits: readonly Kit[]): string[] {
  return kitTemplates(kits).map((t) => t.id)
}

/** What get_context lists for a kit type: enough to choose a type and answer its parts, no help text and no example bodies. */
export interface KitTemplateInfo {
  template: string
  label: string
  group: string
  parts: { id: string; kind: PartKind; question: string; optional?: true }[]
  /** The names `example` takes. */
  examples: string[]
}

export function kitContext(kits: readonly Kit[]): KitTemplateInfo[] {
  return kitTemplates(kits).map(({ id, type }) => ({
    template: id,
    label: type.label,
    group: type.group,
    parts: type.parts.map((p) => ({ id: p.id, kind: p.kind, question: p.question, ...(p.optional ? { optional: true as const } : {}) })),
    examples: type.examples.map(exampleName)
  }))
}

const oneLine = (s: string): string => s.replace(/[\r\n]+/g, ' ').trim()
const quoted = (ids: readonly string[]): string => ids.map((i) => `"${i}"`).join(', ')

/**
 * create_document with the choices for `template` filled in from the kits that are loaded: the built-in templates and
 * every kit type. tools.ts can't list them (a kit can change), so the host checks a call against this copy.
 */
export function withKitTemplates(def: ToolDef, kits: readonly Kit[]): ToolDef {
  const props = def.inputSchema.properties as Record<string, Record<string, unknown>>
  return {
    ...def,
    inputSchema: { ...def.inputSchema, properties: { ...props, template: { ...props.template, enum: [...TEMPLATES, ...kitTemplateIds(kits)] } } }
  }
}

/** A front-matter key an agent may set: one word, so a value can't add lines or break the block. */
const META_KEY = /^[A-Za-z][A-Za-z0-9_-]*$/

/** The front matter with each key set to its value: a line that has the key is replaced, else the key is added at the end. */
function withMeta(text: string, meta: Record<string, string>): string {
  for (const [key, raw] of Object.entries(meta)) {
    if (!META_KEY.test(key)) throw new Error(`The front-matter key "${key}" in meta must be one word of letters, digits, - and _.`)
    const fm = frontMatter(text)
    if (!fm) return text
    const value = oneLine(raw)
    const line = value ? `${key}: ${value}` : `${key}:`
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const head = text.slice(fm.start, fm.end)
    const pieces = head.split(/(\r?\n)/) // line, break, line, break, ...
    let found = false
    for (let i = 0; i < pieces.length; i += 2) {
      if (new RegExp(`^${key}[ \\t]*:`).test(pieces[i])) {
        pieces[i] = found ? '' : line
        if (found) pieces[i + 1] = ''
        found = true
      }
    }
    const next = found ? pieces.join('') : head + (head && !/\n$/.test(head) ? eol : '') + line + eol
    text = text.slice(0, fm.start) + next + text.slice(fm.end)
  }
  return text
}

/** Whether an answer says anything: some text, or for a `paragraphs` part at least one item that isn't empty. */
function given(part: KitPart, answer: string | string[] | undefined): boolean {
  if (part.kind === 'paragraphs') return (Array.isArray(answer) ? answer : typeof answer === 'string' ? [answer] : []).some((s) => oneLine(String(s)) !== '')
  return typeof answer === 'string' && answer.trim() !== ''
}

export interface KitDocumentInput {
  title: string
  meta?: Record<string, string>
  answers?: Answers
  /** The name of one of the type's finished examples (`EXCO TG 1 Reporting Contact`). */
  example?: string
  today: Date
  /** The name for `{{author}}`; `meta.author` wins. */
  author: string
}

export interface KitDocument {
  text: string
  /** The required parts left without an answer; each is `[<question>]` in the text. 0 for a copy of an example. */
  unanswered: number
}

/** The document text for kit type `template` (`example/tg`). Throws a plain sentence when the type, an answer or the example is wrong. */
export function kitDocument(kits: readonly Kit[], template: string, input: KitDocumentInput): KitDocument {
  const found = kitTemplates(kits).find((t) => t.id === template)
  if (!found) throw new Error(`"${template}" is not a template. get_context lists them; a kit type looks like ${kitTemplateIds(kits)[0] ?? 'example/tg'}.`)
  const { kit, type } = found
  const meta = input.meta ?? {}
  const answers = input.answers ?? {}
  const answerIds = Object.keys(answers)

  if (input.example !== undefined) {
    if (answerIds.length) throw new Error('Give example or answers, not both: an example is a finished document to start from, and answers fill the template.')
    const names = type.examples.map(exampleName)
    const want = input.example.replace(/\.md$/i, '').trim()
    const file = type.examples.find((f) => exampleName(f) === want)
    if (!file) {
      throw new Error(
        names.length
          ? `"${input.example}" is not one of the examples of ${template}. They are: ${quoted(names)}.`
          : `${template} has no examples. Leave example out, or give answers.`
      )
    }
    return { text: withMeta(startFrom(kit, type.id, file), meta), unanswered: 0 }
  }

  const ids = type.parts.map((p) => p.id)
  const unknown = answerIds.filter((id) => !ids.includes(id))
  if (unknown.length) throw new Error(`${template} has no part ${quoted(unknown)}. Its parts are: ${quoted(ids)}.`)
  for (const part of type.parts) {
    if (Array.isArray(answers[part.id]) && part.kind !== 'paragraphs') {
      throw new Error(`The part "${part.id}" of ${template} takes text, not a list; only a paragraphs part takes a list.`)
    }
  }

  // The title the call gives is the answer to the type's `title` part unless answers has its own.
  const filled: Answers = { ...answers }
  if (ids.includes('title') && !given(type.parts.find((p) => p.id === 'title')!, answers.title)) filled.title = oneLine(input.title)
  const unanswered = type.parts.filter((p) => !p.optional && !given(p, filled[p.id])).length

  const values = { title: oneLine(input.title), date: meta.date ? oneLine(meta.date) : longDate(input.today), author: meta.author ? oneLine(meta.author) : input.author }
  return { text: withMeta(assemble(kit, type.id, filled, values), meta), unanswered }
}

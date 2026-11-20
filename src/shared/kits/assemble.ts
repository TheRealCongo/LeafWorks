// Making a document from a kit (docs/spec/kits.md, "Making the document"), showing a part's example, and Start from.
// Pure: the template, the answers and the values go in, the document text comes out.

import { dropKeyLine, frontMatter } from '../templates'
import type { TemplateValues } from '../templates'
import { renumber } from '../tg/numbering'
import { parseTg } from '../tg/parse'
import { rewriteRefs } from '../tg/refs'
import { serializeTg } from '../tg/serialize'
import { lf, oneLine, placeholderPattern, sectionUnder, styleOf, withKitKey, withStyleDefault, withUnitRelease, withoutSourceNote } from './text'
import type { Answers, Kit, KitPart, KitType } from './types'

/** The type with this id. A plain-words error when the kit has none. */
export function typeOf(kit: Kit, typeId: string): KitType {
  const type = kit.types.find((t) => t.id === typeId)
  if (!type) throw new Error(`The kit ${kit.id} has no document type ${typeId}. Pick one from the list.`)
  return type
}

/** What a placeholder becomes. */
type Resolved =
  | { kind: 'text'; value: string }
  | { kind: 'items'; items: string[] }
  /** An optional part with no answer: the placeholder's line goes. */
  | { kind: 'drop' }

const LABEL = /^(?:[PI]|\d+|[A-Z])-\d+\.\s+/
const LIST_NUMBER = /^\d+[.)]\s+/

/** The items of a `paragraphs` answer: one line each, empty ones left out. */
function itemsOf(answer: string | string[] | undefined): string[] {
  const list = Array.isArray(answer) ? answer : typeof answer === 'string' ? [answer] : []
  return list.map((s) => oneLine(String(s))).filter(Boolean)
}

function resolveParts(type: KitType, answers: Answers): Map<string, Resolved> {
  const out = new Map<string, Resolved>()
  for (const part of type.parts) {
    const answer = answers[part.id]
    let filled: Resolved | null
    if (part.kind === 'paragraphs') {
      const items = itemsOf(answer)
      filled = items.length ? { kind: 'items', items } : null
    } else {
      const s = typeof answer === 'string' ? (part.kind === 'text' ? lf(answer).trim() : oneLine(answer)) : ''
      filled = s ? { kind: 'text', value: s } : null
    }
    out.set(part.id, filled ?? (part.optional ? { kind: 'drop' } : { kind: 'text', value: `[${part.question}]` }))
  }
  return out
}

/** One item of a `paragraphs` part, numbered as the part says. `tg` items get a label that renumbering then corrects. */
function numbered(part: KitPart, item: string, k: number): string {
  switch (part.number ?? 'none') {
    case 'tg':
      return `0-${k}. ${item.replace(LABEL, '')}`
    case 'list':
      return `${k}. ${item.replace(LIST_NUMBER, '')}`
    default:
      return item
  }
}

/**
 * The document text for a document type, from the member's answers:
 * 1. every `{{placeholder}}` is filled in one pass (a value is never expanded again): title, date and author from
 *    `values` (a part with that id takes them over), `unit.name` and `unit.short` from the kit, and the answers. An
 *    unanswered required part leaves `[<question>]`; an unanswered `optional` part removes its line;
 * 2. a `paragraphs` placeholder, alone on its line, becomes one paragraph per item, numbered `tg` (TG labels, set by
 *    the TG renumbering), as a `list` (1., 2., 3.) or not at all;
 * 3. `kit: <kit id>/<type id>` is set in the front matter, and the `template:` key is dropped.
 * The template's line endings, byte-order mark and final newline are kept.
 */
export function assemble(kit: Kit, typeId: string, answers: Answers, values: TemplateValues): string {
  const type = typeOf(kit, typeId)
  const raw = kit.files[type.template]
  if (raw === undefined) throw new Error(`The template ${type.template} of ${type.label} isn't in the kit ${kit.id}. Fix the kit and open the Library again.`)
  const bom = raw.charCodeAt(0) === 0xfeff ? '\uFEFF' : ''
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const trailing = /\n$/.test(raw)

  let text = lf(raw.slice(bom.length))
  const head0 = frontMatter(text)
  if (head0) text = text.slice(0, head0.start) + dropKeyLine(text.slice(head0.start, head0.end)) + text.slice(head0.end)
  const head = frontMatter(text)
  // The lines before the closing `---` of the front matter: a value there is one line.
  const frontLines = head ? text.slice(0, head.end).split('\n').length - 1 : 0

  const resolved = new Map<string, Resolved>([
    ['title', { kind: 'text', value: oneLine(values.title) }],
    ['date', { kind: 'text', value: oneLine(values.date) }],
    ['author', { kind: 'text', value: oneLine(values.author) }],
    ['unit.name', { kind: 'text', value: oneLine(kit.unit.name) }],
    ['unit.short', { kind: 'text', value: oneLine(kit.unit.short) }],
    ...resolveParts(type, answers)
  ])
  const parts = new Map(type.parts.map((p) => [p.id, p]))

  const valueOf = (match: string, name: string, inFront: boolean): string => {
    const r = resolved.get(name)
    if (!r || r.kind === 'drop') return match
    const s = r.kind === 'items' ? r.items.join(' ') : r.value
    return inFront ? oneLine(s) : s
  }

  const lines = text.split('\n')
  const out: string[] = []
  let labeled = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const names = [...line.matchAll(placeholderPattern())].map((m) => m[1])
    if (!names.length) {
      out.push(line)
      continue
    }
    // An optional part with nothing in it: its line goes, and one of the blank lines around it with it.
    if (names.some((n) => resolved.get(n)?.kind === 'drop')) {
      if ((out.length === 0 || out[out.length - 1] === '') && lines[i + 1] === '') i++
      continue
    }
    const alone = /^\s*\{\{\s*([A-Za-z][A-Za-z0-9_.-]*)\s*\}\}\s*$/.exec(line)
    const r = alone ? resolved.get(alone[1]) : undefined
    const part = alone ? parts.get(alone[1]) : undefined
    if (alone && r?.kind === 'items' && part && i >= frontLines) {
      if (part.number === 'tg') labeled = true
      r.items.forEach((item, k) => {
        if (k > 0) out.push('')
        out.push(numbered(part, item, k + 1))
      })
      continue
    }
    out.push(line.replace(placeholderPattern(), (m, name: string) => valueOf(m, name, i < frontLines)))
  }

  let result = out.join('\n').replace(/\n+$/, '') + (trailing ? '\n' : '')
  const filled = frontMatter(result)
  // An empty value leaves `author: ` behind: keep the front matter free of trailing spaces.
  if (filled) result = result.slice(0, filled.start) + result.slice(filled.start, filled.end).replace(/[ \t]+(?=\n|$)/g, '') + result.slice(filled.end)
  result = withKitKey(result, `${kit.id}/${type.id}`)
  if (eol === '\r\n') result = result.replace(/\n/g, '\r\n')
  if (labeled) result = renumberText(result)
  return bom + result
}

/** The TG renumbering run on a text: chapters, labeled paragraphs, section numerals and captions are set from the structure. */
function renumberText(text: string): string {
  const r = renumber(parseTg(text), { numbering: 'tg' })
  return serializeTg(rewriteRefs(r.doc, r.map).doc)
}

/** The example of a part: the text under its heading in its file. Null when the part has no example, or the file or the heading isn't there. */
export function exampleSection(kit: Kit, part: KitPart): string | null {
  if (!part.example) return null
  const file = kit.files[part.example.file]
  return file === undefined ? null : sectionUnder(file, part.example.heading)
}

/** An example's name for a list: the file name without its folder and `.md`. */
export function exampleName(path: string): string {
  return (path.split('/').pop() ?? path).replace(/\.md$/i, '')
}

/**
 * A copy of one of the type's finished example documents, with `kit: <kit id>/<type id>` set so the document is
 * checked like one made through the form, and `release: unit` and the style of the type's template added when the
 * example names none (the finished examples carry neither). The one-line source note above the front matter is left
 * out of the copy.
 */
export function startFrom(kit: Kit, typeId: string, file: string): string {
  const type = typeOf(kit, typeId)
  if (!type.examples.includes(file)) throw new Error(`${exampleName(file)} isn't one of the examples of ${type.label}. Pick one from the list.`)
  const text = kit.files[file]
  if (text === undefined) throw new Error(`The example ${exampleName(file)} isn't in the kit ${kit.id}. Fix the kit and open the Library again.`)
  const copy = withUnitRelease(withKitKey(withoutSourceNote(text), `${kit.id}/${type.id}`))
  const style = styleOf(kit.files[type.template] ?? '')
  return style ? withStyleDefault(copy, style) : copy
}

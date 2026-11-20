// Templates: TG Markdown files with placeholders. Press ships six in
// resources/templates/<id>.md and keeps the user's own in %APPDATA%\LeafWorks\templates\. Pure: main reads the
// files, the interface and the agent tool `create_document` call these functions.
//
// A template is a document whose front matter has one extra key,
//
//   template: <name> | <one-line description>
//
// and whose text may contain {{title}}, {{date}} and {{author}}. Making a document from a template fills the
// placeholders and drops the `template` key; nothing else changes.

import { getMeta } from './tg/model'
import { parseTg } from './tg/parse'

/** The built-in template ids, in the order the Library shows them. */
export const BUILTIN_TEMPLATES = ['guide', 'sop', 'opord', 'minutes', 'memo', 'mod-readme'] as const
export type BuiltinTemplateId = (typeof BUILTIN_TEMPLATES)[number]

/** The front-matter key that marks a file as a template. */
export const TEMPLATE_KEY = 'template'

export interface TemplateInfo {
  /** The name before the first `|` of the key's value. */
  name: string
  /** The text after it; empty when the value has no `|`. */
  description: string
}

/** What fills the placeholders. */
export interface TemplateValues {
  title: string
  /** As written in the document, such as "14 October 2026". */
  date: string
  author: string
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** `18 October 2026`, the way the guides write dates (the user guide fixture's date key). Uses the local calendar day. */
export function longDate(d: Date): string {
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

/**
 * A date written as `longDate` writes it, from an ISO date or time (`2026-10-18` or `2026-10-18T19:30:00Z`). The
 * day in the text is kept as it is, so the document shows the day the sender meant whatever the time zone. Any
 * other text that `Date` can read is read as local time; text that can't be read gives null.
 */
export function longDateFrom(text: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(text.trim())
  if (iso) {
    const month = Number(iso[2])
    const day = Number(iso[3])
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return `${day} ${MONTHS[month - 1]} ${iso[1]}`
  }
  const d = new Date(text)
  return Number.isNaN(d.getTime()) ? null : longDate(d)
}

/** The front matter's lines and where they sit in `text`; null when the text has no front matter. */
export function frontMatter(text: string): { start: number; end: number; lines: string[] } | null {
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const m = /^---[ \t]*\r?\n/.exec(text.slice(bom))
  if (!m) return null
  const start = bom + m[0].length
  const close = /^---[ \t]*(?:\r?\n|$)/m
  const rest = text.slice(start)
  const c = close.exec(rest)
  if (!c) return null
  return { start, end: start + c.index, lines: rest.slice(0, c.index).split(/\r?\n/) }
}

/** The `template:` value of a file's front matter, or undefined. */
function keyValue(text: string): string | undefined {
  const fm = frontMatter(text)
  if (!fm) return undefined
  for (const line of fm.lines) {
    const m = /^template[ \t]*:(.*)$/.exec(line)
    if (m) return m[1].trim()
  }
  return undefined
}

/** `Minutes | Meeting minutes with ...` -> its name and description. A value with no name gives null. */
export function parseTemplateKey(value: string | undefined): TemplateInfo | null {
  if (value === undefined) return null
  const bar = value.indexOf('|')
  const name = (bar < 0 ? value : value.slice(0, bar)).trim()
  if (!name) return null
  return { name, description: bar < 0 ? '' : value.slice(bar + 1).trim() }
}

/** The name and description a template file declares, or null when it is not a template. */
export function templateInfo(text: string): TemplateInfo | null {
  return parseTemplateKey(keyValue(text))
}

/** The style id a template's front matter names (`style:`), or null; the style is otherwise chosen as for any document. */
export function templateStyleId(text: string): string | null {
  const v = getMeta(parseTg(text), 'style')
  return v && v.trim() ? v.trim() : null
}

/** A value on one line: line breaks become spaces, because front-matter values are one line. */
function oneLine(s: string): string {
  return s.replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

/**
 * The document text a template makes: `{{title}}`, `{{date}}` and `{{author}}` replaced in one pass (a value is
 * never expanded again, and `{{ title }}` with spaces counts too), and the `template:` line dropped from the front
 * matter. Line endings and everything else stay as they are. Unknown `{{names}}` stay as written.
 */
export function fillTemplate(text: string, values: TemplateValues): string {
  const fm = frontMatter(text)
  const out = fm ? text.slice(0, fm.start) + dropKeyLine(text.slice(fm.start, fm.end)) + text.slice(fm.end) : text
  const map: Record<string, string> = { title: oneLine(values.title), date: oneLine(values.date), author: oneLine(values.author) }
  const filled = out.replace(/\{\{\s*(title|date|author)\s*\}\}/g, (_m, name: 'title' | 'date' | 'author') => map[name])
  // An empty value leaves `author: ` behind: keep the front matter free of trailing spaces.
  const head = frontMatter(filled)
  return head ? filled.slice(0, head.start) + filled.slice(head.start, head.end).replace(/[ \t]+(?=\r?\n|$)/g, '') + filled.slice(head.end) : filled
}

/** The front matter's lines with the `template:` line and its line break removed. */
export function dropKeyLine(head: string): string {
  const pieces = head.split(/(\r?\n)/) // line, break, line, break, ...
  const out: string[] = []
  for (let i = 0; i < pieces.length; i += 2) {
    if (/^template[ \t]*:/.test(pieces[i])) continue
    out.push(pieces[i])
    if (i + 1 < pieces.length) out.push(pieces[i + 1])
  }
  return out.join('')
}

/**
 * A document's text turned into template text: the `title`, `date` and `author` values it has become the
 * placeholders, and the `template:` key is set (added after the other keys, or replaced). A document with no
 * front matter gets one. Used by File > Save as template; `name` and `description` are one line each.
 */
export function makeTemplateText(text: string, info: TemplateInfo): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const value = `${oneLine(info.name)}${info.description.trim() ? ` | ${oneLine(info.description)}` : ''}`
  const keyLine = `${TEMPLATE_KEY}: ${value}`
  const fm = frontMatter(text)
  if (!fm) return `---${eol}title: {{title}}${eol}date: {{date}}${eol}author: {{author}}${eol}${keyLine}${eol}---${eol}${eol}${text.replace(/^\uFEFF/, '')}`
  const lines = fm.lines.filter((l) => !/^template[ \t]*:/.test(l))
  // lines ends with '' when the block ended with a line break (the usual case).
  const tail = lines.length && lines[lines.length - 1] === '' ? lines.pop() !== undefined : false
  const next = lines.map((l) => l.replace(/^(title|date|author)([ \t]*):.*$/, (_m, k: string) => `${k}: {{${k}}}`))
  next.push(keyLine)
  return text.slice(0, fm.start) + next.join(eol) + (tail ? eol : '') + text.slice(fm.end)
}

/** True when the text declares itself a template. */
export function isTemplate(text: string): boolean {
  return templateInfo(text) !== null
}

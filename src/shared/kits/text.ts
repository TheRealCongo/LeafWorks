// Small text helpers shared by loading and assembling a kit: placeholders, example sections, the source note on an
// example, and the `kit:` front-matter key.

import { frontMatter } from '../templates'

/** `{{name}}` (spaces inside the braces allowed). Names are letters, digits, `_`, `-` and `.` (`unit.name`). */
export function placeholderPattern(): RegExp {
  return /\{\{\s*([A-Za-z][A-Za-z0-9_.-]*)\s*\}\}/g
}

/** The placeholder names a text uses, in order of first use. */
export function placeholdersIn(text: string): string[] {
  const seen: string[] = []
  for (const m of text.matchAll(placeholderPattern())) if (!seen.includes(m[1])) seen.push(m[1])
  return seen
}

/** Line breaks as `\n`. */
export function lf(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/** A value on one line: line breaks become single spaces. */
export function oneLine(s: string): string {
  return s.replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

/**
 * An example file starts with a one-line source note in an HTML comment. The note sits above the front matter, which
 * a TG document can't have, so a copy of the example drops it. Text that doesn't start that way is returned as it is.
 */
export function withoutSourceNote(text: string): string {
  const m = /^(\uFEFF?)[ \t]*<!--.*?-->[ \t]*\r?\n(?:[ \t]*\r?\n)*(?=---[ \t]*\r?\n)/.exec(text)
  return m ? m[1] + text.slice(m[0].length) : text
}

/** `kit: <ref>` set in the front matter (replacing a `kit:` line, or added after the other keys); a document with none gets one. */
export function withKitKey(text: string, ref: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const line = `kit: ${ref}`
  const fm = frontMatter(text)
  if (!fm) {
    const bom = text.charCodeAt(0) === 0xfeff ? '\uFEFF' : ''
    return `${bom}---${eol}${line}${eol}---${eol}${eol}${text.slice(bom.length)}`
  }
  const head = text.slice(fm.start, fm.end)
  const pieces = head.split(/(\r?\n)/) // line, break, line, break, ...
  let found = false
  for (let i = 0; i < pieces.length; i += 2) {
    if (/^kit[ \t]*:/.test(pieces[i])) {
      if (!found) pieces[i] = line
      else {
        pieces[i] = ''
        pieces[i + 1] = ''
      }
      found = true
    }
  }
  const next = found ? pieces.join('') : head + (head && !/\n$/.test(head) ? eol : '') + line + eol
  return text.slice(0, fm.start) + next + text.slice(fm.end)
}

const HEADING_PREFIX = /^(?:Chapter\s+\d+|Appendix\s+[A-Z]|Section\s+[IVXLCDM]+)\s+-\s+/i

function headingKey(s: string): string {
  return s.replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** The text of a document below its front matter (and the source note above it), with `\n` line breaks. */
function bodyOf(text: string): string {
  const t = withoutSourceNote(text)
  const fm = frontMatter(t)
  const body = fm ? t.slice(fm.end).replace(/^---[ \t]*(?:\r?\n|$)/, '') : t
  return lf(body.replace(/^\uFEFF/, ''))
}

/**
 * The text under a heading in a TG document, without the heading line: down to the next heading of the same or a
 * higher level, so lower headings and their text are part of it. A heading matches by its text, ignoring case and
 * `**`, with or without the `Chapter 1 - `, `Section I - ` or `Appendix A - ` it starts with in TG. The first match
 * counts. Null when no heading matches. A `<!-- header: ... -->` line right under the heading, and leading and
 * trailing blank lines, are left out; the line breaks are `\n`.
 */
export function sectionUnder(text: string, heading: string): string | null {
  const want = headingKey(heading)
  if (!want) return null
  const lines = bodyOf(text).split('\n')
  let fenced = false
  let from = -1
  let level = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (/^\x60{3}/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const m = /^(#{1,6})[ \t]+(.*?)[ \t]*$/.exec(line)
    if (!m) continue
    if (from >= 0) {
      if (m[1].length <= level) return trimBlank(lines.slice(from, i))
      continue
    }
    if (headingKey(m[2]) === want || headingKey(m[2].replace(HEADING_PREFIX, '')) === want) {
      from = i + 1
      level = m[1].length
    }
  }
  return from >= 0 ? trimBlank(lines.slice(from)) : null
}

function trimBlank(lines: string[]): string {
  // The header comment belongs to the heading above it (`<!-- header: A Few Words -->`), not to the text under it.
  if (lines.length && /^<!--\s*header\s*:.*-->$/.test(lines[0].trim())) lines = lines.slice(1)
  let a = 0
  let b = lines.length
  while (a < b && !lines[a].trim()) a++
  while (b > a && !lines[b - 1].trim()) b--
  return lines.slice(a, b).join('\n')
}

/**
 * The `style:` value in the front matter of a text, as written (no placeholders resolved); null when the text has no
 * front matter, no `style:` key or an empty value. A kit template's style is read this way.
 */
export function styleOf(text: string): string | null {
  const fm = frontMatter(text)
  if (!fm) return null
  for (const line of fm.lines) {
    const m = /^style[ \t]*:(.*)$/.exec(line)
    if (m) return m[1].trim() || null
  }
  return null
}

/**
 * `style: <id>` added to the front matter when it names no style. The finished examples carry none, so a copy made by
 * Start from takes the style its document type's template names (docs/spec/kits.md).
 */
export function withStyleDefault(text: string, style: string): string {
  const fm = frontMatter(text)
  if (!fm) return text
  const head = text.slice(fm.start, fm.end)
  if (/^style[ \t]*:/m.test(head)) return text
  const eol = text.includes('\u000d\n') ? '\u000d\n' : '\n'
  return text.slice(0, fm.start) + head + (head && !/\n$/.test(head) ? eol : '') + `style: ${style}` + eol + text.slice(fm.end)
}

/**
 * `release: unit` added to the front matter when it names no release level. A kit's documents are the unit's own
 * (docs/spec/kits.md), so a copy of a finished example is checked against the unit's word list, as the templates are.
 */
export function withUnitRelease(text: string): string {
  const fm = frontMatter(text)
  if (!fm) return text
  const head = text.slice(fm.start, fm.end)
  if (/^release[ \t]*:/m.test(head)) return text
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return text.slice(0, fm.start) + head + (head && !/\n$/.test(head) ? eol : '') + 'release: unit' + eol + text.slice(fm.end)
}

// Simplify warnings for kit documents: the Simplify step of CST (Condense, Simplify, Translate) asks for short
// sentences, short paragraphs and jargon defined once, in bold and italic, where it is first used. These are
// information, not faults: a long sentence is sometimes right. They are checked only for a document with a `kit`
// key in its front matter (a document made from a kit, docs/spec/kits.md), so other documents are never held to
// them.

import { plainText } from '../tg/inline'
import { getMeta } from '../tg/model'
import type { Block, Inline, PressDoc } from '../tg/model'
import { type Issue, type RuleContext, locate } from './rules'

/** A sentence with more words than this is reported. */
export const MAX_SENTENCE_WORDS = 30

/** A paragraph with more words than this is reported. */
export const MAX_PARAGRAPH_WORDS = 120

/** Whether the front matter has a `kit` key with a value: the document came from a kit. */
export const isKitDocument = (doc: PressDoc): boolean => !!getMeta(doc, 'kit')?.trim()

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'vs', 'e.g', 'i.e', 'fig', 'no', 'approx', 'inc', 'ltd', 'co', 'u.s', 'etc'])

/** The words in some text: the pieces between spaces that have a letter or a digit in them. */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

/** The sentences of a text: each ends at a ./!/? followed by a capital, a digit or an opening quote, but not at "e.g." or "Dr.". */
export function sentencesOf(text: string): string[] {
  const out: string[] = []
  const re = /[.!?]+["')\]\u201d\u2019]*(?=\s+[A-Z0-9"'(\[\u201c]|\s*$)/g
  let start = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const before = /([A-Za-z](?:[A-Za-z.]*[A-Za-z])?)$/.exec(text.slice(0, m.index))?.[1]?.toLowerCase()
    const end = m.index + m[0].length
    if (m[0].startsWith('.') && before && ABBREVIATIONS.has(before) && !/^\s*$/.test(text.slice(end))) continue
    out.push(text.slice(start, end))
    start = end
  }
  if (text.slice(start).trim()) out.push(text.slice(start))
  return out.map((s) => s.trim()).filter(Boolean)
}

type Prose = Extract<Block, { type: 'para' | 'note' | 'bullet' }>
const isProse = (b: Block): b is Prose => b.type === 'para' || b.type === 'note' || b.type === 'bullet'

const clip = (s: string, n = 60): string => (s.length > n ? `${s.slice(0, n - 3).trimEnd()}...` : s)
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `term` is in `text` as a whole word, ignoring case. */
function uses(text: string, term: string): boolean {
  const body = term.split(/\s+/).map(escapeRe).join('\\s+')
  return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'iu').test(text)
}

/** The terms a paragraph defines in the CST style, bold and italic together (`***term***`), with the text before each. */
function definitions(text: Inline): { term: string; before: string }[] {
  const out: { term: string; before: string }[] = []
  text.forEach((r, k) => {
    if (!r.marks?.includes('bold') || !r.marks.includes('italic')) return
    const term = r.text.replace(/\s+/g, ' ').trim()
    if (term.length >= 2) out.push({ term, before: plainText(text.slice(0, k)) })
  })
  return out
}

/**
 * Simplify warnings, all of them information: a sentence of more than MAX_SENTENCE_WORDS words, a paragraph of more
 * than MAX_PARAGRAPH_WORDS words, and a term used before its bold-italic definition. Nothing for a document without a
 * `kit` key.
 */
export function simplifyIssues(ctx: RuleContext): Issue[] {
  if (!isKitDocument(ctx.doc)) return []
  const out: Issue[] = []
  const defined = new Set<string>()
  const seen: { text: string; index: number }[] = []
  ctx.doc.blocks.forEach((b, i) => {
    if (!isProse(b)) return
    const text = plainText(b.text)
    const at = locate(ctx, i)
    const total = wordCount(text)
    if (total > MAX_PARAGRAPH_WORDS) {
      out.push({ code: 'long-paragraph', severity: 'info', message: `This paragraph has ${total} words; more than ${MAX_PARAGRAPH_WORDS} is hard to read. Split it, or cut what the reader can do without.`, at })
    }
    for (const s of sentencesOf(text)) {
      const n = wordCount(s)
      if (n > MAX_SENTENCE_WORDS) {
        out.push({ code: 'long-sentence', severity: 'info', message: `This sentence has ${n} words; more than ${MAX_SENTENCE_WORDS} is hard to follow. Split it in two: "${clip(s)}"`, at })
      }
    }
    for (const d of definitions(b.text)) {
      const key = d.term.toLowerCase()
      if (defined.has(key)) continue
      defined.add(key)
      // Where the term was used before this definition: in an earlier paragraph, or earlier in this one.
      const early = seen.find((p) => uses(p.text, d.term)) ?? (uses(d.before, d.term) ? { text: d.before, index: i } : undefined)
      if (early) {
        out.push({
          code: 'late-definition',
          severity: 'info',
          message: `"${d.term}" is used here, but it is not defined until later. Define it in bold and italic (***${d.term}***) where it is first used.`,
          at: early.index === i ? at : locate(ctx, early.index)
        })
      }
    }
    seen.push({ text, index: i })
  })
  return out
}

// Reading ease and grade level, per part of a document. Pure, and everything runs on the computer.
//
//   Flesch reading ease        = 206.835 - 1.015 * (words / sentences) - 84.6 * (syllables / words)
//   Flesch-Kincaid grade level = 0.39 * (words / sentences) + 11.8 * (syllables / words) - 15.59
//
// Only prose counts: paragraphs (the label is not text), notes and bullets. Headings, tables, captions and
// figures are not sentences. Words are made of letters, with hyphens and apostrophes inside them; a token with a
// digit in it (1-23, 10.5, Shift+1) is not a word. Syllables are counted by rule, which is right for most English
// words and off by one for a few (idea, business), so a score is a guide and not a measurement.

import type { Block, PressDoc } from '../tg/model'
import { plainText } from '../tg/inline'
import type { Issue } from './rules'

export interface TextStats {
  words: number
  sentences: number
  syllables: number
  /** Flesch reading ease: higher is easier. Null when there is no sentence to score. */
  ease: number | null
  /** Flesch-Kincaid grade level. Null when there is no sentence to score. */
  grade: number | null
}

/** Parts with fewer words than this are listed, but a score from so little text says nothing. */
export const MIN_WORDS = 30

const WORD = /\p{L}+(?:['\u2019-]\p{L}+)*/gu
const NO_ACCENTS = /\p{M}/gu
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'vs', 'e.g', 'i.e', 'fig', 'no', 'approx', 'inc', 'ltd', 'co'])

/** Syllables in one English word, by rule. */
export function countSyllables(word: string): number {
  const w = word.normalize('NFD').replace(NO_ACCENTS, '').toLowerCase().replace(/[^a-z]/g, '')
  if (!w) return 0
  if (w.length <= 3) return 1
  // A final -e, -es or -ed is usually silent ("make", "jumps", "jumped"); not after t or d ("wanted"), and not
  // an -es after a hissing sound ("boxes", "wishes", "changes").
  const stem = (/(?:[sxzcg]|ch|sh)es$/.test(w) ? w : w.replace(/(?:[^laeiouy]es|[^tdaeiouy]ed|[^laeiouy]e)$/, '')).replace(/^y/, '')
  return Math.max(1, stem.match(/[aeiouy]+/g)?.length ?? 1)
}

/** A word with an apostrophe is one word ("don't"); a hyphenated one is the sum of its parts. */
function syllablesOf(token: string): number {
  return token
    .replace(/['\u2019]/g, '')
    .split('-')
    .reduce((n, part) => n + countSyllables(part), 0)
}

/** The sentences in one block of text: a ./!/? followed by a capital, a digit or the end, not "Dr." or "e.g.". */
function countSentences(block: string): number {
  const text = block.trim()
  if (!text) return 0
  let n = 0
  const re = /[.!?]+["')\]\u201d\u2019]*(?=\s+[A-Z0-9"'(\[\u201c]|\s*$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const atEnd = /^\s*$/.test(text.slice(m.index + m[0].length))
    const before = /([A-Za-z](?:[A-Za-z.]*[A-Za-z])?)$/.exec(text.slice(0, m.index))?.[1]?.toLowerCase()
    if (!atEnd && m[0].startsWith('.') && before && ABBREVIATIONS.has(before)) continue
    n++
  }
  // Text after the last full stop, or text with none, is a sentence too.
  if (!/[.!?]["')\]\u201d\u2019]*$/.test(text)) n++
  return n
}

/** Counts and scores for any text. A text with no words has no scores. */
export function readability(text: string): TextStats {
  return readabilityOf([text])
}

/** The same for several blocks of text; each block ends its last sentence. */
export function readabilityOf(blocks: readonly string[]): TextStats {
  let words = 0
  let sentences = 0
  let syllables = 0
  for (const b of blocks) {
    let here = 0
    for (const m of b.matchAll(WORD)) {
      // A token joined to a digit ("H264") is not a word.
      const at = m.index!
      if (/\p{N}/u.test(b[at - 1] ?? '') || /\p{N}/u.test(b[at + m[0].length] ?? '')) continue
      here++
      syllables += syllablesOf(m[0])
    }
    if (!here) continue
    words += here
    sentences += countSentences(b)
  }
  if (!words || !sentences) return { words, sentences, syllables, ease: null, grade: null }
  const perSentence = words / sentences
  const perWord = syllables / words
  return {
    words,
    sentences,
    syllables,
    ease: 206.835 - 1.015 * perSentence - 84.6 * perWord,
    grade: 0.39 * perSentence + 11.8 * perWord - 15.59
  }
}

const BANDS: [number, string][] = [
  [90, 'very easy'],
  [80, 'easy'],
  [70, 'fairly easy'],
  [60, 'plain English'],
  [50, 'fairly difficult'],
  [30, 'difficult']
]

/** The word for a reading ease score. */
export function easeBand(ease: number): string {
  return BANDS.find(([min]) => ease >= min)?.[1] ?? 'very difficult'
}

// ---------------------------------------------------------------- by part

export interface PartReadability {
  /** The part's block id (the first block, for text before the first part). */
  id: string
  /** "Preface", "Chapter 1", "Appendix B", or "The document". */
  label: string
  /** The part's title, for chapters and appendixes. */
  title?: string
  stats: TextStats
  /** False when the part has too few words (MIN_WORDS) for the scores to mean much. */
  enough: boolean
}

function proseOf(b: Block): string | null {
  switch (b.type) {
    case 'para':
    case 'note':
    case 'bullet':
      return plainText(b.text)
    default:
      return null
  }
}

/** The reading scores for each front part and part, in order, and for any text before the first. */
export function readabilityByPart(doc: PressDoc): PartReadability[] {
  const groups: { id: string; label: string; title?: string; texts: string[] }[] = []
  for (const b of doc.blocks) {
    if (b.type === 'front') groups.push({ id: b.id, label: b.which, texts: [] })
    else if (b.type === 'part') groups.push({ id: b.id, label: `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num}`, title: b.title, texts: [] })
    else {
      const t = proseOf(b)
      if (t === null) continue
      if (!groups.length) groups.push({ id: b.id, label: 'The document', texts: [] })
      groups[groups.length - 1].texts.push(t)
    }
  }
  const out: PartReadability[] = []
  for (const g of groups) {
    const stats = readabilityOf(g.texts)
    if (!stats.words) continue
    const part: PartReadability = { id: g.id, label: g.label, stats, enough: stats.words >= MIN_WORDS }
    if (g.title) part.title = g.title
    out.push(part)
  }
  return out
}

/**
 * One `info` issue for each part with enough text to score. Information, not a fault: the ISSUES readout counts
 * only errors and warnings.
 */
export function readabilityIssues(doc: PressDoc): Issue[] {
  const out: Issue[] = []
  for (const p of readabilityByPart(doc)) {
    const { ease, grade } = p.stats
    if (!p.enough || ease === null || grade === null) continue
    const name = p.title ? `${p.label} (${p.title})` : p.label
    out.push({
      code: 'readability',
      severity: 'info',
      message: `${name}: reading ease ${ease.toFixed(0)} (${easeBand(ease)}), grade level ${grade.toFixed(1)}, from ${p.stats.words} words in ${p.stats.sentences} sentences.`,
      at: { id: p.id, label: p.label }
    })
  }
  return out
}

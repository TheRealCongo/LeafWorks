// The built-in styles' word lists. They began as the user guide's checks in tools/check_guide.py (copied in
// tests/fixtures/studio-guide/tools/):
//
//   LEGACY = template leftovers, TODO, TBD, and wording that makes a public document look like an official one
//   NAMED  = another editor's names, matched with case, so the verb "resolve" is allowed
//
// `public` is both lists; `unit` (documents for the unit itself) keeps only the TODO/TBD and leftover-template
// patterns.

import type { WordRule } from './manifest'

const TODO: WordRule[] = [
  { pattern: '\\bTODO\\b', why: 'Unfinished text' },
  { pattern: '\\bTBD\\b', why: 'Unfinished text' }
]

const TEMPLATE: WordRule[] = [
  { pattern: 'Reference doctrine is retained', why: 'Left over from the TG template' },
  { pattern: '\\{Unclassified\\}', why: 'Left over from the TG template' },
  { pattern: '\\[Unclassified\\]', why: 'Left over from the TG template' }
]

const OFFICIAL: WordRule[] = [
  { pattern: 'Distribution:', why: 'Makes a public document look like an official one' },
  { pattern: 'not an official Department of the Army publication', why: 'Makes a public document look like an official one' }
]

const NAMED: WordRule[] = [
  { pattern: 'Da[V]inci', caseSensitive: true, why: "Another editor's name" },
  { pattern: '\\bR[e]solve\\b', caseSensitive: true, why: "Another editor's name (the verb \"resolve\" is fine)" }
]

/** The patterns the `todo` preflight rule reports; `prohibited-word` skips them so a TODO is reported once. */
export const TODO_PATTERNS: ReadonlySet<string> = new Set(TODO.map((r) => r.pattern))

export const GUIDE_WORDS: { public: WordRule[]; unit: WordRule[] } = {
  public: [...TEMPLATE.slice(0, 1), ...TODO, ...TEMPLATE.slice(1), ...OFFICIAL, ...NAMED],
  unit: [...TODO, ...TEMPLATE]
}

/**
 * The two publication styles print `[Unclassified]` at the top of every page themselves, so it is not a leftover there.
 * The unit's own word list has no other change; the public list keeps forbidding `Distribution:` and the disclaimer,
 * since a unit publication is the unit's own and is never a public document.
 */
const NOT_THE_HEADER = (r: WordRule): boolean => r.pattern !== '\\[Unclassified\\]'
export const PUBLICATION_WORDS: { public: WordRule[]; unit: WordRule[] } = {
  public: GUIDE_WORDS.public.filter(NOT_THE_HEADER),
  unit: GUIDE_WORDS.unit.filter(NOT_THE_HEADER)
}

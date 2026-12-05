import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { preflightSource } from '@shared/preflight/source'
import { type Issue, type IssueCode, RULES } from '@shared/preflight/rules'
import { KIT_RULES, isKitDoc } from '@shared/preflight/kitChecks'
import { guideText } from '../helpers'

const check = (text: string): ReturnType<typeof preflightSource> => preflightSource(parseTg(text))
const errorsOf = (text: string, code: IssueCode): Issue[] => check(text).issues.filter((i) => i.code === code && i.severity === 'error')
const messages = (text: string, code: IssueCode): string[] => check(text).issues.filter((i) => i.code === code).map((i) => i.message)

// ---------------------------------------------------------------- documents

const META = (kind: 'tg' | 'mfr', extra = ''): string =>
  kind === 'tg'
    ? `---\ntitle: 1st Example Company Sample Training Guide\ncover_title: SAMPLE | TRAINING GUIDE\ncover_subtitle: Sample - Revision 1.0\nauthority: Sample authority text.\ndate: 19 October 2026\nrelease: unit\nkit: example/tg\n${extra}---\n\n`
    : `---\ntitle: 1st Example Company Sample Memorandum for Record\nsubject: 1st Example Company Sample\ndate: 19 October 2026\nrelease: unit\nkit: example/mfr\n${extra}---\n\n`

/** A training guide with one chapter and one appendix whose body is `chapter` and `appendix`. */
const tg = (chapter = '1-1. First.\n\n1-2. Second.\n', appendix = 'A-1. Notes.\n', meta = ''): string =>
  `${META('tg', meta)}# Chapter 1 - Sample\n<!-- header: Sample -->\n\n${chapter}\n# Appendix A - Source Notes\n<!-- header: Source Notes -->\n\n${appendix}`

/** A memorandum with two paragraphs and an appendix whose body is `body` and `appendix`. */
const mfr = (body = '## 1. Purpose\n\nText.\n\n## 2. Scope And Status\n\nText.\n', appendix = '**A-1. Source documents.** Text.\n\n**A-2. Application limit.** Text.\n'): string =>
  `${META('mfr')}${body}\n# Appendix A - References and Source Chain\n<!-- header: References -->\n\n${appendix}`

const BASE_TG = tg()
const BASE_MFR = mfr()

/** One case of a rule: the failing text must report `code` as an error, the passing text must report none. */
interface Case { rule: string; code: IssueCode; fail: string; pass: string; messages?: string[] }

// What a kit document is checked for, one rule at a time.
const CASES: Case[] = [
  // Leftover template wording and unfinished text are reported by the generic rules, both releases.
  { rule: 'wording: Reference doctrine is retained (prohibited-word)', code: 'prohibited-word', fail: tg('1-1. Reference doctrine is retained for enthusiasts.\n'), pass: BASE_TG },
  { rule: 'wording: {Unclassified} (prohibited-word)', code: 'prohibited-word', fail: tg('1-1. Header {Unclassified} left over.\n'), pass: BASE_TG },
  { rule: 'wording: TODO (todo)', code: 'todo', fail: tg('1-1. TODO write this.\n'), pass: BASE_TG },
  { rule: 'wording: TBD (todo)', code: 'todo', fail: mfr('## 1. Purpose\n\nTBD by the staff.\n\n## 2. Scope And Status\n\nText.\n'), pass: BASE_MFR },
  // Chapters and appendixes
  { rule: 'chapters run 1..n (chapter-order)', code: 'chapter-order', fail: BASE_TG.replace('# Chapter 1 - Sample', '# Chapter 2 - Sample'), pass: BASE_TG },
  { rule: 'appendixes run A, B, C (appendix-order)', code: 'appendix-order', fail: BASE_TG.replace('# Appendix A -', '# Appendix C -'), pass: BASE_TG },
  // Paragraph series
  { rule: 'a gap in a series (label-sequence)', code: 'label-sequence', fail: tg('1-1. First.\n\n1-3. Third.\n'), pass: BASE_TG },
  { rule: 'a repeated label (label-sequence)', code: 'label-sequence', fail: tg('1-1. First.\n\n1-1. Again.\n'), pass: BASE_TG },
  { rule: 'a series that does not start at 1 (label-sequence)', code: 'label-sequence', fail: tg('1-2. Second.\n\n1-3. Third.\n'), pass: BASE_TG },
  { rule: 'a series without its part (orphan-series)', code: 'orphan-series', fail: tg('1-1. First.\n\n7-1. Stray.\n'), pass: BASE_TG },
  // Cross-references
  { rule: 'a reference to a missing paragraph (broken-reference)', code: 'broken-reference', fail: tg('1-1. See paragraph 1-9.\n'), pass: tg('1-1. See paragraph 1-2.\n\n1-2. Second.\n') },
  { rule: 'a reference to a missing chapter (broken-reference)', code: 'broken-reference', fail: tg('1-1. See Chapter 4.\n'), pass: tg('1-1. See Chapter 1.\n') },
  { rule: 'a reference to a missing appendix (broken-reference)', code: 'broken-reference', fail: tg('1-1. See Appendix D.\n'), pass: tg('1-1. See Appendix A.\n') },
  { rule: 'a reference to a missing figure (broken-reference)', code: 'broken-reference', fail: tg('1-1. See Figure 1-9.\n'), pass: tg('1-1. Nothing to see.\n') },
  { rule: 'a citation of outside doctrine is skipped (broken-reference)', code: 'broken-reference', fail: tg('1-1. See paragraph 1-9.\n'), pass: tg('1-1. ATP 3-21.8, paragraph 4-9 gives the sequence.\n') },
  { rule: 'a reference to an appendix paragraph of a memorandum resolves (broken-reference)', code: 'broken-reference', fail: mfr('## 1. Purpose\n\nSee paragraph A-9.\n\n## 2. Scope And Status\n\nText.\n'), pass: mfr('## 1. Purpose\n\nSee paragraph A-2.\n\n## 2. Scope And Status\n\nText.\n') },
  // Memorandum numbering
  {
    rule: 'memorandum headings run 1..n',
    code: 'kit-numbering',
    fail: mfr('## 1. Purpose\n\nText.\n\n## 2. Scope And Status\n\nText.\n\n## 4. Skipped\n\nText.\n'),
    pass: mfr('## 1. Purpose\n\nText.\n\n## 2. Scope And Status\n\nText.\n\n## 3. Topic\n\nText.\n'),
    messages: ['Paragraph headings are numbered 1, 2, 4; they must run 1 to 3 in order.']
  },
  {
    rule: 'memorandum subparagraphs run n.1 onward',
    code: 'kit-numbering',
    fail: mfr('## 1. Purpose\n\nText.\n\n## 2. Scope And Status\n\n### 2.1 First\n\nText.\n\n### 2.3 Third\n\nText.\n'),
    pass: mfr('## 1. Purpose\n\nText.\n\n## 2. Scope And Status\n\n### 2.1 First\n\nText.\n\n### 2.2 Second\n\nText.\n'),
    messages: ['Subparagraphs of paragraph 2 are 2.1, 2.3; they must run 2.1 to 2.2 in order.']
  },
  {
    rule: 'memorandum subparagraphs need their heading',
    code: 'kit-numbering',
    fail: mfr('## 1. Purpose\n\nText.\n\n## 2. Scope And Status\n\n### 5.1 Stray\n\nText.\n'),
    pass: BASE_MFR,
    messages: ['Subparagraphs 5.x have no paragraph 5 heading.']
  },
  {
    rule: 'memorandum appendix paragraphs run A-1 onward',
    code: 'kit-numbering',
    fail: mfr(undefined, '**A-1. Source documents.** Text.\n\n**A-3. Application limit.** Text.\n'),
    pass: BASE_MFR,
    messages: ['Appendix A paragraphs are A-1, A-3; they must run A-1 to A-2 in order.']
  },
  {
    rule: 'memorandum appendix paragraphs need their appendix',
    code: 'kit-numbering',
    fail: mfr(undefined, '**A-1. Source documents.** Text.\n\n**C-1. Stray.** Text.\n'),
    pass: BASE_MFR,
    messages: ['Paragraphs C-x have no Appendix C.']
  },
  // Markup the publication styles do not support: an error in a kit document, where the style would only warn
  { rule: 'unsupported markup (unsupported-markup)', code: 'unsupported-markup', fail: mfr('## 1. Purpose\n\n* A star bullet.\n\n## 2. Scope And Status\n\nText.\n'), pass: BASE_MFR },
  { rule: 'unsupported markup in a guide (unsupported-markup)', code: 'unsupported-markup', fail: tg('1-1. First.\n\n```\ncode\n```\n'), pass: BASE_TG },
  // A part of the guided form left unanswered
  {
    rule: 'an unanswered part in the text',
    code: 'kit-unanswered',
    fail: tg('1-1. [What does this guide teach, and to whom?]\n'),
    pass: tg('1-1. Call "[Callsign] copies" over the net, see [1].\n'),
    messages: ['"[What does this guide teach, and to whom?]" is a question from the guided form that was never answered. Write the answer in its place, or take the line out.']
  },
  {
    rule: 'an unanswered part on the cover',
    code: 'kit-unanswered',
    fail: BASE_TG.replace('cover_subtitle: Sample - Revision 1.0', 'cover_subtitle: [What does the guide cover, in one line?]'),
    pass: BASE_TG,
    // Said as the cover's field, the way the Write page shows it.
    messages: ['The subtitle still asks "What does the guide cover, in one line?": type your answer in its place.']
  },
  { rule: 'an unanswered list part', code: 'kit-unanswered', fail: mfr('## 1. Purpose\n\n[What is the purpose of the memo?]\n\n## 2. Scope And Status\n\nText.\n'), pass: BASE_MFR }
]

describe('the kit checks', () => {
  it('start from clean base documents', () => {
    expect(check(BASE_TG)).toEqual({ errors: 0, warnings: 0, issues: [] })
    expect(check(BASE_MFR)).toEqual({ errors: 0, warnings: 0, issues: [] })
  })

  for (const c of CASES) {
    it(`${c.rule}: the failing fixture has an error`, () => {
      const got = errorsOf(c.fail, c.code)
      expect(got.length).toBeGreaterThan(0)
      if (c.messages) expect(got.map((i) => i.message)).toEqual(expect.arrayContaining(c.messages))
    })
    it(`${c.rule}: the passing fixture has none`, () => {
      expect(check(c.pass).issues.filter((i) => i.code === c.code)).toEqual([])
    })
  }

  it('has a rule for every kit code, listed after the generic rules', () => {
    expect(KIT_RULES.map((r) => r.code)).toEqual(['kit-unanswered', 'kit-numbering'])
    expect(RULES.map((r) => r.code)).not.toContain('kit-unanswered')
  })

  it('point at the line of the text, and list a kit issue after the generic ones in the same block', () => {
    const text = tg('1-1. TODO: [What does this guide teach, and to whom?]\n')
    const at = check(text).issues.filter((i) => i.at.label === '1-1')
    expect(at.map((i) => i.code)).toEqual(['todo', 'kit-unanswered'])
    const line = text.split('\n').findIndex((l) => l.startsWith('1-1.')) + 1
    expect(at.map((i) => i.at.line)).toEqual([line, line])
  })
})

describe('a document that is not from a kit', () => {
  const plain = (text: string): string => text.replace('kit: example/tg\n', '').replace('kit: example/mfr\n', '')

  it('is not checked against the kit rules', () => {
    expect(isKitDoc(parseTg(BASE_TG))).toBe(true)
    expect(isKitDoc(parseTg(plain(BASE_TG)))).toBe(false)
    expect(isKitDoc(parseTg(BASE_TG.replace('kit: example/tg', 'kit: other/tg')))).toBe(true)
    expect(isKitDoc(parseTg(BASE_TG.replace('kit: example/tg', 'kit: tg')))).toBe(false)
    for (const text of [tg('1-1. [What does this guide teach, and to whom?]\n'), mfr('## 1. Purpose\n\nText.\n\n## 3. Skipped\n\nText.\n')]) {
      expect(check(plain(text)).issues.filter((i) => i.code.startsWith('kit-'))).toEqual([])
      expect(check(text).issues.filter((i) => i.code.startsWith('kit-')).length).toBeGreaterThan(0)
    }
  })

  it('keeps unsupported markup a warning where the style only warns', () => {
    const text = mfr('## 1. Purpose\n\n* A star bullet.\n\n## 2. Scope And Status\n\nText.\n')
    expect(check(text).issues.find((i) => i.code === 'unsupported-markup')?.severity).toBe('error')
    expect(check(plain(text)).issues.find((i) => i.code === 'unsupported-markup')?.severity).toBe('warning')
  })

  it('leaves the user guide fixture without kit issues', () => {
    const r = check(guideText())
    expect(r.issues.filter((i) => i.code.startsWith('kit-'))).toEqual([])
    expect(r.errors).toBe(0)
  })
})

describe('the example kit\'s finished documents', () => {
  const dir = join(__dirname, '../../../resources/kits/example/examples')
  const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
  // The kit checks and the generic rules a kit document must pass.
  const SCRIPT_CODES = new Set<string>(['kit-unanswered', 'kit-numbering', 'chapter-order', 'appendix-order', 'label-sequence', 'orphan-series', 'broken-reference', 'todo', 'prohibited-word', 'unsupported-markup'])

  it('are all there', () => {
    expect(files).toHaveLength(8)
  })

  for (const f of files) {
    it(`${f} passes the kit checks`, () => {
      const text = readFileSync(join(dir, f), 'utf8').replace(/^---\r?\n/, '---\nrelease: unit\nkit: example/any\n')
      const found = check(text).issues.filter((i) => SCRIPT_CODES.has(i.code))
      expect(found.map((i) => `${i.code}: ${i.message}`)).toEqual([])
    })
  }
})

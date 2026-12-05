import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { preflightSource } from '@shared/preflight/source'
import { type FigureStatus, type IssueCode, RULES } from '@shared/preflight/rules'
import { PAPER_STYLE, GUIDE_STYLE } from '@shared/styles/manifest'
import { renumberOp } from '@shared/ops/docOps'
import { FIXTURES, GUIDE_DIR, guideText, read } from '../helpers'

const DIR = join(FIXTURES, 'preflight')
/** Figures on disk for the fixtures: only figures/whole.png exists; a .txt file is not an image. */
const figures = (p: string): FigureStatus => (p === 'figures/whole.png' ? 'ok' : p.endsWith('.txt') ? 'not-image' : 'missing')
const check = (name: string, opts = {}) => preflightSource(parseTg(read(join(DIR, `${name}.md`))), { figures, ...opts })
const of = (r: ReturnType<typeof check>, code: IssueCode) => r.issues.filter((i) => i.code === code)
/** Options a rule needs to see its case: figure-alt checks the sidecar's alt texts, which the fixtures don't hold. */
const RULE_OPTS: Partial<Record<IssueCode, { pass?: object; fail?: object }>> = {
  'figure-alt': { pass: { alt: { 'figures/whole.png': 'The assembled box, seen from the front.' } }, fail: { alt: {} } }
}

describe('preflight on the source', () => {
  it('has a rule for every code in the spec, in the spec\'s order', () => {
    expect(RULES.map((r) => r.code)).toEqual([
      'missing-meta', 'unknown-style', 'missing-header', 'chapter-order', 'appendix-order', 'label-sequence', 'orphan-series',
      'broken-reference', 'table-shape', 'table-caption', 'figure-missing', 'figure-width', 'unsupported-markup',
      'prohibited-word', 'todo', 'empty-block', 'long-lead-in', 'figure-alt', 'caption-empty', 'link-bare-url'
    ])
  })

  it('finds nothing in the clean base fixture', () => {
    expect(check('base')).toEqual({ errors: 0, warnings: 0, issues: [] })
  })

  for (const { code } of RULES) {
    it(`${code}: the passing fixture has no ${code} issue and no errors`, () => {
      const r = check(`${code}.pass`, RULE_OPTS[code]?.pass)
      expect(of(r, code)).toEqual([])
      expect(r.issues.filter((i) => i.severity === 'error')).toEqual([])
    })
    it(`${code}: the failing fixture has a ${code} issue`, () => {
      expect(of(check(`${code}.fail`, RULE_OPTS[code]?.fail), code).length).toBeGreaterThan(0)
    })
  }
})

describe('what each rule reports', () => {
  it('missing-meta names the key and points at its line', () => {
    const r = of(check('missing-meta.fail'), 'missing-meta')
    expect(r.map((i) => [i.severity, i.at.label, i.at.line])).toEqual([['error', 'authority', 1], ['error', 'date', 5]])
    // Plain words that say where to type it on the Write page; an empty field and a missing one read the same.
    expect(r.map((i) => i.message)).toEqual([
      'The Guide style needs a status statement: type it on the cover.',
      'The Guide style needs a date: type it in the Inspector, under Date.'
    ])
  })

  it('unknown-style names the style the document asks for and the one it prints in (B53)', () => {
    const r = of(check('unknown-style.fail'), 'unknown-style')
    expect(r.map((i) => [i.severity, i.at.id, i.at.label])).toEqual([['warning', 'meta', 'style']])
    expect(r[0].message).toBe("LeafWorks doesn't have the tfh-guide style this document names, so it prints as Paper. Choose a style with Style in the top bar.")
    // A style's name in place of its id, and a user style that didn't load, are the same case.
    const named = preflightSource(parseTg('---\ntitle: T\nstyle: ACT Paper\n---\n\nText.\n'))
    expect(of(named, 'unknown-style').map((i) => i.message)).toEqual(["LeafWorks doesn't have the ACT Paper style this document names, so it prints as Paper. Choose a style with Style in the top bar."])
    // No style named, or one LeafWorks has: nothing to say.
    expect(of(preflightSource(parseTg('---\ntitle: T\n---\n\nText.\n')), 'unknown-style')).toEqual([])
    expect(of(preflightSource(parseTg('---\ntitle: T\nstyle: memo\n---\n\nText.\n')), 'unknown-style')).toEqual([])
  })

  it('missing-header: none, and more than three words', () => {
    const r = of(check('missing-header.fail'), 'missing-header')
    expect(r.map((i) => i.message)).toEqual([
      'Chapter 1 has no header. Add a line <!-- header: A Few Words --> right after its heading (1 to 3 words).',
      'The header of Appendix A has 4 words ("A Very Quick Reference"); shorten it to 1 to 3.'
    ])
  })

  it('chapter-order and appendix-order offer renumber', () => {
    const c = of(check('chapter-order.fail'), 'chapter-order')
    expect(c).toHaveLength(1)
    expect(c[0].message).toBe('Chapters are numbered 1, 3; they must run 1 to 2 in order. Renumber fixes this.')
    expect(c[0].fix).toEqual({ kind: 'renumber', title: 'Renumber' })
    expect(of(check('appendix-order.fail'), 'appendix-order')[0].message).toBe('Appendixes are numbered A, C; they must run A to B in order. Renumber fixes this.')
  })

  it('label-sequence reports labels, section numerals and figure numbers once per part', () => {
    const r = of(check('label-sequence.fail'), 'label-sequence')
    expect(r.map((i) => i.message)).toEqual([
      'Chapter 1: paragraph 1-4 should be 1-2. Labels run 1-1, 1-2... with no gaps. Renumber fixes this.',
      'Chapter 1: Figure 1-2 should be Figure 1-1. Renumber fixes this.',
      'Chapter 1: Section III should be Section II. Sections run I, II, III... in each part. Renumber fixes this.'
    ])
    expect(r.every((i) => i.fix?.kind === 'renumber')).toBe(true)
  })

  it('renumber clears label-sequence, chapter-order and appendix-order', () => {
    for (const name of ['label-sequence.fail', 'chapter-order.fail', 'appendix-order.fail']) {
      const doc = renumberOp(parseTg(read(join(DIR, `${name}.md`)))).doc
      const r = preflightSource(doc, { figures })
      expect(r.issues.filter((i) => ['label-sequence', 'chapter-order', 'appendix-order'].includes(i.code))).toEqual([])
    }
  })

  it('orphan-series names the missing part', () => {
    const r = of(check('orphan-series.fail'), 'orphan-series')
    expect(r.map((i) => i.message)).toEqual(['Paragraphs 7-x have no Chapter 7. Renumber gives them the series of the part they are in.'])
  })

  it('broken-reference names each missing target, and skips outside citations', () => {
    const r = of(check('broken-reference.fail'), 'broken-reference')
    expect(r.map((i) => i.message)).toEqual([
      "paragraph 1-9 doesn't exist; correct or remove the reference.",
      "Table 1-5 doesn't exist; correct or remove the reference.",
      "Figure 1-9 doesn't exist; correct or remove the reference.",
      "Chapter 4 doesn't exist; correct or remove the reference.",
      "Appendix D doesn't exist; correct or remove the reference."
    ])
    expect(r[0].at.label).toBe('A-1')
    expect(r[0].at.line).toBeGreaterThan(40)
  })

  it('table-shape: a row with the wrong cell count, and widths for the wrong number of columns', () => {
    expect(of(check('table-shape.fail'), 'table-shape').map((i) => i.message)).toEqual([
      'Table 1-1: row 2 has 3 cells but the header has 2. Give every row 2 cells.',
      'Table 1-1 has 2 columns but its widths line gives 3. Give one width per column.'
    ])
  })

  it('table-caption: a wrong number, a missing caption and a caption on its own are warnings', () => {
    const r = of(check('table-caption.fail'), 'table-caption')
    expect(r.map((i) => [i.severity, i.message])).toEqual([
      ['warning', 'Table 1-7 should be Table 1-1. Renumber fixes this.'],
      ['warning', 'The table after 1-3 has no caption. Add a line "Table: Table 0-0. What it shows." right after it.'],
      ['warning', 'A "Table:" caption that isn\'t right after a table reads as a paragraph. Move it under its table, or reword it.']
    ])
  })

  it('figure-missing: a missing file and a file that is not an image; without a checker, only the type', () => {
    expect(of(check('figure-missing.fail'), 'figure-missing').map((i) => i.message)).toEqual([
      "The figure file figures/missing.png doesn't exist. Check the path (it is relative to the document) or put the image there.",
      "The figure file figures/notes.txt isn't an image. Use a PNG, JPEG, GIF, WebP, BMP or SVG file."
    ])
    const noChecker = preflightSource(parseTg(read(join(DIR, 'figure-missing.fail.md'))))
    expect(of(noChecker, 'figure-missing')).toHaveLength(1)
  })

  it('figure-width: 0 and 150 are out of range', () => {
    expect(of(check('figure-width.fail'), 'figure-width').map((i) => i.message)).toEqual([
      'The figure figures/whole.png has width 0; a width is a percentage of the text width from 1 to 100.',
      'The figure figures/whole.png has width 150; a width is a percentage of the text width from 1 to 100.'
    ])
  })

  it('unsupported-markup is an error in Guide and a warning elsewhere', () => {
    const guide = of(check('unsupported-markup.fail'), 'unsupported-markup')
    expect(guide.map((i) => i.severity)).toEqual(['error', 'error'])
    expect(guide[1].message).toBe('A fenced code block is kept as written but never published. Rewrite it as TG text, or delete it.')
    const paper = of(check('unsupported-markup.fail', { style: PAPER_STYLE }), 'unsupported-markup')
    expect(paper.map((i) => i.severity)).toEqual(['warning', 'warning'])
  })

  it('prohibited-word uses the release\'s list; NAMED is matched with case', () => {
    const r = of(check('prohibited-word.fail'), 'prohibited-word')
    expect(r.map((i) => i.message)).toEqual([
      '"Distribution:" is on the public word list (makes a public document look like an official one); reword it.',
      '"DaVinci" is on the public word list (another editor\'s name); reword it.',
      '"Resolve" is on the public word list (another editor\'s name (the verb "resolve" is fine)); reword it.'
    ])
  })

  it('prohibited-word also checks the front matter', () => {
    const doc = parseTg(read(join(DIR, 'base.md')).replace('cover_subtitle: A clean document', 'cover_subtitle: Distribution: everyone'))
    const r = of(preflightSource(doc, { figures }), 'prohibited-word')
    expect(r.map((i) => [i.at.id, i.at.label, i.at.line])).toEqual([['meta', 'cover_subtitle', 4]])
  })

  it('todo finds TODO and TBD in any case, but not in comments or inside words', () => {
    expect(of(check('todo.fail'), 'todo').map((i) => i.message)).toEqual([
      '"TODO" is still in the text; finish that part or take it out.',
      '"tbd" is still in the text; finish that part or take it out.'
    ])
    // ...and a TODO is reported once, not again as a prohibited word.
    expect(of(check('todo.fail'), 'prohibited-word')).toEqual([])
  })

  it('empty-block: an empty bullet and an empty header cell; empty body cells are fine', () => {
    expect(of(check('empty-block.fail'), 'empty-block').map((i) => i.message)).toEqual([
      'Table 1-1 has an empty header cell. Name every column.',
      'An empty bullet. Write it or delete it.'
    ])
  })

  it('long-lead-in: a paragraph ending in ":" with no list or table after it', () => {
    expect(of(check('long-lead-in.fail'), 'long-lead-in').map((i) => i.message)).toEqual([
      'Paragraph 1-3 ends with ":" but no list or table follows it. Add the list, or end the sentence with a period.'
    ])
  })

  it('sorts issues by place in the document, front matter first', () => {
    const doc = parseTg(read(join(DIR, 'missing-meta.fail.md')).replace('Read this chapter first.', 'TODO'))
    const r = preflightSource(doc, { figures })
    expect(r.issues.map((i) => i.code)).toEqual(['missing-meta', 'missing-meta', 'todo'])
  })
})

describe('preflight on the Studio guide', () => {
  const doc = parseTg(guideText())
  const onDisk = (p: string): FigureStatus => (existsSync(join(GUIDE_DIR, p)) ? 'ok' : 'missing')

  it('has zero errors', () => {
    const r = preflightSource(doc, { figures: onDisk })
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([])
    expect(r.errors).toBe(0)
  })

  it('uses the Guide style because it has cover_title', () => {
    expect(preflightSource(doc, { style: GUIDE_STYLE })).toEqual(preflightSource(doc))
  })

  it('reports a missing figure file when one is gone', () => {
    const r = preflightSource(doc, { figures: (p) => (p.endsWith('page-cut.png') ? 'missing' : 'ok') })
    expect(r.issues.map((i) => [i.code, i.at.label])).toContainEqual(['figure-missing', 'Figure 4-1'])
  })
})

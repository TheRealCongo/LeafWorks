// serializeTg(parseTg(src)) === src: for the guide, for every fixture, and for arbitrary TG-ish text.

import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { renumber } from '@shared/tg/numbering'
import { rewriteRefs } from '@shared/tg/refs'
import { FIXTURES, TG, guideText, read, tgFixtures } from '../helpers'

describe('round trip of files', () => {
  it('writes the Studio guide back byte for byte', () => {
    const src = guideText()
    expect(serializeTg(parseTg(src)) === src).toBe(true)
  })

  it('covers every case the brief lists', () => {
    expect(tgFixtures()).toEqual(expect.arrayContaining([
      'crlf.md', 'bom.md', 'no-final-newline.md', 'wrapped.md', 'notes-bullets.md', 'tables.md', 'figures.md',
      'comments.md', 'raw.md', 'no-front-matter.md', 'spacing.md', 'mixed-eol.md'
    ]))
  })

  for (const name of tgFixtures()) {
    it(`writes ${name} back byte for byte`, () => {
      const src = read(join(TG, name))
      expect(serializeTg(parseTg(src))).toBe(src)
    })
  }

  for (const name of readdirSync(join(FIXTURES, 'preflight')).filter((f) => f.endsWith('.md'))) {
    it(`writes preflight/${name} back byte for byte`, () => {
      const src = read(join(FIXTURES, 'preflight', name))
      expect(serializeTg(parseTg(src))).toBe(src)
    })
  }

  it('opening never marks anything changed, even with wrong numbers', () => {
    const src = read(join(TG, 'wrong-numbers.md'))
    const doc = parseTg(src)
    expect(serializeTg(doc)).toBe(src)
    expect(renumber(doc).changed.length).toBeGreaterThan(0) // the numbers are wrong...
    expect(doc.blocks.find((b) => b.type === 'para')).toMatchObject({ label: 'P-2' }) // ...and kept as written
  })
})

// ---------------------------------------------------------------- arbitrary text

const word = fc.constantFrom(
  'alpha', 'beta', '*it*', '**bold**', '[link](https://x.com)', '2*3*4', 'paragraph 1-2', 'paragraphs 1-1 and 1-3',
  'Table 1-1', 'Chapter 2', 'Appendix A', 'Figure 1-1', 'x:', 'a_b', '&', '<b>', 'TODO', 'FM 3-21', 'é', '-', '|', '`'
)
const words = fc.array(word, { minLength: 1, maxLength: 5 }).map((w) => w.join(' '))
const n = fc.integer({ min: 1, max: 12 })
const line: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom('', '', '', '   ', '\t', '---', '-', '- ', '>', '|', '| --- | --- |', '|:---|---:|', '<!-- pagebreak -->',
    '<!--pagebreak-->', '<!-- unclosed', '<!-- header: -->', '# Preface', '#  Introduction', '```', '````', '#### raw',
    '* star', '\t- tab', 'Table:x', '<!-- widths: 1.5 2 -->', '<!-- widths: 1..2 -->', '\u00a0', 'x\u2028y'),
  words,
  words.map((w) => `  ${w}`),
  words.map((w) => `    ${w}   `),
  fc.tuple(n, words).map(([k, w]) => `1-${k}. **T.** ${w}`),
  fc.tuple(fc.constantFrom('P', 'I', 'A', '2', '10'), n, words).map(([s, k, w]) => `${s}-${k}. ${w}`),
  words.map((w) => `- ${w}`),
  words.map((w) => `  - ${w}`),
  words.map((w) => ` - ${w}`),
  words.map((w) => `> ${w}`),
  words.map((w) => `| ${w} | ${w} |`),
  fc.tuple(n, n).map(([a, b]) => `<!-- widths: ${a} ${b} -->`),
  words.map((w) => `<!-- header: ${w} -->`),
  words.map((w) => `<!-- ${w} -->`),
  fc.tuple(n, words).map(([k, w]) => `# Chapter ${k} - ${w}`),
  fc.tuple(fc.constantFrom('A', 'B', 'Z'), words).map(([a, w]) => `# Appendix ${a} - ${w}`),
  fc.tuple(fc.constantFrom('I', 'II', 'IV'), words).map(([r, w]) => `## Section ${r} - ${w}`),
  words.map((w) => `## ${w}`),
  words.map((w) => `### ${w}`),
  fc.tuple(n, words).map(([k, w]) => `Table: Table 1-${k}. ${w}`),
  words.map((w) => `Table: ${w}`),
  fc.tuple(n, words).map(([k, w]) => `![Figure 1-${k}. ${w}](figures/a.png)`),
  fc.tuple(words, fc.integer({ min: 0, max: 150 })).map(([w, k]) => `![${w}](f/b c.png){width=${k}}`)
)

const file = fc.record({
  meta: fc.option(fc.array(fc.constantFrom('title: T', 'cover_title: A | B', '# comment', '', 'k: v: w', 'novalue', 'author:'), { maxLength: 6 })),
  lines: fc.array(line, { maxLength: 40 }),
  eols: fc.array(fc.constantFrom('\n', '\r\n', '\n', '\n'), { minLength: 50, maxLength: 50 }),
  bom: fc.boolean(),
  final: fc.boolean()
}).map(({ meta, lines, eols, bom, final }) => {
  const all = meta ? ['---', ...meta, '---', ...lines] : lines
  let s = bom ? '\ufeff' : ''
  all.forEach((l, k) => { s += l + (k + 1 < all.length || final ? eols[k % eols.length] : '') })
  return s
})

describe('round trip of arbitrary text', () => {
  it('writes back any TG-ish file byte for byte', () => {
    fc.assert(fc.property(file, (src) => serializeTg(parseTg(src)) === src), { numRuns: 1500 })
  })

  it('reads back what it writes after renumbering, and writing again changes nothing', () => {
    fc.assert(fc.property(file, (src) => {
      const r = renumber(parseTg(src))
      const once = serializeTg(rewriteRefs(r.doc, r.map).doc)
      const again = parseTg(once)
      expect(serializeTg(again)).toBe(once)
      expect(renumber(again).changed).toEqual([])
    }), { numRuns: 500 })
  })
})

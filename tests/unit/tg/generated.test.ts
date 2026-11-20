// parseTg(serializeTg(doc)) equals doc, ignoring src, srcKey, gapAfter and ids, for random valid PressDocs.

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { normalizeInline } from '@shared/tg/inline'
import type { Block, Caption, Inline, MetaEntry, PressDoc, Run } from '@shared/tg/model'
import { bareDoc } from '../helpers'

const word = fc.constantFrom('alpha', 'beta', 'gamma', 'delta', 'echo', 'fox', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'x:', 'y,', 'z.')
const phrase = fc.array(word, { minLength: 1, maxLength: 3 }).map((a) => a.join(' '))
type Style = 'plain' | 'bold' | 'italic' | 'both' | 'link' | 'boldlink'
const style = fc.constantFrom<Style>('plain', 'plain', 'bold', 'italic', 'both', 'link', 'boldlink')

const inline: fc.Arbitrary<Inline> = fc.array(fc.record({ text: phrase, style }), { minLength: 1, maxLength: 4 }).map((segs) => {
  const runs: Run[] = []
  segs.forEach((s, k) => {
    if (k) runs.push({ text: ' ' })
    const r: Run = { text: s.text }
    if (s.style === 'bold' || s.style === 'boldlink') r.marks = ['bold']
    if (s.style === 'italic') r.marks = ['italic']
    if (s.style === 'both') r.marks = ['bold', 'italic']
    if (s.style === 'link' || s.style === 'boldlink') r.href = `https://example.com/${s.text.split(' ')[0].replace(/\W/g, '')}`
    runs.push(r)
  })
  return normalizeInline(runs)
})

const series = fc.constantFrom('P', 'I', '1', '2', '10', 'A', 'B')
const label = fc.tuple(series, fc.integer({ min: 1, max: 40 })).map(([s, n]) => `${s}-${n}`)
const caption = (needText: boolean): fc.Arbitrary<Caption> =>
  fc.oneof(
    fc.record({ number: label, text: needText ? inline : fc.oneof(inline, fc.constant([] as Inline)) }),
    fc.record({ number: fc.constant(null), text: inline })
  )

let ids = 0
const id = (): string => `g_${ids++}`

const block: fc.Arbitrary<Block> = fc.oneof(
  fc.constantFrom('Preface', 'Introduction').map((which): Block => ({ id: id(), type: 'front', which: which as 'Preface' })),
  fc.record({
    kind: fc.constantFrom('chapter', 'appendix'),
    n: fc.integer({ min: 1, max: 26 }),
    title: phrase,
    header: fc.oneof(phrase, fc.constant(''))
  }).map(({ kind, n, title, header }): Block => ({
    id: id(), type: 'part', kind: kind as 'chapter', num: kind === 'chapter' ? String(n) : String.fromCharCode(64 + n), title, header
  })),
  fc.record({ section: fc.boolean(), numeral: fc.constantFrom('I', 'II', 'IV', 'IX', 'XII'), title: inline })
    .map(({ section, numeral, title }): Block => ({ id: id(), type: 'band', section, numeral: section ? numeral : null, title })),
  inline.map((text): Block => ({ id: id(), type: 'subhead', text })),
  fc.record({ numbered: fc.boolean(), label, text: inline })
    .map(({ numbered, label: l, text }): Block => ({ id: id(), type: 'para', numbered, label: numbered ? l : null, text })),
  inline.map((text): Block => ({ id: id(), type: 'note', text })),
  fc.record({ level: fc.constantFrom(1, 2), text: inline }).map(({ level, text }): Block => ({ id: id(), type: 'bullet', level: level as 1, text })),
  fc.integer({ min: 1, max: 3 }).chain((cols) => fc.record({
    header: fc.array(inline, { minLength: cols, maxLength: cols }),
    body: fc.array(fc.array(fc.oneof(inline, fc.constant([] as Inline)), { minLength: cols, maxLength: cols }), { maxLength: 3 }),
    widths: fc.option(fc.array(fc.integer({ min: 1, max: 99 }), { minLength: cols, maxLength: cols })),
    caption: fc.option(caption(false))
  })).map(({ header, body, widths, caption: c }): Block => ({ id: id(), type: 'table', widths, rows: [header, ...body], caption: c })),
  fc.record({ path: fc.constantFrom('figures/a.png', 'img/b c.png', 'x.png'), width: fc.integer({ min: 1, max: 100 }), caption: caption(true) })
    .map(({ path, width, caption: c }): Block => ({ id: id(), type: 'figure', path, width, caption: c })),
  fc.constant(null).map((): Block => ({ id: id(), type: 'pagebreak' })),
  phrase.map((text): Block => ({ id: id(), type: 'comment', text })),
  fc.oneof(phrase.map((p) => `#### ${p}`), fc.array(phrase, { minLength: 1, maxLength: 3 }).map((ls) => ['```', ...ls, '```'].join('\n')))
    .map((text): Block => ({ id: id(), type: 'raw', text }))
)

const meta: fc.Arbitrary<MetaEntry[] | null> = fc.option(
  fc.uniqueArray(fc.record({ key: fc.constantFrom('title', 'date', 'cover_title', 'author', 'x_key'), value: fc.oneof(phrase, fc.constant('')) }), {
    selector: (e) => e.key, maxLength: 5
  })
)

const doc: fc.Arbitrary<PressDoc> = fc.record({
  blocks: fc.array(block, { minLength: 1, maxLength: 25 }),
  meta,
  eol: fc.constantFrom<'\n' | '\r\n'>('\n', '\r\n'),
  bom: fc.boolean(),
  finalNewline: fc.boolean()
}).map(({ blocks, meta: m, eol, bom, finalNewline }) => ({
  version: 1, path: null, eol, bom, finalNewline, meta: m ?? [], metaSrc: null, blocks
}))

describe('generated documents', () => {
  it('read back as written', () => {
    fc.assert(fc.property(doc, (d) => {
      const text = serializeTg(d)
      const back = parseTg(text)
      const want = bareDoc(d)
      const got = bareDoc(back)
      if (!text.includes('\n')) got.eol = want.eol // nothing to tell the line ending from
      expect(got).toEqual(want)
      expect(serializeTg(back)).toBe(text)
    }), { numRuns: 2000 })
  })
})

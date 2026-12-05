// Blanking the outlines of glyphs a redacted file no longer draws: the kept glyphs (and the parts a composite glyph
// is built from) stay exactly as they were, the rest become empty, and a font whose licence forbids subsetting is
// left alone.

import { readFileSync } from 'node:fs'
import fontkit from '@cantoo/fontkit'
import { describe, expect, it } from 'vitest'
import { blankGlyphs } from '@shared/pdf/fontTrim'
import { LIBERATION_SANS } from './content/fixtures'

type Font = { numGlyphs: number; glyphForCodePoint(c: number): { id: number }; getGlyph(id: number): { path: { commands: unknown[] }; advanceWidth: number } }
const open = (b: Uint8Array): Font => fontkit.create(Buffer.from(b)) as unknown as Font
const commands = (f: Font, id: number): number => f.getGlyph(id).path.commands.length

describe('blankGlyphs', () => {
  const ttf = new Uint8Array(readFileSync(LIBERATION_SANS))
  const full = open(ttf)
  const id = (ch: string): number => full.glyphForCodePoint(ch.codePointAt(0) as number).id

  it('empties every glyph but the kept ones and what they are built from', () => {
    const keep = new Set([id('Ä'), id('x')])
    const out = blankGlyphs(ttf, keep) as Uint8Array
    expect(out).toBeInstanceOf(Uint8Array)
    const f = open(out)
    expect(f.numGlyphs).toBe(full.numGlyphs)
    for (const ch of ['Ä', 'x']) expect(commands(f, id(ch))).toBe(commands(full, id(ch)))
    for (const ch of ['B', 'Z', 'q', '7']) expect(commands(f, id(ch)), ch).toBe(0)
    // Ä is built from A and a dieresis, so A keeps its outline.
    expect(commands(f, id('A'))).toBe(commands(full, id('A')))
    // Advance widths of blanked glyphs go too; kept ones stay.
    expect(f.getGlyph(id('B')).advanceWidth).toBe(0)
    expect(f.getGlyph(id('x')).advanceWidth).toBe(full.getGlyph(id('x')).advanceWidth)
    expect(out.length).toBeLessThan(ttf.length)
  })

  it('leaves a font alone when its licence forbids subsetting, or when it is not a TrueType font', () => {
    const copy = ttf.slice()
    const v = new DataView(copy.buffer)
    for (let i = 0; i < v.getUint16(4); i++) {
      const rec = 12 + 16 * i
      if (String.fromCharCode(...copy.subarray(rec, rec + 4)) === 'OS/2') v.setUint16(v.getUint32(rec + 8) + 8, 0x0100)
    }
    expect(blankGlyphs(copy, new Set([id('x')]))).toBeUndefined()
    expect(blankGlyphs(new Uint8Array([1, 2, 3, 4, 5, 6]), new Set([1]))).toBeUndefined()
  })
})

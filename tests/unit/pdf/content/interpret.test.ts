// The interpreter against pdf.js: glyph positions and widths for the base-14 fonts, rotated and cm-scaled text,
// Tc, Tw, Tz, Ts, TJ kerning, ' and ", Type0 Identity-H, picture and form boxes, the 46-page guide, and the
// pattern and soft-mask flags.

import { readFileSync } from 'node:fs'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { interpret, readPageContent } from '@shared/pdf/content'
import type { Glyph, PageModel } from '@shared/pdf/content'
import { extractItems, findImages, type TextItem } from '@shared/pdf/text'
import { GUIDE_PDF, png } from '../helpers'
import { pdfWith } from './fixtures'

function model(doc: PDFDocument, n = 0, forms: 'box' | 'enter' = 'box'): PageModel {
  const c = readPageContent(doc.getPage(n))
  if ('ok' in c) throw new Error(c.why)
  const m = interpret(c, doc.context, { forms })
  if ('ok' in m) throw new Error(m.why)
  return m
}

/** A glyph's origin, direction, advance and own width (its advance without Tc and Tw) in user space. */
function geometry(m: PageModel, g: Glyph): { x: number; y: number; dx: number; dy: number; adv: number; own: number } {
  const th = m.stateBefore(g.op).text.Th
  const len = Math.hypot(g.trm[0], g.trm[1])
  const scale = len / (g.size * th)
  return { x: g.trm[4], y: g.trm[5], dx: g.trm[0] / len, dy: g.trm[1] / len, adv: g.advance * scale, own: (g.font.width(g.code) / 1000) * len }
}

/**
 * Checks that every pdf.js item (other than blank ones) starts at an F1 glyph and ends where some following F1
 * glyph ends. pdf.js splits runs at wide spaces and joins runs across small gaps, so starts and ends are compared,
 * not counts. pdf.js leaves the last glyph's Tc out of an item's width, so an item may end at a glyph's own width.
 * Returns the items that didn't match.
 */
function unmatched(m: PageModel, items: TextItem[], tol = 0.05, widths = true): string[] {
  const geo = m.glyphs.map((g) => geometry(m, g))
  const bad: string[] = []
  for (const it of items) {
    if (!it.str.trim()) continue
    const i = geo.findIndex((p) => Math.abs(p.x - it.x) < tol && Math.abs(p.y - it.y) < tol)
    if (i < 0) {
      bad.push(`no glyph at the start of "${it.str}" (${it.x.toFixed(3)}, ${it.y.toFixed(3)})`)
      continue
    }
    if (!widths) continue
    const p = geo[i]
    const ex = it.x + (it.w ?? 0) * p.dx
    const ey = it.y + (it.w ?? 0) * p.dy
    let found = false
    for (let k = i; k < geo.length && k < i + 4 * it.str.length + 8; k++) {
      const q = geo[k]
      const ends = (d: number): boolean => Math.abs(q.x + d * q.dx - ex) < tol && Math.abs(q.y + d * q.dy - ey) < tol
      if (ends(q.adv) || ends(q.own)) {
        found = true
        break
      }
    }
    if (!found) bad.push(`"${it.str}" at (${it.x.toFixed(3)}, ${it.y.toFixed(3)}) is ${it.w?.toFixed(3)} wide; no glyph ends there`)
  }
  return bad
}

describe('glyphs against pdf.js', () => {
  it('places Helvetica, Times and Courier text with Tc, Tw, Tz, Ts, TJ kerning, \' and ", rotation and cm scaling', async () => {
    const { bytes, doc } = await pdfWith({ F1: StandardFonts.Helvetica, F2: StandardFonts.TimesRoman, F3: StandardFonts.Courier }, () =>
      [
        'q BT /F1 12 Tf 72 700 Td (Hello world, plain) Tj ET Q',
        'q BT /F2 11 Tf 2 Tc 72 680 Td (Spaced out letters) Tj ET Q',
        'q BT /F3 10 Tf 6 Tw 72 660 Td (word space here) Tj ET Q',
        'q BT /F1 12 Tf 150 Tz 72 640 Td (Wide text) Tj ET Q',
        'q BT /F1 12 Tf 5 Ts 72 620 Td (Risen) Tj ET Q',
        'q BT /F1 12 Tf 72 600 Td [(AV) -120 (A) 80 (Wa) -40 (ter)] TJ ET Q',
        'q BT /F2 12 Tf 14 TL 72 580 Td (first) Tj (second) \' 3 1 (third) " ET Q',
        'q BT /F1 12 Tf 0.866 0.5 -0.5 0.866 300 300 Tm (Rotated thirty) Tj ET Q',
        'q 2 0 0 1.5 10 10 cm BT /F3 9 Tf 40 300 Td (Scaled by cm) Tj ET Q',
        'q BT /F2 10 Tf 0 1 -1 0 500 100 Tm 1 Tc 3 Tw 80 Tz (Up the side) Tj ET Q'
      ].join('\n')
    )
    const m = model(doc)
    expect(m.glyphs.map((g) => g.text).join('')).toBe(
      'Hello world, plainSpaced out lettersword space hereWide textRisenAVAWaterfirstsecondthirdRotated thirtyScaled by cmUp the side'
    )
    const items = await extractItems(bytes)
    expect(items.length).toBeGreaterThan(10)
    expect(unmatched(m, items)).toEqual([])
    // Rise moves the baseline; the third line of ' and " sits two leadings down.
    expect(m.glyphs.find((g) => g.text === 'R')?.trm[5]).toBeCloseTo(625, 6)
    expect(m.glyphs.filter((g) => g.text === 'd').map((g) => g.trm[5])).toContain(552)
  })

  it('places a Type0 Identity-H font', async () => {
    const { bytes, doc } = await pdfWith({ F1: 'Type0' }, (enc) => `BT /F1 12 Tf 72 700 Td ${enc('F1', 'Type zero text')} Tj 0 -20 Td [${enc('F1', 'Kern')} -300 ${enc('F1', 'ed')}] TJ ET`)
    const m = model(doc)
    expect(m.glyphs.map((g) => g.text).join('')).toBe('Type zero textKerned')
    expect(m.glyphs.every((g) => g.len === 2)).toBe(true)
    expect(unmatched(m, await extractItems(bytes))).toEqual([])
  })

  it('gives each glyph a box from descent to ascent and across its width', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 10 Tf 100 200 Td (AB) Tj ET')
    const [a, b] = model(doc).glyphs
    expect(a.box.x).toBeCloseTo(100, 9)
    expect(a.box.y).toBeCloseTo(200 - 2.07, 9)
    expect(a.box.h).toBeCloseTo(7.18 + 2.07, 9)
    expect(a.box.w).toBeCloseTo(6.67, 9)
    expect(b.box.x).toBeCloseTo(106.67, 9)
    expect(a.advance).toBeCloseTo(6.67, 9)
    expect([a.op, a.item, a.at, a.len, a.code, a.size, a.render]).toEqual([3, 0, 0, 1, 65, 10, 0])
  })

  it('starts every pdf.js item of the 46-page guide at an F1 glyph, with matching widths', async () => {
    const bytes = new Uint8Array(readFileSync(GUIDE_PDF))
    const doc = await PDFDocument.load(bytes, { updateMetadata: false })
    const items = await extractItems(bytes)
    const bad: string[] = []
    let checked = 0
    for (let n = 1; n <= doc.getPageCount(); n++) {
      const m = model(doc, n - 1)
      const mine = items.filter((i) => i.page === n)
      checked += mine.filter((i) => i.str.trim()).length
      bad.push(...unmatched(m, mine).map((b) => `page ${n}: ${b}`))
    }
    expect(checked).toBeGreaterThan(1000)
    expect(bad).toEqual([])
  }, 60_000)
})

describe('painted boxes', () => {
  it('gives picture boxes equal to findImages, and form boxes from BBox and Matrix', async () => {
    const { bytes, doc } = await pdfWith(
      {},
      () => 'q 200 0 0 100 50 600 cm /Im0 Do Q q 0 80 -60 0 400 500 cm /Im0 Do Q q 1 0 0 1 100 100 cm /Fm0 Do Q q 30 0 0 20 300 50 cm BI /W 2 /H 2 /BPC 8 /CS /G ID abcd EI Q',
      {
        resources: async (d) => {
          const img = await d.embedPng(png(4, 4))
          const form = d.context.register(
            d.context.flateStream('q 50 0 0 40 10 20 cm /Im0 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], Matrix: [2, 0, 0, 1, 5, 0], Resources: { XObject: { Im0: img.ref } } })
          )
          return { XObject: { Im0: img.ref, Fm0: form } }
        }
      }
    )
    const boxed = model(doc)
    const entered = model(doc, 0, 'enter')
    const found = await findImages(bytes)
    const pics = entered.painted.filter((p) => p.kind === 'image' || p.kind === 'inline-image').map((p) => p.box)
    expect(found).toHaveLength(4)
    for (const f of found) {
      expect(pics.some((p) => Math.abs(p.x - f.x) < 1e-6 && Math.abs(p.y - f.y) < 1e-6 && Math.abs(p.w - f.w) < 1e-6 && Math.abs(p.h - f.h) < 1e-6)).toBe(true)
    }
    const form = boxed.painted.find((p) => p.kind === 'form')
    expect(form).toMatchObject({ name: 'Fm0', op: 10, box: { x: 105, y: 100, w: 200, h: 100 } })
    expect(boxed.painted.filter((p) => p.kind === 'image')).toHaveLength(2)
    const inner = entered.painted.find((p) => p.form === 'Fm0' && p.kind === 'image')
    expect(inner?.op).toBe(10)
    expect([...boxed.used.XObject].sort()).toEqual(['Fm0', 'Im0'])
  })

  it('records fills, strokes and shadings, clipped where a clip is known', async () => {
    const { doc } = await pdfWith({}, () => '2 w 10 10 m 50 10 l 50 40 l S q 0 0 100 100 re W n 1 0 0 rg 20 20 30 30 re f /Sh0 sh Q /Sh0 sh')
    const m = model(doc)
    expect(m.painted.map((p) => p.kind)).toEqual(['stroke', 'fill', 'shading', 'shading'])
    expect(m.painted[0].box).toEqual({ x: 9, y: 9, w: 42, h: 32 })
    expect(m.painted[1].box).toEqual({ x: 20, y: 20, w: 30, h: 30 })
    expect(m.painted[2].box).toEqual({ x: 0, y: 0, w: 100, h: 100 })
    expect(m.painted[3].box.w).toBeGreaterThan(1e6)
    expect([...m.used.Shading]).toEqual(['Sh0'])
  })
})

describe('state, marks and flags', () => {
  it('flags a tiling-pattern fill, text in a pattern colour, and anything under a soft mask', async () => {
    const { doc } = await pdfWith(
      { F1: StandardFonts.Helvetica },
      () =>
        [
          '/Pattern cs /P0 scn 0 0 50 50 re f',
          '0 g 60 0 10 10 re f',
          '/CS0 cs /P0 scn BT /F1 12 Tf 72 700 Td (pat) Tj ET',
          '0.5 g BT /F1 12 Tf 72 680 Td (plain) Tj ET',
          'q /GS0 gs 0 0 5 5 re f BT /F1 12 Tf 72 660 Td (masked) Tj ET Q',
          '0 0 6 6 re f',
          'q /GS1 gs 0 0 7 7 re f Q'
        ].join('\n'),
      {
        resources: (d) => {
          const cell = d.context.register(d.context.flateStream('0 0 5 5 re f', { Type: 'Pattern', PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: {} }))
          const group = d.context.register(d.context.flateStream('0 0 1 1 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Group: { S: 'Transparency', CS: 'DeviceGray' } }))
          return {
            Pattern: { P0: cell },
            ColorSpace: { CS0: d.context.obj(['Pattern']) },
            ExtGState: { GS0: d.context.obj({ Type: 'ExtGState', SMask: { Type: 'Mask', S: 'Luminosity', G: group } }), GS1: d.context.obj({ Type: 'ExtGState', SMask: 'None' }) }
          }
        }
      }
    )
    const m = model(doc)
    expect(m.painted.map((p) => [p.box.w, p.pattern, p.smask])).toEqual([
      [50, true, false],
      [10, false, false],
      [5, false, true],
      [6, false, false],
      [7, false, false]
    ])
    const by = (t: string): Glyph[] => m.glyphs.filter((g) => t.includes(g.text))
    expect(m.glyphs.slice(0, 3).every((g) => g.pattern && !g.smask)).toBe(true)
    expect(m.glyphs.slice(3, 8).some((g) => g.pattern || g.smask)).toBe(false)
    expect(m.glyphs.slice(8).every((g) => g.smask && !g.pattern)).toBe(true)
    expect(by('p').length).toBeGreaterThan(0)
    expect([...m.used.Pattern]).toEqual(['P0'])
    expect([...m.used.ColorSpace]).toEqual(['CS0'])
    expect([...m.used.ExtGState].sort()).toEqual(['GS0', 'GS1'])
  })

  it('keeps the state before every op and the marked-content spans', async () => {
    const { doc } = await pdfWith(
      { F1: StandardFonts.Helvetica },
      () => '/P <</MCID 4>> BDC q 2 0 0 2 0 0 cm BT /F1 12 Tf 3 Tc 10 20 Td /Span <</ActualText (fi)>> BDC (x) Tj EMC ET Q EMC /Artifact BMC 0 0 1 1 re f EMC /OC /MC0 BDC EMC',
      { resources: (d) => ({ Properties: { MC0: d.context.obj({ Type: 'OCG', Name: 'Layer' }) } }) }
    )
    const m = model(doc)
    const tj = m.ops.findIndex((o) => o.op === 'Tj')
    const st = m.stateBefore(tj)
    expect(st.ctm).toEqual([2, 0, 0, 2, 0, 0])
    expect(st.text).toMatchObject({ Tc: 3, size: 12, tm: [1, 0, 0, 1, 10, 20] })
    expect(st.text.font?.baseFont).toBe('Helvetica')
    expect(m.stateBefore(0).ctm).toEqual([1, 0, 0, 1, 0, 0])
    expect(m.glyphs[0].mcid).toBe(4)
    expect(m.marked.map((k) => [k.tag, k.begin, k.end, k.actualText])).toEqual([
      ['P', 0, 12, false],
      ['Span', 7, 9, true],
      ['Artifact', 13, 16, false],
      ['OC', 17, 18, false]
    ])
    expect(m.marked[3].named).toBe('MC0')
    expect([...m.used.Properties]).toEqual(['MC0'])
    expect(m.problems).toEqual([])
  })

  it('refuses text in a Type3 font or a missing font, and notes odd operators', async () => {
    const { doc } = await pdfWith({}, () => 'BT /F9 12 Tf (x) Tj ET', {
      resources: (d) => ({
        Font: {
          F9: d.context.obj({ Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 1, 1], FontMatrix: [0.001, 0, 0, 0.001, 0, 0], CharProcs: {}, Encoding: { Differences: [] }, FirstChar: 0, LastChar: 0, Widths: [0] })
        }
      })
    })
    const c = readPageContent(doc.getPage(0))
    if ('ok' in c) throw new Error(c.why)
    expect(interpret(c, doc.context)).toMatchObject({ ok: false, why: expect.stringMatching(/Type 3/) })
    const missing = interpret({ bytes: new TextEncoder().encode('BT /F5 9 Tf (x) Tj ET') }, doc.context)
    expect(missing).toMatchObject({ ok: false, why: expect.stringMatching(/missing/) })
    const odd = interpret({ bytes: new TextEncoder().encode('q zz Q Q BX yy EX /P BMC') }, doc.context)
    if ('ok' in odd) throw new Error(odd.why)
    expect(odd.problems).toHaveLength(3)
  })
})

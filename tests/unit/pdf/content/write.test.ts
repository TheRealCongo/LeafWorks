// The writer: dropping glyphs while the rest stay put (one TJ number per dropped run), no exponents, shared q/Q
// streams left alone, a rewrite that changes nothing drawing the same pixels, trimmed resources, new text and
// black boxes.

import { readFileSync } from 'node:fs'
import { PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { blackBoxes, dropGlyphs, interpret, parseOps, readPageContent, readStream, setPageContent, showText, splice, trimResources } from '@shared/pdf/content'
import type { Edit, Glyph, PageModel, PdfStr } from '@shared/pdf/content'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { pruneUnreachable } from '@shared/pdf/prune'
import { extractText } from '@shared/pdf/text'
import { GUIDE_PDF } from '../helpers'
import { pdfWith } from './fixtures'

const canvasModule = await import('@napi-rs/canvas').catch(() => null)
const text = (b: Uint8Array): string => String.fromCharCode(...b)
const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

function model(bytes: Uint8Array, doc: PDFDocument): PageModel {
  const m = interpret({ bytes, resources: doc.getPage(0).node.Resources() }, doc.context)
  if ('ok' in m) throw new Error(m.why)
  return m
}

function pageModel(doc: PDFDocument, n = 0): { bytes: Uint8Array; m: PageModel } {
  const c = readPageContent(doc.getPage(n))
  if ('ok' in c) throw new Error(c.why)
  return { bytes: c.bytes, m: model(c.bytes, doc) }
}

/** `count` glyphs of the page from the `from`th one, in drawing order. */
function pick(m: PageModel, from: number, count: number): Set<Glyph> {
  return new Set(m.glyphs.slice(from, from + count))
}

function edited(bytes: Uint8Array, m: PageModel, drop: Set<Glyph>): Uint8Array {
  const edits = dropGlyphs(m, drop)
  if ('ok' in edits) throw new Error(edits.why)
  return splice(bytes, edits as Edit[])
}

const sameBoxes = (a: Glyph[], b: Glyph[]): void => {
  expect(b.map((g) => g.text).join('')).toBe(a.map((g) => g.text).join(''))
  a.forEach((g, i) => {
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(b[i].box[k] - g.box[k])).toBeLessThan(1e-6)
  })
}

describe('dropGlyphs', () => {
  it('removes glyphs from Tj, TJ, \' and " while every following glyph keeps its box', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica, F2: StandardFonts.TimesRoman }, () =>
      [
        'BT /F1 12 Tf 72 700 Td 14 TL (Secret name here) Tj (after) Tj',
        '(quote line) \' 2 1 (dquote line) " [(next) -50 (op)] TJ ET',
        'BT /F2 10 Tf 0.9 0.2 -0.2 0.9 100 300 Tm 120 Tz 2 Ts (Rotated secret) Tj ( tail) Tj ET'
      ].join('\n')
    )
    const { bytes, m } = pageModel(doc)
    const all = m.glyphs.map((g) => g.text).join('')
    const drop = new Set<Glyph>()
    for (const word of ['name ', 'quote', 'dquote', 'secret']) {
      const at = all.indexOf(word)
      for (const g of m.glyphs.slice(at, at + word.length)) drop.add(g)
    }
    const out = edited(bytes, m, drop)
    const after = model(out, doc)
    sameBoxes(
      m.glyphs.filter((g) => !drop.has(g)),
      after.glyphs
    )
    expect(after.glyphs.map((g) => g.text).join('')).toBe('Secret hereafter line linenextopRotated  tail')
    // ' and " keep their line moves and their spacing settings.
    expect(text(out)).toMatch(/T\*\n\[.*\] TJ/)
    expect(text(out)).toMatch(/2 Tw\n1 Tc\nT\*\n/)
  })

  it('writes a run of dropped glyphs, with kerning numbers and a word space, as exactly one TJ number', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 3 Tw 1 Tc 110 Tz 72 700 Td [(Ab) -120 (c d) 50 (ef)] TJ (x) Tj ET')
    const { bytes, m } = pageModel(doc)
    expect(m.glyphs.map((g) => g.text).join('')).toBe('Abc defx')
    const out = edited(bytes, m, pick(m, 1, 4)) // "bc d"
    const tj = parseOps(out).find((o) => o.op === 'TJ')
    const arr = tj?.args[0] as (PdfStr | number)[]
    expect(arr).toHaveLength(3)
    expect(text((arr[0] as PdfStr).bytes)).toBe('A')
    expect(typeof arr[1]).toBe('number')
    expect(text((arr[2] as PdfStr).bytes)).toBe('ef')
    // The number moves the pen exactly as far as b, -120, c, space (with Tw), d and the 50 next to e did.
    const g = m.glyphs
    const d = g[1].advance + g[2].advance + g[3].advance + g[4].advance + (120 / 1000) * 12 * 1.1 + (-50 / 1000) * 12 * 1.1
    expect(arr[1] as number).toBeCloseTo(-(d * 1000) / (12 * 1.1), 5)
    sameBoxes([g[0], g[5], g[6], g[7]], model(out, doc).glyphs)
  })

  it('writes no number with an exponent', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Courier }, () => 'BT /F1 0.0000001 Tf 0.000000001 Tc 72 700 Td (abc) Tj ET BT /F1 90000 Tf 1000000 Tw 0 0 Td (x yz) Tj ET')
    const { m } = pageModel(doc)
    const edits = dropGlyphs(m, new Set([m.glyphs[1], m.glyphs[4]])) as Edit[]
    expect(edits).toHaveLength(2)
    for (const e of edits) expect(text(e.bytes)).not.toMatch(/\d[eE][+-]?\d/)
  })

  it('refuses text at horizontal scale zero', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Courier }, () => 'BT /F1 12 Tf 0 Tz 72 700 Td (abc) Tj ET')
    const c = readPageContent(doc.getPage(0))
    if ('ok' in c) throw new Error(c.why)
    const m = interpret(c, doc.context)
    expect(m).toMatchObject({ ok: false })
  })

  it('handles a Type0 Identity-H font (2-byte codes)', async () => {
    const { doc } = await pdfWith({ F1: 'Type0' }, (e) => `BT /F1 12 Tf 72 700 Td ${e('F1', 'Call Agent Kim')} Tj ET`)
    const { bytes, m } = pageModel(doc)
    const out = edited(bytes, m, pick(m, 11, 3))
    const after = model(out, doc)
    expect(after.glyphs.map((g) => g.text).join('')).toBe('Call Agent ')
    sameBoxes(m.glyphs.slice(0, 11), after.glyphs)
  })
})

describe('writing pages', () => {
  it('leaves other pages’ shared q/Q streams untouched', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td (page one secret) Tj ET', { more: ['BT /F1 12 Tf 72 700 Td (page two) Tj ET'] })
    const font = await doc.embedFont(StandardFonts.Helvetica)
    for (const p of doc.getPages()) p.drawText('stamp', { x: 10, y: 10, font, size: 9 })
    const loaded = await PDFDocument.load(await doc.save(), { updateMetadata: false })
    const [p1, p2] = loaded.getPages()
    const refs2 = (p2.node.Contents() as PDFArray).asArray().map((r) => r.toString())
    const bytes2 = refs2.map((_, i) => text(readStream(loaded.context.lookup((p2.node.Contents() as PDFArray).get(i)) as never) as Uint8Array))
    const shared = (p1.node.Contents() as PDFArray).asArray().map((r) => r.toString()).filter((r) => refs2.includes(r))
    expect(shared.length).toBeGreaterThanOrEqual(2)

    const { bytes, m } = pageModel(loaded)
    const at = m.glyphs.map((g) => g.text).join('').indexOf('secret')
    setPageContent(p1, edited(bytes, m, pick(m, at, 6)))
    pruneUnreachable(loaded)
    const saved = await loaded.save()
    const back = await PDFDocument.load(saved, { updateMetadata: false })
    const q2 = back.getPage(1).node.Contents() as PDFArray
    expect(q2.asArray().map((r) => r.toString())).toEqual(refs2)
    expect(q2.asArray().map((r) => text(readStream(back.context.lookup(r) as never) as Uint8Array))).toEqual(bytes2)
    const pages = await extractText(saved)
    expect(pages[0].text).toBe('page one\nstamp')
    expect(pages[1].text).toBe('page two\nstamp')
  })

  it.skipIf(!canvasModule)('draws the same pixels after a rewrite that removes nothing', async () => {
    const original = new Uint8Array(readFileSync(GUIDE_PDF))
    const doc = await PDFDocument.load(original, { updateMetadata: false })
    for (const n of [0, 3]) {
      const c = readPageContent(doc.getPage(n))
      if ('ok' in c) throw new Error(c.why)
      const m = model(c.bytes, doc)
      setPageContent(doc.getPage(n), splice(c.bytes, (dropGlyphs(m, new Set()) as Edit[]) ?? []))
    }
    pruneUnreachable(doc)
    const rewritten = await doc.save()
    for (const n of [1, 4]) expect(Buffer.from(await pixels(rewritten, n)).equals(Buffer.from(await pixels(original, n)))).toBe(true)
  })

  it('trims a page’s resources to the names in use without touching the shared dictionary', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica, F2: StandardFonts.Courier }, () => 'q /GS0 gs BT /F1 9 Tf (x) Tj ET Q', {
      resources: (d) => ({ ExtGState: { GS0: d.context.obj({ CA: 1 }), GS1: d.context.obj({ CA: 0.5 }) } })
    })
    const page = doc.getPage(0)
    const before = page.node.Resources() as PDFDict
    const shared = before.toString()
    before.set(PDFName.of('ProcSet'), doc.context.obj(['PDF', 'Text']))
    const { m } = pageModel(doc)
    trimResources(page, m.used)
    const after = page.node.Resources() as PDFDict
    expect(after).not.toBe(before)
    expect((after.lookup(PDFName.of('Font')) as PDFDict).keys().map((k) => k.decodeText())).toEqual(['F1'])
    expect((after.lookup(PDFName.of('ExtGState')) as PDFDict).keys().map((k) => k.decodeText())).toEqual(['GS0'])
    expect(after.lookup(PDFName.of('ProcSet'))).toBeDefined()
    expect(after.lookup(PDFName.of('XObject'))).toBeUndefined()
    before.delete(PDFName.of('ProcSet'))
    expect(before.toString()).toBe(shared)
  })

  it('keeps the names a form without resources of its own draws with', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica, F2: StandardFonts.Courier }, () => '/Fm0 Do', {
      resources: (d) => ({ XObject: { Fm0: d.context.register(d.context.flateStream('BT /F2 9 Tf (x) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] })) } })
    })
    const { m } = pageModel(doc)
    expect(m.glyphs).toHaveLength(0)
    trimResources(doc.getPage(0), m.used)
    const fonts = doc.getPage(0).node.Resources()?.lookup(PDFName.of('Font')) as PDFDict
    expect(fonts.keys().map((k) => k.decodeText())).toEqual(['F2'])
  })

  it('draws new text at a text state and puts the state back', async () => {
    const { doc } = await pdfWith({ F1: StandardFonts.Helvetica, F2: StandardFonts.Courier }, () => 'BT /F1 12 Tf 2 Tc 72 700 Td (ab) Tj (cd) Tj ET')
    const { bytes, m } = pageModel(doc)
    const second = m.ops.findIndex((o, i) => o.op === 'Tj' && i > 4)
    const at = m.stateBefore(second).text
    // Replace "cd" with "XYZ" in Courier, then move on by what "cd" took, minus what XYZ took.
    const was = m.glyphs[2].advance + m.glyphs[3].advance
    const now = 3 * 0.6 * 12
    const insert: Edit = { s: m.ops[second].s, e: m.ops[second].e, bytes: showText(at, { name: 'F2', size: 12 }, enc('XYZ'), was - now) }
    const out = splice(bytes, [insert])
    const after = model(out, doc)
    expect(after.glyphs.map((g) => g.text).join('')).toBe('abXYZ')
    expect(after.glyphs[2].box.x).toBeCloseTo(m.glyphs[2].box.x, 6)
    expect(after.glyphs[3].trm[4] - after.glyphs[2].trm[4]).toBeCloseTo(7.2, 6)
    const end = after.stateBefore(after.ops.length - 1).text
    expect(end.font?.name).toBe('F1')
    expect(end.Tc).toBe(2)
    expect(end.tm[4]).toBeCloseTo(m.stateBefore(m.ops.length - 1).text.tm[4], 6)
  })

  it('writes black boxes', () => {
    expect(text(blackBoxes([{ x: 1, y: 2.5, w: 30, h: 1e-9 }]))).toBe('q 0 g\n1 2.5 30 0 re\nf\nQ\n')
    expect(blackBoxes([])).toHaveLength(0)
  })
})

/** The RGBA pixels pdf.js draws for a page at 1.5x. */
function pixels(bytes: Uint8Array, pageNo: number): Promise<Uint8ClampedArray> {
  return withPdfJs(bytes, {}, async (doc, lib) => {
    const { createCanvas } = canvasModule as NonNullable<typeof canvasModule>
    const page = await doc.getPage(pageNo)
    const viewport = page.getViewport({ scale: 1.5 })
    const canvas = createCanvas(Math.round(viewport.width), Math.round(viewport.height))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvas: canvas as never, canvasContext: ctx as never, viewport, annotationMode: lib.AnnotationMode.DISABLE }).promise
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data
  })
}

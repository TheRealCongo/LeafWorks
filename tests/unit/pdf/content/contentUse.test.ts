// contentUse: the fonts a document draws with (codes, render modes, embedding, Unicode coverage) across pages, forms,
// annotation appearances and Type3 glyph procedures, and the problems a converter must know about.

import { readFileSync } from 'node:fs'
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { contentUse } from '@shared/pdf/content'
import type { UsedFont } from '@shared/pdf/content'
import { GUIDE_PDF } from '../helpers'
import { pdfWith } from './fixtures'

const base = (u: UsedFont): string => u.dict.lookup(PDFName.of('BaseFont'))?.toString() ?? ''

describe('contentUse', () => {
  it('lists fonts with their codes and render modes, and the problems', async () => {
    const { doc } = await pdfWith(
      { F1: StandardFonts.Helvetica, F2: 'Type0', F3: StandardFonts.Courier },
      (enc) =>
        [
          'BT /F1 12 Tf 72 700 Td (Hi) Tj ET',
          `BT 3 Tr /F2 12 Tf 72 680 Td [${enc('F2', 'ok')}] TJ ET`,
          'q /Fm0 Do Q',
          'BT /F9 12 Tf (A) Tj ET',
          'q 10 0 0 10 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /LZW ID \x80\x0b\x60\x50\x22\x0c\x0c\x85\x01 EI Q',
          'PS',
          'zz',
          'BX yy EX'
        ].join('\n'),
      {
        resources: (d) => {
          const ctx = d.context
          const proc = ctx.register(ctx.flateStream('BT /F3 9 Tf (proc) Tj ET'))
          const t3 = ctx.obj({
            Type: 'Font',
            Subtype: 'Type3',
            FontBBox: [0, 0, 1000, 1000],
            FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
            CharProcs: { a: proc },
            Encoding: { Type: 'Encoding', Differences: [65, 'a'] },
            FirstChar: 65,
            LastChar: 65,
            Widths: [500]
          })
          const form = ctx.register(ctx.flateStream('BT 1 Tr /F1 9 Tf (Form) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100] }))
          return { Font: { F9: t3 }, XObject: { Fm0: form } }
        }
      }
    )
    // An annotation whose appearance draws with a font of its own.
    const ctx = doc.context
    const font = await doc.embedFont(StandardFonts.TimesRoman)
    await doc.flush()
    const ap = ctx.register(ctx.flateStream('BT /T1 8 Tf (note) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 20], Resources: { Font: { T1: font.ref } } }))
    const annot = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [0, 0, 50, 20], AP: { N: ap } }))
    doc.getPage(0).node.set(PDFName.of('Annots'), ctx.obj([annot]))

    const { fonts, problems } = contentUse(doc)
    const by = (name: string): UsedFont | undefined => fonts.find((u) => base(u).includes(name))
    const helv = by('Helvetica')
    expect([...(helv?.codes ?? [])].sort((a, b) => a - b)).toEqual([...'FHimor'].map((c) => c.charCodeAt(0)).sort((a, b) => a - b))
    expect([...(helv?.renderModes ?? [])].sort()).toEqual([0, 1])
    expect(helv?.embedded).toBe(false)
    expect(helv?.unicodeComplete).toBe(true)
    expect(helv?.ref).toBeDefined()

    const t0 = by('LiberationSans')
    expect(t0?.codes.size).toBe(2)
    expect([...(t0?.renderModes ?? [])]).toEqual([3])
    expect(t0?.embedded).toBe(true)
    expect(t0?.unicodeComplete).toBe(true)

    const t3 = fonts.find((u) => u.dict.lookup(PDFName.of('Subtype'))?.toString() === '/Type3')
    expect(t3?.info).toMatchObject({ ok: false })
    expect([...(t3?.codes ?? [])]).toEqual([65])
    expect(t3?.embedded).toBe(true)
    expect(t3?.unicodeComplete).toBe(false)
    expect([...(by('Courier')?.codes ?? [])].length).toBe(4) // drawn inside the Type3 glyph procedure
    expect([...(by('Times')?.codes ?? [])].length).toBe(4) // drawn in the annotation's appearance

    expect(problems.map((p) => [p.kind, p.page])).toEqual([
      ['type3', 1],
      ['lzw-inline-image', 1],
      ['ps-operator', 1],
      ['undefined-operator', 1]
    ])
    expect(problems.find((p) => p.kind === 'undefined-operator')?.why).toMatch(/zz/)
  })

  it('reads the guide: embedded TrueType subsets with full Unicode, Helvetica not embedded, no problems', async () => {
    const doc = await PDFDocument.load(readFileSync(GUIDE_PDF), { updateMetadata: false })
    const { fonts, problems } = contentUse(doc)
    expect(problems).toEqual([])
    expect(fonts.length).toBeGreaterThanOrEqual(6)
    // A font chosen with Tf is listed even when it then draws nothing (its codes are empty).
    expect(fonts.filter((u) => u.codes.size > 0).length).toBeGreaterThanOrEqual(5)
    for (const u of fonts) {
      expect(u.unicodeComplete).toBe(true)
      expect(u.embedded).toBe(!base(u).includes('Helvetica'))
    }
  })

  it('marks a stream that can’t be decoded', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false })
    const page = doc.addPage()
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.stream('xx', { Filter: 'JBIG2Decode' })))
    expect(contentUse(doc).problems).toMatchObject([{ kind: 'undecodable', page: 1 }])
  })
})

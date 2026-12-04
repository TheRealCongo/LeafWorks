import { afterEach, describe, expect, it } from 'vitest'
import { allows, embedRights, METRIC_SUBSTITUTES, parseFontName, resolveFont, setFontSource, type ResolvedFont } from '@shared/pdf/fonts'
import { BUNDLED, memorySource } from './fontHelpers'

afterEach(() => setFontSource(null))

/** U+0378, a code point no font has (it is unassigned). */
const UNASSIGNED = String.fromCodePoint(0x378)

describe('embedRights', () => {
  it('reads each fsType the way the font maker means it', () => {
    expect(embedRights(0)).toMatchObject({ rights: 'edit', subset: true })
    expect(embedRights(0x2)).toMatchObject({ rights: 'never', subset: true })
    expect(embedRights(0x4)).toMatchObject({ rights: 'print', subset: true })
    expect(embedRights(0x8)).toMatchObject({ rights: 'edit', subset: true })
    expect(embedRights(0x100)).toMatchObject({ rights: 'edit', subset: false })
    expect(embedRights(0x200)).toMatchObject({ rights: 'never' })
    expect(embedRights(0x8 | 0x200).rights).toBe('never')
    expect(embedRights(0x4 | 0x100)).toMatchObject({ rights: 'print', subset: false })
  })

  it('lets the least restrictive usage bit win when an old font sets several', () => {
    expect(embedRights(0x2 | 0x4).rights).toBe('print')
    expect(embedRights(0x2 | 0x8).rights).toBe('edit')
    expect(embedRights(0x2 | 0x4 | 0x8).rights).toBe('edit')
  })

  it('takes fontkit\'s decoded form, and counts a font without an OS/2 table as installable', () => {
    expect(embedRights({ noEmbedding: false, viewOnly: true, editable: false, noSubsetting: true, bitmapOnly: false })).toMatchObject({ rights: 'print', subset: false })
    expect(embedRights({ noEmbedding: true }).rights).toBe('never')
    expect(embedRights(undefined)).toMatchObject({ rights: 'edit', subset: true })
    expect(embedRights(null).rights).toBe('edit')
    expect(embedRights(0x2).why).toMatch(/doesn't allow it to be embedded/)
  })

  it('allows print-only fonts for output and never for editing', () => {
    expect([allows('edit', 'edit'), allows('edit', 'output')]).toEqual([true, true])
    expect([allows('print', 'edit'), allows('print', 'output')]).toEqual([false, true])
    expect([allows('never', 'edit'), allows('never', 'output')]).toEqual([false, false])
  })
})

describe('parseFontName', () => {
  it('reads the family and style from the names PDFs use', () => {
    expect(parseFontName('ABCDEF+Arial-BoldItalicMT')).toEqual({ family: 'Arial', bold: true, italic: true })
    expect(parseFontName('Arial,Bold')).toEqual({ family: 'Arial', bold: true, italic: false })
    expect(parseFontName('Helvetica-Oblique')).toEqual({ family: 'Helvetica', bold: false, italic: true })
    expect(parseFontName('TimesNewRomanPS-BoldMT')).toEqual({ family: 'Times New Roman', bold: true, italic: false })
    expect(parseFontName('CourierNewPSMT')).toEqual({ family: 'Courier New', bold: false, italic: false })
    expect(parseFontName('ArialMT')).toEqual({ family: 'Arial', bold: false, italic: false })
    expect(parseFontName('Times-Roman')).toEqual({ family: 'Times', bold: false, italic: false })
  })

  it('maps the common fonts to their Liberation stand-ins', () => {
    expect(METRIC_SUBSTITUTES).toMatchObject({
      Arial: 'Liberation Sans',
      Helvetica: 'Liberation Sans',
      'Times New Roman': 'Liberation Serif',
      Times: 'Liberation Serif',
      'Courier New': 'Liberation Mono',
      Courier: 'Liberation Mono',
      'Arial Narrow': 'Liberation Sans Narrow'
    })
  })
})

describe('resolveFont', () => {
  const pc = (): ReturnType<typeof memorySource> =>
    memorySource([
      ...BUNDLED,
      { family: 'Arial', file: 'LiberationSans-Regular.ttf', fsType: 0x2 },
      { family: 'Times New Roman', file: 'LiberationSerif-Regular.ttf', fsType: 0x4 },
      { family: 'Times New Roman', file: 'LiberationSerif-Bold.ttf', bold: true, fsType: 0x4 },
      { family: 'Courier New', file: 'LiberationMono-Regular.ttf', fsType: 0x100 },
      { family: 'Book Antiqua', file: 'LiberationSerif-Italic.ttf', italic: true, fsType: 0x8 }
    ])
  const ok = (r: ResolvedFont | { missing: string }): ResolvedFont => {
    if ('missing' in r) throw new Error(`missing ${r.missing}`)
    return r
  }

  it('gives a restricted font\'s Liberation substitute, and says why', async () => {
    setFontSource(pc())
    const r = ok(await resolveFont({ family: 'Arial', text: 'Hello', use: 'output' }))
    expect([r.how, r.face.family, r.face.source]).toEqual(['substitute', 'Liberation Sans', 'bundled'])
    expect(r.why).toMatch(/Arial can't be used: its maker doesn't allow it to be embedded/)
  })

  it('keeps a view-only font for output and substitutes it for editing', async () => {
    setFontSource(pc())
    const out = ok(await resolveFont({ baseFont: 'TimesNewRomanPS-BoldMT', text: 'Report', use: 'output' }))
    expect([out.how, out.face.family, out.face.weight, out.rights]).toEqual(['exact', 'Times New Roman', 700, 'print'])
    const edit = ok(await resolveFont({ baseFont: 'TimesNewRomanPS-BoldMT', text: 'Report', use: 'edit' }))
    expect([edit.how, edit.face.family, edit.face.weight, edit.face.source]).toEqual(['substitute', 'Liberation Serif', 700, 'bundled'])
  })

  it('embeds a no-subsetting font whole', async () => {
    setFontSource(pc())
    const r = ok(await resolveFont({ family: 'Courier New', text: 'x = 1', use: 'edit' }))
    expect([r.how, r.subset, r.bytes.length > 100_000]).toEqual(['exact', false, true])
  })

  it('uses an installed family that allows editing as it is', async () => {
    setFontSource(pc())
    const r = ok(await resolveFont({ family: 'Book Antiqua', italic: true, text: 'Abc', use: 'edit' }))
    expect([r.how, r.rights, r.subset]).toEqual(['exact', 'edit', true])
  })

  it('finds a font that has the characters when none is asked for', async () => {
    setFontSource(pc())
    const r = ok(await resolveFont({ text: 'Ωmega Жанна', use: 'edit' }))
    expect([r.how, r.face.family]).toEqual(['coverage', 'Liberation Sans'])
    const bold = ok(await resolveFont({ text: 'Ωmega', bold: true, use: 'edit' }))
    expect(bold.face.postscriptName).toBe('LiberationSans-Bold')
  })

  it('names a character no font has', async () => {
    setFontSource(pc())
    expect(await resolveFont({ text: `ab${UNASSIGNED}c`, use: 'output' })).toEqual({ missing: UNASSIGNED })
    expect(await resolveFont({ family: 'Arial', text: UNASSIGNED, use: 'output', metricOnly: true })).toEqual({ missing: UNASSIGNED })
  })

  it('reads each face once to learn its characters', async () => {
    const src = pc()
    setFontSource(src)
    await resolveFont({ text: 'Ωmega', use: 'edit' })
    await resolveFont({ text: 'Жанна', use: 'edit' })
    expect(src.reads.filter((id) => id.startsWith('bundled:Liberation Sans-0')).length).toBe(3)
  })

  it('finds nothing without a font source, as before this layer', async () => {
    expect(await resolveFont({ text: 'Ω', use: 'output' })).toEqual({ missing: 'Ω' })
  })
})

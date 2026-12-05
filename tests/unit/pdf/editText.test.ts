// Edit text in place: lines built from the page's glyphs, and the rewrite that puts new words where a line was, in
// the line's own font, with the old words gone from the file and every other line where it was.

import { readFileSync } from 'node:fs'
import fontkit from '@cantoo/fontkit'
import { PDFDict, PDFDocument, PDFName, PDFStream, StandardFonts } from 'pdf-lib'
import { afterEach, describe, expect, it } from 'vitest'
import { interpret, readPageContent } from '@shared/pdf/content'
import { editTextLine, runsPast, textLines, type TextLine } from '@shared/pdf/editText'
import { setFontSource } from '@shared/pdf/fonts'
import { extractItems } from '@shared/pdf/text'
import { GUIDE_PDF, fileHolds, pageTexts, pdfFixture } from './helpers'
import { BUNDLED, liberation, memorySource, withFsType } from './fontHelpers'
import { pdfWith } from './content/fixtures'

const guide = (): Uint8Array => new Uint8Array(readFileSync(GUIDE_PDF))

/** Every line but one is where it was, with the same text. */
function othersStay(before: TextLine[], after: TextLine[], edited: number): void {
  expect(after).toHaveLength(before.length)
  for (const l of before) {
    if (l.id === edited) continue
    const a = after[l.id]
    expect(a.text).toBe(l.text)
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(a.box[k] - l.box[k])).toBeLessThan(1e-3)
  }
}

describe('textLines', () => {
  it('groups the glyphs of text.pdf into its lines, with box, size and font', async () => {
    const lines = await textLines(pdfFixture('text.pdf'), 1)
    expect(lines.map((l) => l.text)).toEqual(['Field Notes', 'The quick brown fox jumps over the lazy dog.', 'Alpha paragraph: this page is about foxes and dogs.'])
    expect(lines[0]).toMatchObject({ id: 0, page: 1, size: 22, font: 'Helvetica-Bold' })
    expect(lines[1].box.x).toBeCloseTo(72, 3)
    expect(lines[1].box.y).toBeLessThan(660)
    expect(lines[1].box.y + lines[1].box.h).toBeGreaterThan(660)
  })

  it('splits a table row of the guide into its cells and keeps a wrapped sentence one line per row', async () => {
    const lines = (await textLines(guide(), 3)).map((l) => l.text)
    expect(lines).toContain('Media')
    expect(lines).toContain('Shift+1')
    expect(lines).toContain('Browse drives, copy camera cards, preview and log footage, organize bins, transcribe, find people,')
    expect(lines).toContain('keeps your media where it is; projects refer to files rather than copying them.')
  })

  it('leaves out invisible text and puts words placed apart with a pen move together with a space', async () => {
    const { bytes } = await pdfWith({ F1: StandardFonts.Helvetica }, () =>
      ['BT /F1 12 Tf 72 700 Td (Two) Tj 30 0 Td (words) Tj ET', 'BT 3 Tr /F1 12 Tf 72 600 Td (Hidden layer) Tj ET'].join('\n')
    )
    expect((await textLines(bytes, 1)).map((l) => l.text)).toEqual(['Two words'])
  })

  it('reads the same bytes once per page', async () => {
    const bytes = pdfFixture('text.pdf')
    expect(textLines(bytes, 2)).toBe(textLines(bytes, 2))
  })
})

describe('editTextLine', () => {
  it('reuses a WinAnsi base-14 font: the line reads the new words from the same start and the old ones leave the file', async () => {
    const bytes = pdfFixture('text.pdf')
    const before = await textLines(bytes, 2)
    const out = await editTextLine(bytes, 2, 3, 'Secret code: withdrawn')
    const after = await textLines(out, 2)
    expect(after[3].text).toBe('Secret code: withdrawn')
    expect(after[3].font).toBe('Helvetica')
    expect(after[3].box.x).toBeCloseTo(before[3].box.x, 3)
    expect(after[3].box.y).toBeCloseTo(before[3].box.y, 3)
    othersStay(before, after, 3)
    expect((await pageTexts(out))[1]).toContain('Secret code: withdrawn')
    expect(await fileHolds(out, 'TANGO-4471')).toBe(false)
    // Other pages are as they were.
    expect((await pageTexts(out))[0]).toBe((await pageTexts(bytes))[0])
  })

  it('pdf.js places the new words where the old line started', async () => {
    const bytes = pdfFixture('text.pdf')
    const out = await editTextLine(bytes, 1, 1, 'A slower fox.')
    const was = (await extractItems(bytes)).find((i) => i.str.startsWith('The quick'))!
    const now = (await extractItems(out)).find((i) => i.str.startsWith('A slower'))!
    expect(now.x).toBeCloseTo(was.x, 2)
    expect(now.y).toBeCloseTo(was.y, 2)
    expect(now.size).toBeCloseTo(was.size, 2)
  })

  it('reuses a ReportLab subset through its ToUnicode map, with the old words gone and the other lines in place', async () => {
    const bytes = guide()
    const before = await textLines(bytes, 3)
    const id = before.findIndex((l) => l.text.startsWith('keeps your media where it is;'))
    const out = await editTextLine(bytes, 3, id, 'keeps your media where it is.')
    const after = await textLines(out, 3)
    expect(after[id].text).toBe('keeps your media where it is.')
    expect(after[id].font).toBe(before[id].font)
    othersStay(before, after, id)
    expect((await pageTexts(out))[2]).not.toContain('copying them')
    expect(await fileHolds(out, 'rather than copying them')).toBe(false)
  })

  it('keeps text after the line in the same operator where it was, and drops ActualText over the line', async () => {
    const { bytes } = await pdfWith({ F1: StandardFonts.Helvetica }, () =>
      ['/Span << /ActualText (Old name) >> BDC BT /F1 12 Tf 72 700 Td [(Old name) -16000 (Value)] TJ ET EMC'].join('\n')
    )
    const before = await textLines(bytes, 1)
    expect(before.map((l) => l.text)).toEqual(['Old name', 'Value'])
    const out = await editTextLine(bytes, 1, 0, 'A much longer new name')
    const after = await textLines(out, 1)
    expect(after.map((l) => l.text)).toEqual(['A much longer new name', 'Value'])
    expect(after[1].box.x).toBeCloseTo(before[1].box.x, 3)
    expect(await fileHolds(out, 'Old name')).toBe(false)
  })

  it('an empty text removes the line; Tc and Tw around it are put back for what follows', async () => {
    const { bytes } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 2 Tc 3 Tw 72 700 Td (First line) Tj 0 -20 Td (Second line) Tj ET')
    const before = await textLines(bytes, 1)
    const gone = await textLines(await editTextLine(bytes, 1, 0, ''), 1)
    expect(gone.map((l) => l.text)).toEqual(['Second line'])
    const kept = await textLines(await editTextLine(bytes, 1, 0, 'Changed'), 1)
    expect(kept[1].text).toBe('Second line')
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(kept[1].box[k]).toBeCloseTo(before[1].box[k], 3)
  })

  it('with no fonts to fall back on, refuses a character the line’s font has no code for, naming it', async () => {
    await expect(editTextLine(pdfFixture('text.pdf'), 1, 1, 'Привет')).rejects.toThrow(/"П" \(U\+041F\)/)
  })

  it('refuses a line that is no longer there', async () => {
    await expect(editTextLine(pdfFixture('text.pdf'), 1, 99, 'x')).rejects.toThrow(/no longer on the page/)
  })
})

describe('runsPast', () => {
  it('says when the new words reach past where the old line ended, and not when they fit or the line is gone', async () => {
    const { bytes } = await pdfWith({ F1: StandardFonts.Helvetica }, () => 'BT /F1 12 Tf 72 700 Td [(Old name) -16000 (Value)] TJ ET')
    const [old] = await textLines(bytes, 1)
    expect(runsPast(old, await textLines(await editTextLine(bytes, 1, 0, 'A much longer new name'), 1))).toBe(true)
    expect(runsPast(old, await textLines(await editTextLine(bytes, 1, 0, 'New'), 1))).toBe(false)
    expect(runsPast(old, await textLines(await editTextLine(bytes, 1, 0, 'Old name'), 1))).toBe(false)
    expect(runsPast(old, await textLines(await editTextLine(bytes, 1, 0, ''), 1))).toBe(false)
  })
})

/** The fonts the page's glyphs are drawn in, by resource name, and what each name points to. */
async function fontsDrawn(bytes: Uint8Array): Promise<{ name: string; dict: PDFDict }[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const page = doc.getPage(0)
  const content = readPageContent(page)
  if ('ok' in content) throw new Error(content.why)
  const model = interpret(content, doc.context)
  if ('ok' in model) throw new Error(model.why)
  const names = [...new Set(model.glyphs.map((g) => g.font.name))]
  const fonts = page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict)
  return names.map((name) => ({ name, dict: fonts.lookup(PDFName.of(name), PDFDict) }))
}

const baseFont = (d: PDFDict): string => d.lookup(PDFName.of('BaseFont'), PDFName).decodeText()

describe('editTextLine with substitutes and font licences', () => {
  afterEach(() => setFontSource(null))

  it('draws a character missing from the line’s subset with Liberation Sans, as a Type0 subset with ToUnicode', async () => {
    setFontSource(memorySource(BUNDLED))
    const { bytes } = await pdfWith({ F1: 'Type0' }, (enc) => `BT /F1 14 Tf 72 700 Td ${enc('F1', 'Hello')} Tj ET`)
    const out = await editTextLine(bytes, 1, 0, 'Hello, Ж and Zed')
    expect((await textLines(out, 1))[0].text).toBe('Hello, Ж and Zed')
    const added = (await fontsDrawn(out)).find((f) => f.name !== 'F1')!
    expect(added).toBeDefined()
    expect(added.dict.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('Type0'))
    expect(baseFont(added.dict)).toMatch(/^LiberationSans/)
    expect(added.dict.lookup(PDFName.of('ToUnicode'))).toBeInstanceOf(PDFStream)
    expect((await pageTexts(out))[0]).toContain('Hello, Ж and Zed')
  })

  it('does not reuse an embedded font whose maker allows viewing and printing only (fsType 0x4); the edit falls back', async () => {
    setFontSource(memorySource(BUNDLED))
    const doc = await PDFDocument.create({ updateMetadata: false })
    doc.registerFontkit(fontkit)
    // Embedded whole: fontkit's subsets leave out the OS/2 table, and a program without one counts as installable.
    const viewOnly = await doc.embedFont(withFsType(liberation('LiberationSans-Regular.ttf'), 0x4), { subset: false })
    doc.addPage([612, 792]).drawText('Hello world', { x: 72, y: 700, size: 14, font: viewOnly })
    const bytes = await doc.save()
    const [own] = await fontsDrawn(bytes)
    const out = await editTextLine(bytes, 1, 0, 'Hello')
    expect((await textLines(out, 1))[0].text).toBe('Hello')
    const used = await fontsDrawn(out)
    expect(used.map((f) => f.name)).not.toContain(own.name)
    expect(baseFont(used[0].dict)).toMatch(/^LiberationSans/)
  })

  it('never embeds an installed face whose maker forbids embedding; its Liberation substitute is used', async () => {
    const src = memorySource([{ family: 'Helvetica', file: 'LiberationSans-Regular.ttf', fsType: 0x2 }, ...BUNDLED])
    setFontSource(src)
    const out = await editTextLine(pdfFixture('text.pdf'), 1, 1, 'Привет, fox')
    expect((await textLines(out, 1))[1].text).toBe('Привет, fox')
    expect(src.reads.some((id) => id.includes('Helvetica'))).toBe(false)
    const added = (await fontsDrawn(out)).filter((f) => /Liberation/.test(baseFont(f.dict)))
    expect(added).toHaveLength(1)
  })

  it('refuses a character no font has (an unassigned code point), naming it', async () => {
    setFontSource(memorySource(BUNDLED))
    await expect(editTextLine(pdfFixture('text.pdf'), 1, 1, 'Fox ͸')).rejects.toThrow(/U\+0378/)
  })
})

import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { setFontSource } from '@shared/pdf/fonts'
import { addField, fillForm, flattenForm, freeFieldName, listFields, readFieldProps, readTabOrder, refreshAppearances, setFieldProps, setTabOrder, type FormFieldInfo } from '@shared/pdf/forms'
import { hasCjkFont, mainFontSource, memorySource } from './fontHelpers'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { pdfInfo } from '@shared/pdf/info'
import { pageTexts, pdfFixture } from './helpers'

const fails = async (p: Promise<unknown>): Promise<PdfError> => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(PdfError)
    return e as PdfError
  }
  throw new Error('did not throw')
}

const byName = (fields: FormFieldInfo[], name: string): FormFieldInfo => fields.find((f) => f.name === name) as FormFieldInfo

/** A small form for the cases form.pdf doesn't have: a read-only field, a short field, a single-choice list. */
async function oddForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const page = doc.addPage([300, 300])
  const form = doc.getForm()
  const locked = form.createTextField('Locked')
  locked.setText('fixed')
  locked.enableReadOnly()
  locked.addToPage(page, { x: 10, y: 250, width: 100, height: 20 })
  const short = form.createTextField('Short')
  short.setMaxLength(5)
  short.addToPage(page, { x: 10, y: 220, width: 100, height: 20 })
  const single = form.createOptionList('Single')
  single.addOptions(['a', 'b', 'c'])
  single.addToPage(page, { x: 10, y: 150, width: 100, height: 60 })
  const open = form.createDropdown('Open')
  open.addOptions(['x', 'y'])
  open.enableEditing()
  open.addToPage(page, { x: 10, y: 120, width: 100, height: 20 })
  return doc.save()
}

describe('listFields', () => {
  it('lists every field with its type, value and options', async () => {
    const fields = await listFields(pdfFixture('form.pdf'))
    expect(fields.map((f) => [f.name, f.type])).toEqual([
      ['Full Name', 'text'],
      ['Notes', 'text'],
      ['Agree', 'checkbox'],
      ['Colour', 'radio'],
      ['Country', 'dropdown'],
      ['Skills', 'optionlist'],
      ['Submit', 'button'],
      ['Signature', 'signature']
    ])
    expect(byName(fields, 'Full Name').value).toBe('')
    expect(byName(fields, 'Agree').value).toBe(false)
    expect(byName(fields, 'Colour')).toMatchObject({ value: null, options: ['Red', 'Green', 'Blue'] })
    expect(byName(fields, 'Country')).toMatchObject({ value: null, options: ['Canada', 'France', 'Japan'] })
    expect(byName(fields, 'Skills')).toMatchObject({ value: [], options: ['Welding', 'Typing', 'Piloting'] })
    expect(fields.every((f) => f.readOnly === false)).toBe(true)
  })

  it('gives an empty list for a PDF with no form', async () => {
    expect(await listFields(pdfFixture('text.pdf'))).toEqual([])
  })
})

describe('fillForm', () => {
  const values = {
    'Full Name': 'Jane Doe',
    Notes: 'Line one\nLine two',
    Agree: true,
    Colour: 'Green',
    Country: 'France',
    Skills: ['Welding', 'Piloting']
  }

  it('fills every kind of field', async () => {
    const out = await fillForm(pdfFixture('form.pdf'), values)
    const fields = await listFields(out)
    expect(byName(fields, 'Full Name').value).toBe('Jane Doe')
    expect(byName(fields, 'Notes').value).toBe('Line one\nLine two')
    expect(byName(fields, 'Agree').value).toBe(true)
    expect(byName(fields, 'Colour').value).toBe('Green')
    expect(byName(fields, 'Country').value).toBe('France')
    expect(byName(fields, 'Skills').value).toEqual(['Welding', 'Piloting'])
    expect(fields).toHaveLength(8)
  })

  it('clears a field with null or an empty value, and unchecks with false', async () => {
    const filled = await fillForm(pdfFixture('form.pdf'), values)
    const out = await fillForm(filled, { 'Full Name': null, Agree: false, Colour: '', Country: null, Skills: [] })
    const fields = await listFields(out)
    expect([byName(fields, 'Full Name').value, byName(fields, 'Agree').value, byName(fields, 'Colour').value, byName(fields, 'Country').value]).toEqual(['', false, null, null])
    expect(byName(fields, 'Skills').value).toEqual([])
    expect(byName(fields, 'Notes').value).toBe('Line one\nLine two')
  })

  it('reads yes, no and on for a checkbox, and numbers for text', async () => {
    const out = await fillForm(pdfFixture('form.pdf'), { Agree: 'Yes', 'Full Name': 42 })
    expect(byName(await listFields(out), 'Agree').value).toBe(true)
    expect(byName(await listFields(out), 'Full Name').value).toBe('42')
    expect(byName(await listFields(await fillForm(out, { Agree: 'off' })), 'Agree').value).toBe(false)
    expect((await fails(fillForm(pdfFixture('form.pdf'), { Agree: 'maybe' }))).message).toBe('Field "Agree" is a checkbox; give it true or false.')
  })

  it('never changes its input', async () => {
    const input = pdfFixture('form.pdf')
    const copy = input.slice()
    await fillForm(input, values)
    expect(input).toEqual(copy)
  })

  it('refuses an unknown field name and lists the real ones', async () => {
    const e = await fails(fillForm(pdfFixture('form.pdf'), { 'Full Name': 'ok', Nmae: 'x' }))
    expect(e.code).toBe('field')
    expect(e.message).toBe('There is no field named "Nmae"; the fields in this PDF are: Full Name, Notes, Agree, Colour, Country, Skills, Submit, Signature.')
    expect((await fails(fillForm(pdfFixture('form.pdf'), { A: '1', B: '2' }))).message).toMatch(/^There are no fields named "A", "B"; the fields in this PDF are: Full Name/)
    expect((await fails(fillForm(pdfFixture('text.pdf'), { A: '1' }))).message).toBe('This PDF has no form fields, so "A" can\'t be filled.')
  })

  it('refuses a choice that is not one of the options', async () => {
    expect((await fails(fillForm(pdfFixture('form.pdf'), { Colour: 'Purple' }))).message).toBe('"Purple" isn\'t an option for field "Colour"; choose one of: Red, Green, Blue.')
    expect((await fails(fillForm(pdfFixture('form.pdf'), { Country: 'Mars' }))).message).toContain('choose one of: Canada, France, Japan.')
    expect((await fails(fillForm(pdfFixture('form.pdf'), { Skills: ['Welding', 'Cooking'] }))).message).toContain('"Cooking" isn\'t an option for field "Skills"')
    expect((await fails(fillForm(pdfFixture('form.pdf'), { 'Full Name': ['a'] }))).message).toBe('Field "Full Name" takes text; give it a string.')
  })

  it('refuses buttons, signature fields and read-only fields', async () => {
    expect((await fails(fillForm(pdfFixture('form.pdf'), { Submit: 'x' }))).message).toBe('Field "Submit" is a button; leave it out of the values.')
    expect((await fails(fillForm(pdfFixture('form.pdf'), { Signature: 'x' }))).message).toBe('Field "Signature" is a signature field; leave it out of the values.')
    const odd = await oddForm()
    expect((await fails(fillForm(odd, { Locked: 'x' }))).message).toBe('Field "Locked" is read-only, so it can\'t be filled.')
    expect(byName(await listFields(odd), 'Locked')).toMatchObject({ readOnly: true, value: 'fixed' })
  })

  it('checks length, single choice and editable dropdowns', async () => {
    const odd = await oddForm()
    expect((await fails(fillForm(odd, { Short: 'too long' }))).message).toBe('Field "Short" takes at most 5 characters; shorten the value.')
    expect((await fails(fillForm(odd, { Single: ['a', 'b'] }))).message).toBe('Field "Single" lets you choose only one option; give it one.')
    const out = await fillForm(odd, { Single: 'b', Open: 'anything', Short: 'ok' })
    const fields = await listFields(out)
    expect([byName(fields, 'Single').value, byName(fields, 'Open').value, byName(fields, 'Short').value]).toEqual([['b'], 'anything', 'ok'])
  })

  it('says when no font can draw a character', async () => {
    const e = await fails(fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Ωmega' }))
    expect([e.code, e.message]).toEqual(['font', 'No font on this PC can show "Ω" (U+03A9).'])
  })
})

/** The first widget of a field, its normal appearance's font, and the AcroForm dictionary. */
async function widgetFont(bytes: Uint8Array, field: string): Promise<{ font: PDFDict; key: string; da: string; acro: PDFDict }> {
  const doc = await PDFDocument.load(bytes)
  const f = doc.getForm().getField(field)
  const ap = f.acroField.getWidgets()[0].getAppearances()!.normal as PDFStream
  const fonts = (ap.dict.lookup(PDFName.of('Resources'), PDFDict)).lookup(PDFName.of('Font'), PDFDict)
  const key = fonts.keys()[0].decodeText()
  return { font: fonts.lookup(PDFName.of(key), PDFDict), key, da: f.acroField.getDefaultAppearance() ?? '', acro: doc.getForm().acroForm.dict }
}

const descriptor = (font: PDFDict): PDFDict =>
  (font.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict)).lookup(PDFName.of('FontDescriptor'), PDFDict)

/** Like a value typed on the page and saved by pdf.js when the field font can't show it: no look, NeedAppearances set. */
async function typedWithoutLook(value: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const page = doc.addPage([300, 200])
  const form = doc.getForm()
  const t = form.createTextField('Name')
  t.addToPage(page, { x: 20, y: 100, width: 200, height: 24 })
  const plain = form.createTextField('Plain')
  plain.setText('Kept')
  plain.addToPage(page, { x: 20, y: 40, width: 200, height: 24 })
  // A check box's look is a dictionary of its states, not one drawing.
  form.createCheckBox('Tick').addToPage(page, { x: 240, y: 40, width: 20, height: 20 })
  const bytes = await doc.save()
  const again = await PDFDocument.load(bytes)
  const name = again.getForm().getTextField('Name')
  name.acroField.setDefaultAppearance('/Helv 0 Tf 0 g')
  name.acroField.dict.set(PDFName.of('V'), PDFHexString.fromText(value))
  name.acroField.getWidgets()[0].dict.delete(PDFName.of('AP'))
  again.getForm().acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True)
  return again.save({ updateFieldAppearances: false, useObjectStreams: false })
}

describe('non-Latin values', () => {
  const main = mainFontSource()
  const cjk = hasCjkFont(main)
  beforeEach(() => setFontSource(main))
  afterEach(() => setFontSource(null))

  it('fills Greek and Cyrillic with an embedded font listed in the form, keeping a fitted size', async () => {
    const withField = await addField(pdfFixture('form.pdf'), { kind: 'text', name: 'Fitted', page: 1, rect: { x: 300, y: 100, w: 200, h: 24 } })
    const out = await fillForm(withField, { 'Full Name': 'Ωmega Жанна', Fitted: 'Ελλάδα' })
    const fields = await listFields(out)
    expect([byName(fields, 'Full Name').value, byName(fields, 'Fitted').value]).toEqual(['Ωmega Жанна', 'Ελλάδα'])
    const { font, key, acro } = await widgetFont(out, 'Full Name')
    expect(font.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('Type0'))
    expect(descriptor(font).lookup(PDFName.of('FontFile2'))).toBeInstanceOf(PDFRawStream)
    const dr = acro.lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
    expect(dr.get(PDFName.of(key))).toBeInstanceOf(PDFRef)
    expect(acro.has(PDFName.of('NeedAppearances'))).toBe(false)
    const fitted = await widgetFont(out, 'Fitted')
    expect(fitted.da).toMatch(new RegExp(`/${fitted.key} 0 Tf`))
  })

  it('flattens Greek and Cyrillic into text a reader can extract', async () => {
    const out = await fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Ωmega Жанна', Notes: 'Добрый день' }, { flatten: true })
    expect(await listFields(out)).toEqual([])
    const text = (await pageTexts(out))[0]
    expect(text).toContain('Ωmega Жанна')
    // Notes takes several lines, and the line breaks between the two words.
    expect(text).toMatch(/Добрый\s*день/)
  })

  it('fills and flattens CJK with an installed font (skipped when none is installed)', async (ctx) => {
    if (!(await cjk)) ctx.skip()
    const out = await fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Ωmega Жанна 東京' })
    expect(byName(await listFields(out), 'Full Name').value).toBe('Ωmega Жанна 東京')
    expect(descriptor((await widgetFont(out, 'Full Name')).font).lookup(PDFName.of('FontFile2'))).toBeInstanceOf(PDFRawStream)
    const flat = await fillForm(pdfFixture('form.pdf'), { 'Full Name': '東京 서울' }, { flatten: true })
    expect((await pageTexts(flat))[0]).toContain('東京 서울')
  }, 60_000)

  it('refuses a character no font has, and right-to-left text, by name', async () => {
    expect((await fails(fillForm(pdfFixture('form.pdf'), { 'Full Name': `ab${String.fromCodePoint(0x378)}` }))).message).toBe(`No font on this PC can show "${String.fromCodePoint(0x378)}" (U+0378).`)
    expect((await fails(fillForm(pdfFixture('form.pdf'), { 'Full Name': 'שלום' }))).message).toBe("Right-to-left text can't go into a form field yet.")
  })

  it('never lists a view-only font in the form; it may only be flattened in', async () => {
    setFontSource(memorySource([{ family: 'Liberation Sans', file: 'LiberationSans-Regular.ttf', source: 'bundled', fsType: 0x4 }]))
    expect((await fails(fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Ωmega' }))).code).toBe('font')
    const flat = await fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Ωmega' }, { flatten: true })
    expect((await pageTexts(flat))[0]).toContain('Ωmega')
  })

  it('keeps Helvetica for plain values, as before', async () => {
    const out = await fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Jane Doe' })
    expect((await widgetFont(out, 'Full Name')).font.lookup(PDFName.of('BaseFont'))).toBe(PDFName.of('Helvetica'))
  })

  it('gives a look to a value saved without one, as an update after the original bytes', async () => {
    const typed = await typedWithoutLook('Ωmega Жанна')
    const out = await refreshAppearances(typed)
    expect(Buffer.from(out.subarray(0, typed.length)).equals(Buffer.from(typed))).toBe(true)
    const { font, key, acro, da } = await widgetFont(out, 'Name')
    expect(font.lookup(PDFName.of('Subtype'))).toBe(PDFName.of('Type0'))
    expect(acro.has(PDFName.of('NeedAppearances'))).toBe(false)
    expect(acro.lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict).has(PDFName.of(key))).toBe(true)
    expect(da).toMatch(/ 0 Tf/)
    expect(byName(await listFields(out), 'Plain').value).toBe('Kept')
    expect((await pageTexts(await flattenForm(out)))[0]).toContain('Ωmega Жанна')
  })

  it('returns bytes that ask for nothing as they are, unread', async () => {
    const plain = pdfFixture('form.pdf')
    expect(await refreshAppearances(plain)).toBe(plain)
    const filled = await fillForm(plain, { 'Full Name': 'Ωmega' })
    expect(await refreshAppearances(filled)).toBe(filled)
  })
})

describe('flatten', () => {
  it('draws every filled field into the page and removes the form', async () => {
    const values = { 'Full Name': 'Jane Doe', Notes: 'Remember the milk', Agree: true, Colour: 'Blue', Country: 'Japan', Skills: ['Typing'] }
    const out = await fillForm(pdfFixture('form.pdf'), values, { flatten: true })
    expect(await listFields(out)).toEqual([])
    const info = await pdfInfo(out, { skipText: true })
    expect(info.pageCount).toBe(1)
    expect(info.annotationCount).toBe(0)
    const text = (await pageTexts(out))[0]
    for (const shown of ['Jane Doe', 'Remember the milk', 'Japan', 'Typing']) expect(text).toContain(shown)
  })

  it('flattens a form that has no values yet, and a PDF that has no form', async () => {
    expect(await listFields(await flattenForm(pdfFixture('form.pdf')))).toEqual([])
    const plain = await flattenForm(pdfFixture('text.pdf'))
    expect((await pageTexts(plain))[0]).toContain('Field Notes')
  })

  it('leaves the file unflattened when flatten is not asked for', async () => {
    const out = await fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Jane' })
    expect((await listFields(out)).length).toBe(8)
  })
})

describe('addField (prepare a form)', () => {
  it('adds a text box, a check box and a list to a PDF without a form, and they fill like any field', async () => {
    let bytes = pdfFixture('text.pdf')
    expect(await listFields(bytes)).toEqual([])
    bytes = await addField(bytes, { kind: 'text', name: 'Full name', page: 1, rect: { x: 72, y: 600, w: 200, h: 20 } })
    bytes = await addField(bytes, { kind: 'checkbox', name: 'Agree', page: 1, rect: { x: 72, y: 560, w: 14, h: 14 } })
    bytes = await addField(bytes, { kind: 'dropdown', name: 'Unit', page: 1, rect: { x: 72, y: 520, w: 120, h: 20 }, options: ['Alpha', ' Bravo ', 'Alpha', ''] })
    const fields = await listFields(bytes)
    expect(fields.map((f) => [f.name, f.type])).toEqual([['Full name', 'text'], ['Agree', 'checkbox'], ['Unit', 'dropdown']])
    expect(byName(fields, 'Unit').options).toEqual(['Alpha', 'Bravo'])
    const filled = await fillForm(bytes, { 'Full name': 'Ana Ruiz', Agree: true, Unit: 'Bravo' })
    expect((await listFields(filled)).map((f) => f.value)).toEqual(['Ana Ruiz', true, 'Bravo'])
    // Where it was put: the widget's box on page 1 (pdf-lib widens it by half the 1 pt border on each side).
    const doc = await PDFDocument.load(bytes)
    const rect = doc.getForm().getTextField('Full name').acroField.getWidgets()[0].getRectangle()
    expect([rect.x, rect.y, rect.width, rect.height]).toEqual([71.5, 599.5, 201, 21])
  })

  it('refuses a name that is taken, empty or dotted, a missing page, and a list with no choices; nothing is written', async () => {
    const bytes = await addField(pdfFixture('text.pdf'), { kind: 'text', name: 'Name', page: 1, rect: { x: 10, y: 10, w: 50, h: 20 } })
    const rect = { x: 10, y: 40, w: 50, h: 20 }
    expect((await fails(addField(bytes, { kind: 'text', name: 'Name', page: 1, rect }))).message).toContain('already a field called "Name"')
    expect((await fails(addField(bytes, { kind: 'text', name: '  ', page: 1, rect }))).message).toContain('needs a name')
    expect((await fails(addField(bytes, { kind: 'text', name: 'A.B', page: 1, rect }))).message).toContain("can't have a dot")
    expect((await fails(addField(bytes, { kind: 'checkbox', name: 'C', page: 9, rect }))).message).toContain("Page 9 isn't in this PDF")
    expect((await fails(addField(bytes, { kind: 'dropdown', name: 'L', page: 1, rect, options: [' ', ''] }))).message).toContain('at least one choice')
  })

  it('names new fields so they never meet one the PDF has', () => {
    expect(freeFieldName([{ name: 'Text 1' }, { name: 'Text 2' }], 'text')).toBe('Text 3')
    expect(freeFieldName([], 'checkbox')).toBe('Check box 1')
    expect(freeFieldName([{ name: 'List 1' }], 'dropdown')).toBe('List 2')
  })
})

describe('field properties', () => {
  it('reads and changes the name, tooltip, required, read-only, lines, length and font size; readers see them', async () => {
    let bytes = await addField(pdfFixture('text.pdf'), { kind: 'text', name: 'Text 1', page: 1, rect: { x: 72, y: 600, w: 200, h: 20 } })
    expect(await readFieldProps(bytes, 'Text 1')).toMatchObject({ name: 'Text 1', type: 'text', tooltip: '', required: false, readOnly: false, multiline: false, maxLength: null, fontSize: 0 })
    bytes = await setFieldProps(bytes, 'Text 1', { name: 'Call sign', tooltip: 'Your call sign, as on the roster', required: true, multiline: true, maxLength: 12, fontSize: 14 })
    expect(await readFieldProps(bytes, 'Call sign')).toMatchObject({ name: 'Call sign', tooltip: 'Your call sign, as on the roster', required: true, multiline: true, maxLength: 12, fontSize: 14 })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [a] = (await withPdfJs(bytes, {}, async (doc) => (await doc.getPage(1)).getAnnotations())) as any[]
    expect(a).toMatchObject({ fieldName: 'Call sign', alternativeText: 'Your call sign, as on the roster', required: true, multiLine: true, maxLen: 12 })
    bytes = await setFieldProps(bytes, 'Call sign', { readOnly: true, maxLength: null })
    expect(await readFieldProps(bytes, 'Call sign')).toMatchObject({ readOnly: true, maxLength: null })
  })

  it('changes a list\'s choices and keeps the chosen one when it is still there', async () => {
    let bytes = await addField(pdfFixture('text.pdf'), { kind: 'dropdown', name: 'Unit', page: 1, rect: { x: 72, y: 600, w: 200, h: 20 }, options: ['Alpha', 'Bravo'] })
    bytes = await fillForm(bytes, { Unit: 'Bravo' })
    bytes = await setFieldProps(bytes, 'Unit', { options: ['Bravo', 'Charlie', ' ', 'Charlie'] })
    expect((await listFields(bytes))[0]).toMatchObject({ value: 'Bravo', options: ['Bravo', 'Charlie'] })
    bytes = await setFieldProps(bytes, 'Unit', { options: ['Delta'] })
    expect((await listFields(bytes))[0]).toMatchObject({ value: null, options: ['Delta'] })
  })

  it('says what it refuses', async () => {
    let bytes = await addField(pdfFixture('text.pdf'), { kind: 'text', name: 'A', page: 1, rect: { x: 72, y: 600, w: 200, h: 20 } })
    bytes = await addField(bytes, { kind: 'text', name: 'B', page: 1, rect: { x: 72, y: 500, w: 200, h: 20 } })
    bytes = await fillForm(bytes, { A: 'long value' })
    expect((await fails(setFieldProps(bytes, 'A', { name: 'B' }))).message).toContain('already a field called "B"')
    expect((await fails(setFieldProps(bytes, 'A', { name: 'x.y' }))).message).toContain('dot')
    expect((await fails(setFieldProps(bytes, 'A', { maxLength: 3 }))).message).toContain('more than 3 characters')
    expect((await fails(setFieldProps(bytes, 'Nope', { required: true }))).message).toContain('no field called "Nope"')
  })
})

describe('tab order', () => {
  // Four boxes in a 2 by 2 grid, added out of order: bottom right, top left, bottom left, top right.
  const grid = async (): Promise<Uint8Array> => {
    let b = await pdfFixture('text.pdf')
    for (const [name, x, y] of [['BR', 300, 500], ['TL', 72, 600], ['BL', 72, 502], ['TR', 300, 598]] as const) b = await addField(b, { kind: 'text', name, page: 1, rect: { x, y, w: 150, h: 20 } })
    return b
  }

  it('lists a page\'s fields as added, and orders them by rows, by columns or by hand', async () => {
    const bytes = await grid()
    expect(await readTabOrder(bytes)).toEqual([{ page: 1, order: 'listed', fields: ['BR', 'TL', 'BL', 'TR'] }])
    const rows = await setTabOrder(bytes, 1, { order: 'row' })
    expect(await readTabOrder(rows)).toEqual([{ page: 1, order: 'row', fields: ['TL', 'TR', 'BL', 'BR'] }])
    const cols = await setTabOrder(bytes, 1, { order: 'column' })
    expect(await readTabOrder(cols)).toEqual([{ page: 1, order: 'column', fields: ['TL', 'BL', 'TR', 'BR'] }])
    const hand = await setTabOrder(rows, 1, { fields: ['BL', 'TL', 'BR', 'TR'] })
    expect(await readTabOrder(hand)).toEqual([{ page: 1, order: 'listed', fields: ['BL', 'TL', 'BR', 'TR'] }])
    // pdf.js reads the fields in that order too.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const seen = (await withPdfJs(hand, {}, async (doc) => (await doc.getPage(1)).getAnnotations())) as any[]
    expect(seen.map((a) => a.fieldName)).toEqual(['BL', 'TL', 'BR', 'TR'])
  })

  it('refuses a page without fields', async () => {
    expect((await fails(setTabOrder(await grid(), 2, { order: 'row' }))).message).toContain('no form fields')
  })
})

describe('a field inside a group', () => {
  it('renames only the last part and keeps it in its group', async () => {
    const doc = await PDFDocument.load(pdfFixture('text.pdf'))
    doc.getForm().createTextField('Address.Street').addToPage(doc.getPage(0), { x: 72, y: 600, width: 200, height: 20 })
    doc.getForm().createTextField('Address.Town').addToPage(doc.getPage(0), { x: 72, y: 560, width: 200, height: 20 })
    const bytes = await doc.save()
    const out = await setFieldProps(bytes, 'Address.Street', { name: 'Road' })
    expect((await listFields(out)).map((f) => f.name)).toEqual(['Address.Road', 'Address.Town'])
    expect((await fails(setFieldProps(bytes, 'Address.Street', { name: 'Town' }))).message).toContain('already a field called "Address.Town"')
  })
})

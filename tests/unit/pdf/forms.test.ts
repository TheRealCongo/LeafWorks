import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { fillForm, flattenForm, listFields, type FormFieldInfo } from '@shared/pdf/forms'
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

  it('says when the form font cannot draw a character', async () => {
    const e = await fails(fillForm(pdfFixture('form.pdf'), { 'Full Name': 'Ωmega' }))
    expect(e.message).toBe("A value has characters the form font can't show; use plain letters and digits.")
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

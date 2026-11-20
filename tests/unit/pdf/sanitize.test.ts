import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { addAnnotations } from '@shared/pdf/annotate'
import { setOutline } from '@shared/pdf/finish'
import { SANITIZE_DEFAULTS, inspectHidden, sanitize } from '@shared/pdf/sanitize'
import { pdfInfo } from '@shared/pdf/info'
import { listFields } from '@shared/pdf/forms'
import { fillForm } from '@shared/pdf/forms'
import { fileHolds, makePdf, pageTexts, pdfFixture } from './helpers'

const N = (s: string) => PDFName.of(s)

/** A two-page PDF with a secret in each place the checklist cares about, and a highlight. */
async function hiddenStuff(): Promise<Uint8Array> {
  const base = await makePdf([{ lines: ['Visible text one'] }, { lines: ['Visible text two'] }])
  const doc = await PDFDocument.load(base, { updateMetadata: false })
  doc.setTitle('InfoSecret title')
  doc.setAuthor('InfoSecret author')
  const xmp = doc.context.stream('<x:xmpmeta><dc:title>XmpSecret</dc:title></x:xmpmeta>', { Type: 'Metadata', Subtype: 'XML' })
  doc.catalog.set(N('Metadata'), doc.context.register(xmp))
  await doc.attach(new TextEncoder().encode('AttachSecret body'), 'secret.txt', { mimeType: 'text/plain' })
  const js = doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("ScriptSecret")') })
  doc.catalog.set(N('OpenAction'), js)
  doc.catalog.set(N('AA'), doc.context.obj({ WC: { S: 'JavaScript', JS: PDFString.of('app.alert("CloseSecret")') } }))
  const withScripts = await doc.save()
  return addAnnotations(withScripts, [{ kind: 'highlight', quote: 'Visible text one', text: 'keep me' }], { author: 'Casey' })
}

describe('sanitize', () => {
  it('the defaults are information, attachments and scripts on; annotations, forms and outline off', () => {
    expect(SANITIZE_DEFAULTS).toEqual({ info: true, attachments: true, scripts: true, annotations: false, forms: false, outline: false })
  })

  it('finds what is hidden in a file', async () => {
    const found = await inspectHidden(await hiddenStuff())
    expect(found).toMatchObject({ info: true, xmp: true, attachments: 1, annotations: 1, outline: 0 })
    expect(found.scripts).toBeGreaterThanOrEqual(2)
  })

  it('with the defaults removes information, XMP, attachments and scripts from the bytes, and keeps annotations', async () => {
    const input = await hiddenStuff()
    for (const secret of ['InfoSecret', 'XmpSecret', 'AttachSecret', 'ScriptSecret', 'CloseSecret']) expect(await fileHolds(input, secret)).toBe(true)
    const out = await sanitize(input)
    for (const secret of ['InfoSecret', 'XmpSecret', 'AttachSecret', 'ScriptSecret', 'CloseSecret']) expect(await fileHolds(out, secret), secret).toBe(false)
    const after = await inspectHidden(out)
    expect(after).toMatchObject({ info: false, xmp: false, attachments: 0, scripts: 0, annotations: 1 })
    const info = await pdfInfo(out)
    expect(info.annotationTypes).toEqual({ Highlight: 1 })
    expect(info.title).toBeUndefined()
    expect(await pageTexts(out)).toEqual(['Visible text one', 'Visible text two'])
  })

  it('does not change its input', async () => {
    const input = await hiddenStuff()
    const copy = input.slice()
    await sanitize(input)
    expect(input).toEqual(copy)
  })

  it('leaves what is switched off alone', async () => {
    const out = await sanitize(await hiddenStuff(), { info: false, attachments: false, scripts: false })
    expect(await fileHolds(out, 'InfoSecret')).toBe(true)
    expect(await fileHolds(out, 'AttachSecret')).toBe(true)
    expect(await fileHolds(out, 'ScriptSecret')).toBe(true)
  })

  it('removes the annotations when asked, and only then', async () => {
    const out = await sanitize(await hiddenStuff(), { annotations: true })
    expect((await pdfInfo(out)).annotationCount).toBe(0)
    expect(await fileHolds(out, 'keep me')).toBe(false)
  })

  it('clears form values when asked, and keeps the fields', async () => {
    const filled = await fillForm(pdfFixture('form.pdf'), { 'Full Name': 'FormSecret', Agree: true })
    expect(await fileHolds(filled, 'FormSecret')).toBe(true)
    expect((await inspectHidden(filled)).formValues).toBeGreaterThanOrEqual(2)
    const out = await sanitize(filled, { forms: true })
    expect(await fileHolds(out, 'FormSecret')).toBe(false)
    const fields = await listFields(out)
    expect(fields.find((f) => f.name === 'Full Name')?.value).toBe('')
    expect(fields.find((f) => f.name === 'Agree')?.value).toBe(false)
    expect((await inspectHidden(out)).formValues).toBe(0)
  })

  it('removes the outline when asked', async () => {
    const withOutline = await setOutline(await makePdf([{ lines: ['a'] }, { lines: ['b'] }]), [{ title: 'OutlineSecret', page: 2 }])
    expect((await inspectHidden(withOutline)).outline).toBe(1)
    const out = await sanitize(withOutline, { outline: true })
    expect((await inspectHidden(out)).outline).toBe(0)
    expect(await fileHolds(out, 'OutlineSecret')).toBe(false)
    expect((await pdfInfo(out)).pageCount).toBe(2)
  })
})

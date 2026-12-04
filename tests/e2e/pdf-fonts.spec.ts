// Non-Latin text in PDF form fields: values filled in the Forms pane or typed on the page are saved with an embedded
// font that has their characters, and flattening keeps them as text.
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFStream } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { FORM_PDF, ROOT, copyPdf, readBytes, showPdfPage } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** Whether a CJK font the font layer uses is installed (CI has none, so CJK is only checked where one is). */
async function hasCjk(page: Page): Promise<boolean> {
  const families: string[] = await page.evaluate(async () => ((await (globalThis as any).press.fonts.faces()) as { family: string }[]).map((f) => f.family))
  return families.some((f) => /^(Microsoft YaHei|Microsoft JhengHei|Yu Gothic|Malgun Gothic)$/.test(f))
}

async function openForm(page: Page, name: string): Promise<string> {
  const src = copyPdf(FORM_PDF, name)
  await showPdfPage(page)
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), src)) as string
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.viewer.getPageView(0)?.renderingState === 3 && (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id)
  return src
}

async function saveAs(page: Page, path: string): Promise<void> {
  const name = path.replace(/^.*[\\/]/, '')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), path)
  await page.waitForFunction((n) => (globalThis as any).__press.pdf.store.getState().docs[0].name === n, name)
}

/** A field's value, its widget's appearance font, and whether the form still asks readers to draw fields. */
async function fieldLook(bytes: Uint8Array, field: string): Promise<{ value: string; subtype: string; fontFile2: boolean; inDr: boolean; needAppearances: boolean }> {
  const doc = await PDFDocument.load(bytes)
  const form = doc.getForm()
  const f = form.getTextField(field)
  const ap = f.acroField.getWidgets()[0].getAppearances()?.normal
  if (!(ap instanceof PDFStream)) return { value: f.getText() ?? '', subtype: 'none', fontFile2: false, inDr: false, needAppearances: form.acroForm.dict.has(PDFName.of('NeedAppearances')) }
  const fonts = ap.dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('Font'), PDFDict)
  const key = fonts.keys()[0]
  const font = fonts.lookup(key, PDFDict)
  const kid = font.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray)?.lookup(0, PDFDict)
  const desc = kid?.lookup(PDFName.of('FontDescriptor'), PDFDict)
  const dr = form.acroForm.dict.lookupMaybe(PDFName.of('DR'), PDFDict)?.lookupMaybe(PDFName.of('Font'), PDFDict)
  return {
    value: f.getText() ?? '',
    subtype: String(font.lookup(PDFName.of('Subtype'))),
    fontFile2: desc?.lookup(PDFName.of('FontFile2')) instanceof PDFRawStream,
    inDr: !!dr?.has(key),
    needAppearances: form.acroForm.dict.has(PDFName.of('NeedAppearances'))
  }
}

/** The text of page 1 as pdf.js reads it from the saved file. */
async function savedText(bytes: Uint8Array): Promise<string> {
  const lib = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0, standardFontDataUrl: join(ROOT, 'node_modules/pdfjs-dist/standard_fonts') + '/' })
  const doc = await task.promise
  try {
    const t = await (await doc.getPage(1)).getTextContent()
    return t.items.map((i: any) => i.str).join(' ')
  } finally {
    await task.destroy()
  }
}

test('the Forms pane fills Greek, Cyrillic and (where installed) CJK, saved with an embedded font', async () => {
  launched = await launch()
  const { page } = launched
  const src = await openForm(page, 'Form.pdf')
  const value = (await hasCjk(page)) ? 'Ωmega Жанна 東京' : 'Ωmega Жанна'
  await page.locator('[data-tools-tab="forms"]').click()
  const input = page.locator('[data-form-field="Full Name"] input.field')
  await input.fill(value)
  await input.press('Enter')
  await expect(input).toHaveValue(value)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].undo.length > 0)
  await expect(page.locator('[data-notice="error"]')).toHaveCount(0)
  const out = join(src.replace(/[^\\/]+$/, ''), 'Form (filled).pdf')
  await saveAs(page, out)
  expect(await fieldLook(readBytes(out), 'Full Name')).toEqual({ value, subtype: '/Type0', fontFile2: true, inDr: true, needAppearances: false })

  // Flattening keeps the text, drawn into the page.
  await page.locator('[data-forms-tab] .toggle').click()
  const flat = join(src.replace(/[^\\/]+$/, ''), 'Form (flat).pdf')
  await saveAs(page, flat)
  const saved = readBytes(flat)
  expect((await PDFDocument.load(saved)).getForm().getFields()).toHaveLength(0)
  expect(await savedText(saved)).toContain(value)
})

test('a non-Latin value typed on the page gets an appearance when the file is saved', async () => {
  launched = await launch()
  const { page } = launched
  const src = await openForm(page, 'Typed.pdf')
  const input = page.locator('.annotationLayer input[type="text"]').first()
  await input.waitFor()
  await input.fill('Ωmega Жанна')
  await input.blur()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].formEdits === true)
  const out = join(src.replace(/[^\\/]+$/, ''), 'Typed (saved).pdf')
  await saveAs(page, out)
  expect(await fieldLook(readBytes(out), 'Full Name')).toEqual({ value: 'Ωmega Жанна', subtype: '/Type0', fontFile2: true, inDr: true, needAppearances: false })
})

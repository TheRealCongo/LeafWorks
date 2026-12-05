// PDF/A files open view-only, as Acrobat opens them: a banner says so and Enable editing turns the tools on. A file
// LeafWorks may not change (PDF/A before Enable editing, or limited by its owner) takes no typing in its form fields,
// and Save refuses values that got in anyway. Saving an edited PDF/A file makes it PDF/A again, or takes the claim
// out and says why.
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDocument, PDFName } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { FORM_PDF, SCANNED_PDF, TEXT_PDF, copyPdf, folder, pdfState, queuePick, readBytes, showPdfPage, writeBytes } from './pdfs'
import { expectArchive, rareFont, xmpOf } from './pdfaFiles'
import { writeScan } from './ocr'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** A copy of a fixture whose XMP says it is PDF/A-2b. */
async function claimPdfA(src: string, name: string): Promise<string> {
  const doc = await PDFDocument.load(readBytes(src))
  const xmp = doc.context.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/>', { Type: 'Metadata', Subtype: 'XML' })
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp))
  return writeBytes(name, await doc.save())
}

async function openShown(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  expect(id).toBeTruthy()
  await waitShown(page, id, 0)
  return id
}

async function waitShown(page: Page, id: string, minVersion: number): Promise<void> {
  await page.waitForFunction(
    ([want, v]) => {
      const b = (globalThis as any).__press.pdf.bridge.getState().current
      return !!b && b.id === want && b.version >= v && b.viewer.getPageView(0)?.renderingState === 3
    },
    [id, minVersion] as const
  )
}

const formEdits = (page: Page, id: string): Promise<boolean> => page.evaluate((i) => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.id === i).formEdits, id)

/**
 * Clicks the first text field on the page as a person would and types into it; returns what the field then holds.
 * The text has none of the viewer's tool keys (H, N, T, E, D, S, R), so typing that misses the field picks no tool.
 */
async function typeInField(page: Page, text: string): Promise<string> {
  const input = page.locator('.annotationLayer input[type="text"]').first()
  await input.waitFor({ state: 'attached' })
  const box = await input.boundingBox()
  if (!box) throw new Error('The text field has no box on the page')
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.keyboard.type(text)
  // Tab through the page as well: a view-only file's fields can't be reached that way either.
  await page.keyboard.press('Tab')
  await page.keyboard.type(text)
  return input.inputValue()
}

test('a PDF/A file opens view-only; Enable editing turns the tools on and runs the no-text scan', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, await claimPdfA(SCANNED_PDF, 'Archive scan.pdf'))

  const flag = page.locator('[data-pdf-flag="pdfa"]')
  await expect(flag).toContainText('archive (PDF/A)')
  await expect(page.locator('[data-pdf-flag="locked"]')).toHaveCount(0)
  await expect(page.locator('.viewer-bar [data-tool="highlight"]')).toBeDisabled()
  await expect(page.locator('[data-tool-id="rotate-right"]')).toBeDisabled()
  await expect(page.locator('[data-tool-id="ocr"]')).toBeDisabled()
  // Reading tools still work on it.
  await expect(page.locator('[data-tool-id="convert"]')).toBeEnabled()
  // The scan for pages without text waits for Enable editing.
  await page.waitForTimeout(500)
  expect((await pdfState(page))!.noText).toEqual([])
  await expect(page.locator('[data-pdf-flag="notext"]')).toHaveCount(0)

  // Properties says why and what to do.
  await page.locator('[data-tool-id="properties"]').click()
  await expect(page.locator('[data-properties-security]')).toContainText('Click Enable editing in the banner to change it.')
  await page.locator('.popup button.btn', { hasText: /^Close$/ }).click()

  await flag.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  await expect(flag).toHaveCount(0)
  expect((await pdfState(page))!.locked).toBeNull()
  await expect(page.locator('.viewer-bar [data-tool="highlight"]')).toBeEnabled()
  await expect(page.locator('[data-tool-id="rotate-right"]')).toBeEnabled()
  await expect(page.locator('[data-pdf-flag="notext"]')).toContainText('no text', { timeout: 15_000 })
  // The claim is remembered, so saving makes the file PDF/A again.
  expect(await page.evaluate((i) => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.id === i).archive, id)).toBe('PDF/A-2b')
  expect((await pdfState(page))!.dirty).toBe(false)
})

test('a PDF/A form takes no typing until Enable editing; after it, typing marks it changed', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, await claimPdfA(FORM_PDF, 'Archive form.pdf'))
  await expect(page.locator('[data-pdf-flag="pdfa"]')).toBeVisible()

  expect(await typeInField(page, 'quiz')).toBe('')
  expect(await formEdits(page, id)).toBe(false)
  expect((await pdfState(page))!.dirty).toBe(false)

  await page.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  const input = page.locator('.annotationLayer input[type="text"]').first()
  await input.waitFor()
  await input.fill('Typed after')
  await input.blur()
  await expect.poll(() => formEdits(page, id)).toBe(true)
  expect((await pdfState(page))!.dirty).toBe(true)
})

test('a form limited by its owner takes no typing, and Save refuses values that got in anyway', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const doc = await PDFDocument.load(readBytes(FORM_PDF))
  doc.encrypt({ userPassword: 'open', ownerPassword: 'owner-only', permissions: { modifying: false, printing: 'highResolution', copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } })
  const limited = writeBytes('Limited form.pdf', await doc.save())
  const opening = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), limited)
  await page.locator('.popup input.field').fill('open')
  await page.locator('.popup .btn.primary').click()
  const id = (await opening) as string
  await waitShown(page, id, 0)
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('owner limited')
  await expect(page.locator('[data-pdfa-enable]')).toHaveCount(0)

  expect(await typeInField(page, 'quiz')).toBe('')
  expect(await formEdits(page, id)).toBe(false)

  // Values that reach the file some other way are still not written.
  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.patchPdf(i, { formEdits: true }), id)
  const out = join(folder(), 'Limited (copy).pdf')
  expect(await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, out] as const)).toBe(false)
  await expect(page.locator('.notices .toast').last()).toContainText('owner limited')
  expect(existsSync(out)).toBe(false)
})

const lastToast = (page: Page) => page.locator('.notices .toast').last()

const addNote = (page: Page, id: string, text: string): Promise<unknown> =>
  page.evaluate(([i, t]) => (globalThis as any).__press.pdf.actions.addMark(i, { kind: 'note', page: 1, at: { x: 100, y: 200 }, text: t, color: 'yellow' }), [id, text] as const)

test('an edited PDF/A-2b file is saved as PDF/A-2b again, on Save as and on Save over the original', async () => {
  test.setTimeout(150_000)
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  // text.pdf made PDF/A-2b with Save as PDF/A, as a person would.
  const src = copyPdf(TEXT_PDF, 'Archive.pdf')
  await openShown(page, src)
  await page.locator('[data-tool-id="pdfa"]').click()
  await expect(page.locator('[data-pdfa-report]')).toBeVisible({ timeout: 30_000 })
  const archive = join(src.replace(/[^\\/]+$/, ''), 'Archive (PDF-A).pdf')
  await queuePick(page, 'save', archive)
  await page.locator('[data-pdfa-convert]').click()
  await expect(lastToast(page)).toContainText('as PDF/A-2b.', { timeout: 30_000 })

  const id = await openShown(page, archive)
  await page.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  await addNote(page, id, 'Checked')
  const edited = join(folder(), 'Archive edited.pdf')
  expect(await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, edited] as const)).toBe(true)
  await expect(lastToast(page)).toContainText('Saved Archive edited.pdf as PDF/A-2b.')
  await expectArchive(edited, 'B')
  const doc = await PDFDocument.load(readFileSync(edited))
  expect(doc.getPage(0).node.Annots()?.size() ?? 0).toBeGreaterThan(0)

  // Save over the original keeps it PDF/A too (no warning needed: it stays an archive).
  await addNote(page, id, 'Checked again')
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.save'))
  const dialog = page.locator('.popup[role="dialog"]')
  await dialog.getByRole('button', { name: 'Save over the original' }).click()
  await expect(lastToast(page)).toContainText('Saved Archive edited.pdf as PDF/A-2b. The version it replaced is in history.', { timeout: 30_000 })
  await expectArchive(edited, 'B', 'Archive edited (saved over).pdf')
  expect((await pdfState(page))!.dirty).toBe(false)
})

test('an unedited PDF/A file is saved as an exact copy and signed without being rewritten', async () => {
  test.setTimeout(120_000)
  const forge = (await import('node-forge')).default
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86_400_000)
  cert.validity.notAfter = new Date(Date.now() + 86_400_000 * 30)
  cert.setSubject([{ name: 'commonName', value: 'Archivist' }])
  cert.setIssuer([{ name: 'commonName', value: 'Archivist' }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const pfx = writeBytes('Archivist.pfx', Uint8Array.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], 'pw', { algorithm: '3des' })).getBytes(), (c) => c.charCodeAt(0)))

  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const src = copyPdf(TEXT_PDF, 'Kept.pdf')
  await openShown(page, src)
  await page.locator('[data-tool-id="pdfa"]').click()
  await expect(page.locator('[data-pdfa-report]')).toBeVisible({ timeout: 30_000 })
  const archive = join(src.replace(/[^\\/]+$/, ''), 'Kept (PDF-A).pdf')
  await queuePick(page, 'save', archive)
  await page.locator('[data-pdfa-convert]').click()
  await expect(lastToast(page)).toContainText('as PDF/A-2b.', { timeout: 30_000 })
  const original = readBytes(archive)

  const id = await openShown(page, archive)
  await page.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  // Nothing changed, so Save as writes the same bytes: no conversion that could rewrite or re-claim the file.
  const copy = join(folder(), 'Kept copy.pdf')
  expect(await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, copy] as const)).toBe(true)
  await expect(lastToast(page)).toContainText('Saved Kept copy.pdf.')
  expect(readBytes(copy)).toEqual(original)

  // Signing it adds the signature after the unchanged bytes, as for any file.
  const signed = join(folder(), 'Kept (signed).pdf')
  await queuePick(page, 'open', [pfx])
  await queuePick(page, 'save', signed)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="sign-certificate"]').click()
  await page.locator('.popup input.field').fill('pw')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Signed by Archivist' })).toBeVisible({ timeout: 30_000 })
  const out = readBytes(signed)
  expect(Buffer.from(out.subarray(0, original.length)).equals(Buffer.from(original))).toBe(true)
  const keep = process.env.PRESS_PDFA_OUT
  if (keep) writeFileSync(join(keep, 'Kept (signed).pdf'), out)
})

test('a scanned PDF/A-2b file: Enable editing, Recognize text and Save keep it PDF/A-2b, and the words are found after reopening', async () => {
  test.setTimeout(300_000)
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  // A scanner's image-only file, made PDF/A-2b with Save as PDF/A.
  const scan = await openShown(page, await writeScan('Scan.pdf'))
  await page.locator('[data-tool-id="pdfa"]').click()
  await expect(page.locator('[data-pdfa-report]')).toBeVisible({ timeout: 30_000 })
  const archive = join(folder(), 'Scan archive.pdf')
  await queuePick(page, 'save', archive)
  await page.locator('[data-pdfa-convert]').click()
  await expect(lastToast(page)).toContainText('as PDF/A-2b.', { timeout: 30_000 })
  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.closePdf(i), scan)

  const id = await openShown(page, archive)
  await expect(page.locator('[data-pdf-flag="pdfa"]')).toBeVisible()
  await page.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  const notext = page.locator('[data-pdf-flag="notext"]')
  await expect(notext.locator('[data-ocr-open]')).toHaveText('Recognize text', { timeout: 15_000 })
  await notext.locator('[data-ocr-open]').click()
  await page.locator('.popup[role="dialog"] [data-ocr-run]').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: /Recognized \d+ words on 3 pages/ })).toBeVisible({ timeout: 120_000 })
  await expect.poll(async () => (await pdfState(page))?.noText, { timeout: 15_000 }).toEqual([])

  await page.evaluate(() => (globalThis as any).__press.runCommand('file.save'))
  await page.locator('.popup[role="dialog"]').getByRole('button', { name: 'Save over the original' }).click()
  await expect(lastToast(page)).toContainText('Saved Scan archive.pdf as PDF/A-2b.', { timeout: 60_000 })
  await expectArchive(archive, 'B', 'Scan archive (recognized).pdf', true)

  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.closePdf(i), id)
  await openShown(page, archive)
  await expect(page.locator('[data-pdf-flag="pdfa"]')).toBeVisible()
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  await page.locator('[data-findbar] input').first().fill('quick brown fox')
  await expect(page.locator('[data-find-count]')).toHaveText('1 of 1', { timeout: 15_000 })
})

test("an edited PDF/A file that can't stay PDF/A loses its claim and says why; a password takes the claim out too", async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const id = await openShown(page, await rareFont(true))
  await expect(page.locator('[data-pdf-flag="pdfa"]')).toBeVisible()
  await page.locator('[data-pdfa-enable]').click()
  await waitShown(page, id, 1)
  await addNote(page, id, 'Seen')

  const out = join(folder(), 'Rare (edited).pdf')
  expect(await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, out] as const)).toBe(true)
  await expect(lastToast(page)).toContainText("Saved Rare (edited).pdf, but it is no longer PDF/A: the font Zz Rare Display isn't in the file")
  const saved = await PDFDocument.load(readFileSync(out))
  expect(xmpOf(saved)).not.toMatch(/pdfaid:/)
  expect(saved.getPage(0).node.Annots()?.size() ?? 0).toBeGreaterThan(0)

  // With a password set, the claim goes and the notice says why.
  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.patchPdf(i, { protect: 'archive-pw' }), id)
  const locked = join(folder(), 'Rare (password).pdf')
  expect(await page.evaluate(([i, p]) => (globalThis as any).__press.pdf.actions.savePdf(i, { as: true, path: p }), [id, locked] as const)).toBe(true)
  await expect(lastToast(page)).toContainText("Saved Rare (password).pdf, but it is no longer PDF/A: a file with a password can't be PDF/A.")
  expect(readFileSync(locked).toString('latin1')).toContain('/Encrypt')
})

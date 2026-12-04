// Brief 07: opening odd PDFs, the annotation tools, filling forms and placing text on a form without fields.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDict, PDFDocument, PDFHexString, PDFName, StandardFonts, degrees } from 'pdf-lib'
import { launch, tmpDir, type Launched } from './helpers'
import { BROKEN_PDF, ENCRYPTED_PDF, FORM_PDF, SCANNED_PDF, copyPdf, damagedButReadable, pdfPagesText, pdfState, queuePick, readBytes, showPdfPage, viewerReady, writeBytes } from './pdfs'
// The functions given to page.evaluate run in the window; these names are its globals.
declare const document: any
declare const window: any
declare const MouseEvent: any


let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function plain(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 1; i <= 2; i++) {
    const p = doc.addPage([612, 792])
    p.drawText(`Plain page ${i}`, { x: 72, y: 700, size: 22, font })
    p.drawText('The quick brown fox jumps over the lazy dog.', { x: 72, y: 660, size: 12, font })
  }
  return doc.save()
}

async function openAndWait(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id)
  return id
}

/** The annotation types in a saved PDF, read with pdf-lib. */
async function annotTypes(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes)
  const out: string[] = []
  for (const page of doc.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref) as PDFDict
      out.push(String(dict.get(PDFName.of('Subtype'))?.toString()).replace('/', ''))
    }
  }
  return out.sort()
}

test('a protected PDF opens with its password and can be changed, saved protected again; one with owner limits stays read-only; a scan says it has no text', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const opening = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), copyPdf(ENCRYPTED_PDF, 'Protected.pdf'))
  await page.locator('.popup input.field').fill('nope')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('.popup')).toContainText("didn't work")
  await page.locator('.popup input.field').fill('press')
  await page.locator('.popup .btn.primary').click()
  const id = (await opening) as string
  expect(id).toBeTruthy()
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id)
  // Its owner allows everything: it can be changed, and it is saved protected with the same password (AES-256).
  await expect(page.locator('[data-pdf-flag="locked"]')).toHaveCount(0)
  const rotate = page.locator('[data-tool-id="rotate-right"]')
  await expect(rotate).toBeEnabled()
  await rotate.click()
  await expect.poll(async () => (await pdfState(page))?.dirty).toBe(true)
  const target = join(tmpDir('press-e2e-protected-'), 'Saved protected.pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), target)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Saved protected.pdf'))
  const saved = readBytes(target)
  expect(Buffer.from(saved).toString('latin1')).toMatch(/\/V 5/)
  await expect(PDFDocument.load(saved)).rejects.toThrow(/encrypted/i)
  expect((await PDFDocument.load(saved, { password: 'press' })).getPage(0).getRotation().angle).toBe(90)

  // Limits set by its owner (here: no changes) are kept: read-only, and it says why.
  const doc = await PDFDocument.load(readBytes(ENCRYPTED_PDF), { password: 'press' })
  doc.encrypt({ userPassword: 'open', ownerPassword: 'owner-only', permissions: { modifying: false, printing: 'highResolution', copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } })
  const limited = writeBytes('Limited.pdf', await doc.save())
  const opening2 = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), limited)
  await page.locator('.popup input.field').fill('open')
  await page.locator('.popup .btn.primary').click()
  const id2 = (await opening2) as string
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id2)
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('owner limited')
  await expect(page.locator('[data-tool-id="rotate-right"]')).toBeDisabled()
  // The thumbnail buttons are off too.
  await expect(page.locator('[data-page-op="delete"]')).toBeDisabled()

  const scanned = await openAndWait(page, SCANNED_PDF)
  await expect(page.locator('[data-pdf-flag="notext"]')).toContainText('no text', { timeout: 15_000 })
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  await expect(page.locator('[data-find-unreadable]')).toContainText("can't search")
  expect((await pdfState(page))!.id).toBe(scanned)
})

test('Sign with a digital ID: a .pfx and its password sign a new copy, which keeps the original bytes and opens', async () => {
  const forge = (await import('node-forge')).default
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86_400_000)
  cert.validity.notAfter = new Date(Date.now() + 86_400_000 * 30)
  cert.setSubject([{ name: 'commonName', value: 'Range Officer' }])
  cert.setIssuer([{ name: 'commonName', value: 'Range Officer' }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const pfx = writeBytes('Officer.pfx', Uint8Array.from(forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], 'pw', { algorithm: '3des' })).getBytes(), (c) => c.charCodeAt(0)))

  launched = await launch()
  const { page } = launched
  const src = writeBytes('Orders.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  const target = join(tmpDir('press-e2e-signed-'), 'Orders (signed).pdf')
  await queuePick(page, 'open', [pfx])
  await queuePick(page, 'save', target)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="sign-certificate"]').click()
  await page.locator('.popup input.field').fill('pw')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Signed by Range Officer' })).toBeVisible({ timeout: 30_000 })
  const signed = readBytes(target)
  const original = readBytes(src)
  // The original file, untouched, then the signature; and the signed copy is open now.
  expect(Buffer.from(signed.subarray(0, original.length)).equals(Buffer.from(original))).toBe(true)
  expect(Buffer.from(signed).toString('latin1')).toContain('/SubFilter /adbe.pkcs7.detached')
  expect((await PDFDocument.load(signed)).getForm().getFields().map((f) => f.getName())).toEqual(['Signature1'])
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Orders (signed).pdf'))

  // The signed copy says who signed and that the file is unchanged; a self-made ID isn't one Windows trusts.
  const flag = page.locator('[data-pdf-flag="signed"]')
  await expect(flag).toHaveAttribute('data-sig-state', 'unconfirmed', { timeout: 15_000 })
  await expect(flag).toContainText("Signed by Range Officer. The signed file is unchanged, but who signed isn't confirmed")
  await expect(flag).toContainText('Any change loses the signature in the saved copy, so only Save as is offered.')
  await flag.locator('[data-open-signatures]').click()
  const card = page.locator('[data-sig="Signature1"]')
  await expect(card).toHaveAttribute('data-sig-state', 'unconfirmed')
  await expect(card).toContainText('The file has not been changed since it was signed.')
  await expect(card).toContainText('self-signed')
  await expect(card.locator('[data-sig-open-signed]')).toHaveCount(0)
  // Its certificate can be saved, to add to Windows' trusted certificates.
  const cer = join(tmpDir('press-e2e-cer-'), 'Range Officer.cer')
  await queuePick(page, 'save', cer)
  await card.locator('[data-sig-save-cert]').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Range Officer.cer' })).toBeVisible()
  expect(Buffer.from(readBytes(cer)).toString('latin1')).toBe(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes())
  await page.locator('[data-dialog-ok]').click()

  // More saved after signing: still unchanged where it was signed, and the signed version opens on its own.
  const doc = await PDFDocument.load(signed, { forIncrementalUpdate: true, updateMetadata: false })
  doc.setTitle('Changed later')
  const laterPath = writeBytes('Orders later.pdf', await doc.commit())
  await openAndWait(page, laterPath)
  await expect(flag).toContainText('More was saved into the file after it was signed.', { timeout: 15_000 })
  await flag.locator('[data-open-signatures]').click()
  await page.locator('[data-sig-open-signed]').click()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Orders later (signed version).pdf'))
  const signedVersion = await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.name === 'Orders later (signed version).pdf').bytes as Uint8Array))
  expect(Buffer.from(signedVersion).equals(Buffer.from(signed))).toBe(true)

  // A byte changed inside the signed part: not valid.
  const bad = signed.slice()
  bad[11] ^= 1
  await openAndWait(page, writeBytes('Orders tampered.pdf', bad))
  await expect(flag).toHaveAttribute('data-sig-state', 'invalid', { timeout: 15_000 })
  await expect(flag).toContainText('The signature is not valid')
})

test('a damaged PDF that pdf.js can rebuild offers Open anyway, and then it cannot be changed', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  const opening = page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), damagedButReadable())
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog).toContainText('damaged')
  await dialog.getByRole('button', { name: 'Open anyway' }).click()
  const id = (await opening) as string
  expect(id).toBeTruthy()
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('damaged')
  await expect(page.locator('[data-tool-id="rotate-right"]')).toBeDisabled()
  expect((await pdfState(page))?.pages).toBe(3)
})

test('a PDF that is cut short and cannot be rebuilt says so and opens nothing', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  expect(await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), BROKEN_PDF)).toBeNull()
  await expect(page.locator('.notices .toast').last()).toContainText('damaged or cut short')
  expect(await pdfState(page)).toBeNull()
})

test('ink, free text, a stamp and an underline are written into the saved file with the profile name', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.settings.setState((s: any) => ({ settings: { ...s.settings, profile: { ...s.settings.profile, name: 'Pat Reviewer' } } })))
  const src = writeBytes('Marks.pdf', await plain())
  await showPdfPage(page)
  const id = await openAndWait(page, src)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)

  // Ink: drag across the page.
  await page.locator('[data-tool="ink"]').click()
  const cap = page.locator('.press-capture[data-capture="1"]')
  const box = (await cap.boundingBox())!
  await page.mouse.move(box.x + 100, box.y + 300)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 100 + i * 15, box.y + 300 + Math.sin(i) * 20, { steps: 2 })
  await page.mouse.up()
  expect(await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.map((m: any) => m.kind))).toEqual(['ink'])

  // Free text.
  await page.locator('[data-tool="text"]').click()
  await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 120, y: 420 } })
  await page.locator('.popup input.field').fill('Approve this section')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('.press-mark.text')).toHaveCount(1)

  // A stamp: pick APPROVED, then place it.
  await page.locator('[data-tool="stamp"]').click()
  await page.locator('[data-choice="APPROVED"]').click()
  await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 300, y: 520 } })
  await expect(page.locator('.press-mark.stamp')).toHaveCount(1)

  // Underline: Shift+H cycles highlight to underline; select text and mark it.
  await page.locator('.viewer-scroll').focus()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Shift+H')
  expect(await page.evaluate(() => (globalThis as any).__press.pdf.ui.getState().variant)).toBe('underline')
  await page.evaluate(() => {
    const span = [...document.querySelectorAll('.textLayer span')].find((s) => s.textContent?.includes('quick brown fox'))!
    const sel = window.getSelection()!
    sel.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(span)
    sel.addRange(r)
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.some((m: any) => m.kind === 'underline'))

  // Marks can be dragged: move the stamp, and the store follows.
  const before = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.find((m: any) => m.kind === 'stamp').rect)
  await page.locator('[data-tool="select"]').click()
  const stamp = page.locator('.press-mark.stamp')
  const sb = (await stamp.boundingBox())!
  await page.mouse.move(sb.x + 20, sb.y + 10)
  await page.mouse.down()
  await page.mouse.move(sb.x + 60, sb.y + 50, { steps: 4 })
  await page.mouse.up()
  const after = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.find((m: any) => m.kind === 'stamp').rect)
  expect(after.x).toBeGreaterThan(before.x + 20)

  // Save as: the file has all four, by the profile name.
  const out = join(src.replace(/[^\\/]+$/, ''), 'Marks (reviewed).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Marks (reviewed).pdf')
  const types = await annotTypes(readBytes(out))
  expect(types).toEqual(['FreeText', 'Ink', 'Stamp', 'Underline'])
  const doc = await PDFDocument.load(readBytes(out))
  const authors = doc.getPage(0).node.Annots()!.asArray().map((r) => String((doc.context.lookup(r) as any).get(doc.context.obj('T'))?.decodeText?.() ?? ''))
  expect(new Set(authors.filter(Boolean))).toEqual(new Set(['Pat Reviewer']))
  expect((await pdfState(page))!.id).toBe(id)
})

test('Shapes: a rectangle, an oval, a cloud, a line and an arrow are drawn by dragging and saved as real shape notes', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Shapes.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)

  await page.locator('[data-tool="shape"]').click()
  const cap = page.locator('.press-capture[data-capture="1"]')
  const box = (await cap.boundingBox())!
  const shapes = ['square', 'circle', 'cloud', 'line', 'arrow']
  for (const [i, s] of shapes.entries()) {
    await page.locator(`[data-shape-pick="${s}"]`).click()
    const y = box.y + 120 + i * 90
    await page.mouse.move(box.x + 80, y)
    await page.mouse.down()
    await page.mouse.move(box.x + 160, y + 30, { steps: 3 })
    // The shape is drawn while dragging.
    await expect(page.locator('[data-shape-live]')).toHaveCount(1)
    await page.mouse.move(box.x + 240, y + 60, { steps: 3 })
    await page.mouse.up()
  }
  // A click without a drag makes nothing.
  await cap.click({ position: { x: 300, y: 80 } })
  const pending = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.map((m: any) => [m.kind, m.shape]))
  expect(pending).toEqual(shapes.map((s) => ['shape', s]))
  await expect(page.locator('svg[data-mark-kind="shape"]')).toHaveCount(5)

  const out = join(src.replace(/[^\\/]+$/, ''), 'Shapes (marked).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Shapes (marked).pdf')
  expect(await annotTypes(readBytes(out))).toEqual(['Circle', 'Line', 'Line', 'Square', 'Square'])
  const doc = await PDFDocument.load(readBytes(out))
  const dicts = doc.getPage(0).node.Annots()!.asArray().map((r) => doc.context.lookup(r) as any)
  const name = (d: any, key: string): string => String(d.get(doc.context.obj(key)))
  expect(name(dicts[2].lookup(doc.context.obj('BE')), 'S')).toBe('/C')
  const arrow = dicts[4]
  expect(String(arrow.lookup(doc.context.obj('LE')).get(1))).toBe('/OpenArrow')
  // The arrow points where the drag ended: right of and below where it started.
  const [x1, y1, x2, y2] = arrow.lookup(doc.context.obj('L')).asArray().map((n: any) => n.asNumber())
  expect(x2).toBeGreaterThan(x1)
  expect(y2).toBeLessThan(y1)
})

test('Links: drawing a box adds a web link; Edit links lists it, sends it to a page, and removes it', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Links.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)
  const links = async (): Promise<string[]> => {
    const bytes = await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array))
    const doc = await PDFDocument.load(Uint8Array.from(bytes))
    return (doc.getPage(0).node.Annots()?.asArray() ?? []).map((r) => {
      const a = doc.context.lookup(r) as PDFDict
      const act = a.lookup(PDFName.of('A')) as PDFDict | undefined
      return act ? `url ${(act.lookup(PDFName.of('URI')) as any).decodeText()}` : `dest ${a.lookup(PDFName.of('Dest'))?.toString()}`
    })
  }

  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="add-link"]').click()
  const cap = page.locator('.press-capture[data-capture="1"]')
  const box = (await cap.boundingBox())!
  await page.mouse.move(box.x + 90, box.y + 100)
  await page.mouse.down()
  await page.mouse.move(box.x + 300, box.y + 125, { steps: 4 })
  await page.mouse.up()
  // Something it can't read is asked again.
  await page.locator('.popup input.field').fill('not a link')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('[data-notice="warn"]').filter({ hasText: "isn't a web address" })).toBeVisible()
  await page.locator('.popup input.field').fill('www.example.com')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Link added on page 1: https://www.example.com' })).toBeVisible()
  expect(await links()).toEqual(['url https://www.example.com'])

  await page.locator('[data-tool-id="edit-links"]').click()
  const row = page.locator('[data-link="1-0"]')
  await expect(row.locator('[data-link-target]')).toHaveText('https://www.example.com')
  await row.locator('[data-link-change]').click()
  // The question shows over the Links list.
  const ask = page.getByRole('dialog', { name: 'Change the link' })
  await expect(ask.locator('input.field')).toHaveValue('https://www.example.com')
  await ask.locator('input.field').fill('2')
  await ask.locator('.btn.primary').click()
  await expect(row.locator('[data-link-target]')).toHaveText('Page 2')
  expect((await links())[0]).toMatch(/^dest \[ ?\d+ 0 R \/Fit ?\]$/)
  await row.locator('[data-link-remove]').click()
  await expect(page.locator('[data-links]')).toHaveCount(0)
  await expect(page.locator('.popup')).toContainText('This file has no links.')
  expect(await links()).toEqual([])
})

test('the tool keys work in the viewer and can be turned off in Settings', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Keys.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  const tool = (): Promise<string> => page.evaluate(() => (globalThis as any).__press.pdf.ui.getState().tool)
  await page.locator('.viewer-scroll').focus()
  await page.keyboard.press('h')
  expect(await tool()).toBe('highlight')
  await page.keyboard.press('Escape')
  expect(await tool()).toBe('select')
  await page.keyboard.press('n')
  expect(await tool()).toBe('note')
  await page.keyboard.press('Escape')
  // Off: the letters do nothing.
  await page.evaluate(() => (globalThis as any).__press.settings.setState((s: any) => ({ settings: { ...s.settings, pdf: { ...s.settings.pdf, toolKeys: false } } })))
  await page.locator('.viewer-scroll').focus()
  await page.keyboard.press('h')
  expect(await tool()).toBe('select')
  await expect(page.locator('[data-tool="highlight"]')).not.toHaveAttribute('title', /\(H\)/)
})

test('form fields: typing on the page is saved, and Flatten on save removes the fields', async () => {
  launched = await launch()
  const { page } = launched
  const src = copyPdf(FORM_PDF, 'Form.pdf')
  await showPdfPage(page)
  const id = await openAndWait(page, src)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)
  const input = page.locator('.annotationLayer input[type="text"]').first()
  await input.waitFor()
  await input.fill('Typed on the page')
  await input.blur()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].formEdits === true)
  expect((await pdfState(page))!.dirty).toBe(true)

  // The Forms tab lists every field.
  await page.locator('[data-tools-tab="forms"]').click()
  await expect(page.locator('[data-form-list] li')).toHaveCount(8)

  // Flatten on save, then Save as.
  await page.locator('[data-forms-tab] .toggle').click()
  const out = join(src.replace(/[^\\/]+$/, ''), 'Form (flat).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Form (flat).pdf')
  const saved = await PDFDocument.load(readBytes(out))
  expect(saved.getForm().getFields()).toHaveLength(0)
  const live = await PDFDocument.load(new Uint8Array(await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array))))
  expect(live.getForm().getFields().length).toBeGreaterThan(0)
  void id
})

test('Add a field puts real form fields on the page: a text box, a check box and a list, listed and fillable', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Blank form.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="forms"]').click()
  const add = async (kind: string, y: number, name: string, choices?: string): Promise<void> => {
    await page.locator(`[data-add-field="${kind}"]`).click()
    await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 150, y } })
    const box = page.locator('.popup input.field')
    await expect(box).not.toHaveValue('')
    await box.fill(name)
    await page.locator('.popup .btn.primary').click()
    if (choices) {
      await page.locator('.popup input.field').fill(choices)
      await page.locator('.popup .btn.primary').click()
    }
  }
  await add('text', 200, 'Full name')
  await expect(page.locator('[data-form-field="Full name"]')).toBeVisible()
  await add('checkbox', 240, 'Agree')
  await add('dropdown', 280, 'Unit', 'Alpha, Bravo')
  await expect(page.locator('[data-form-list] [data-form-field]')).toHaveCount(3)
  // Filled from the list like any form, and saved into the file.
  await page.locator('[data-form-field="Unit"] select').selectOption('Bravo')
  const out = join(src.replace(/[^\\/]+$/, ''), 'Blank form (fields).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Blank form (fields).pdf')
  const form = (await PDFDocument.load(readBytes(out))).getForm()
  expect(form.getFields().map((f) => f.getName())).toEqual(['Full name', 'Agree', 'Unit'])
  expect(form.getDropdown('Unit').getSelected()).toEqual(['Bravo'])
})

test('Field properties and tab order: rename, tooltip, required and length are written; Tab goes by rows, then by hand', async () => {
  // Four text boxes in a 2 by 2 grid, made out of order: bottom right, top left, bottom left, top right.
  const doc = await PDFDocument.create()
  const p1 = doc.addPage([612, 792])
  const form = doc.getForm()
  for (const [name, x, y] of [['BR', 300, 500], ['TL', 72, 600], ['BL', 72, 502], ['TR', 300, 598]] as const) form.createTextField(name).addToPage(p1, { x, y, width: 150, height: 20 })
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Grid form.pdf', await doc.save())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="forms"]').click()
  const fileForm = async () => PDFDocument.load(Uint8Array.from(await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array))))

  await page.locator('[data-form-field="TL"] [data-field-props-open]').click()
  const dlg = page.locator('[data-field-props="TL"]')
  await dlg.locator('[data-prop="name"]').fill('Top left')
  await dlg.locator('[data-prop="tooltip"]').fill('Where the top left box is')
  await page.getByRole('switch', { name: 'Required' }).click()
  await dlg.locator('[data-prop="maxLength"]').fill('5')
  await page.locator('[data-dialog-ok]').click()
  await expect(page.locator('[data-form-field="Top left"]')).toBeVisible()
  const f = (await fileForm()).getForm().getTextField('Top left')
  expect(f.isRequired()).toBe(true)
  expect(f.getMaxLength()).toBe(5)
  expect(String(f.acroField.dict.get(PDFName.of('TU')))).toContain('FEFF') // a text string, as written

  await page.locator('[data-tab-order-open]').click()
  const list = page.locator('[data-tab-page="1"] [data-tab-field]')
  await expect(list).toHaveText(['BR', 'Top left', 'BL', 'TR'])
  await page.locator('[data-tab-page="1"] [data-tab-select]').selectOption('row')
  await expect(list).toHaveText(['Top left', 'TR', 'BL', 'BR'])
  expect(String((await fileForm()).getPage(0).node.get(PDFName.of('Tabs')))).toBe('/R')
  // Moving one by hand makes the order "as listed".
  await page.locator('[data-tab-field="BR"] [data-tab-up]').click()
  await expect(list).toHaveText(['Top left', 'TR', 'BR', 'BL'])
  await expect(page.locator('[data-tab-page="1"] [data-tab-select]')).toHaveValue('listed')
  expect((await fileForm()).getPage(0).node.get(PDFName.of('Tabs'))).toBeUndefined()
})

test('Comments: a summary opens as a new PDF; comments export to XFDF and import into another copy, once', async () => {
  // A note by Casey and Robin's reply to it.
  const doc = await PDFDocument.load(await plain())
  const p1 = doc.getPage(0)
  const note = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [400, 700, 420, 720], T: PDFHexString.fromText('Casey'), Contents: PDFHexString.fromText('Who leads the convoy?') }))
  p1.node.addAnnot(note)
  p1.node.addAnnot(doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [400, 700, 420, 720], IRT: note, T: PDFHexString.fromText('Robin'), Contents: PDFHexString.fromText('Second platoon.') })))
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Reviewed.pdf', await doc.save())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="tools"]').click()

  await page.locator('[data-tool-id="summarize-comments"]').click()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Reviewed (comments).pdf'))
  const sumId = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.name === 'Reviewed (comments).pdf').id)
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, sumId)
  const text = (await pdfPagesText(page, sumId)).join(' ')
  expect(text).toContain('Comments on Reviewed.pdf')
  expect(text).toContain('Who leads the convoy?')
  expect(text).toContain('Second platoon.')

  // Export from the reviewed file.
  await openAndWait(page, src)
  const xfdf = join(tmpDir('press-e2e-xfdf-'), 'Reviewed.xfdf')
  await queuePick(page, 'save', xfdf)
  await page.locator('[data-tool-id="export-comments"]').click()
  await page.locator('[data-choice="xfdf"]').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Exported 2 comments' })).toBeVisible()
  expect(Buffer.from(readBytes(xfdf)).toString('utf8')).toContain('<contents>Who leads the convoy?</contents>')

  // Import into a clean copy: both come in, the reply still answers the note; a second import adds nothing.
  const clean = writeBytes('Clean.pdf', await plain())
  await openAndWait(page, clean)
  for (const expected of ['Imported 2 comments.', 'Imported 0 comments. 2 were already here']) {
    await queuePick(page, 'comments', [xfdf])
    await page.locator('[data-tool-id="import-comments"]').click()
    await expect(page.locator('[data-notice]').filter({ hasText: expected })).toBeVisible()
  }
  const bytes = await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs.find((d: any) => d.name === 'Clean.pdf').bytes as Uint8Array))
  const back = await PDFDocument.load(Uint8Array.from(bytes))
  const annots = back.getPage(0).node.Annots()!.asArray().map((r) => back.context.lookup(r) as PDFDict)
  expect(annots).toHaveLength(2)
  expect(annots[1].get(PDFName.of('IRT'))).toBe(back.getPage(0).node.Annots()!.get(0))
})

test('Compare by look finds a box the words miss; Read aloud reads this page, then to the end, without a sound', async () => {
  const two = await plain()
  const doc = await PDFDocument.load(two)
  doc.getPage(0).drawRectangle({ x: 100, y: 300, width: 150, height: 80, borderWidth: 3 })
  launched = await launch()
  const { page } = launched
  const a = writeBytes('Before.pdf', two)
  const b = writeBytes('After.pdf', await doc.save())
  await showPdfPage(page)
  await openAndWait(page, a)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="compare-pdfs"]').click()
  const dlg = page.locator('[data-compare-pdfs]')
  await queuePick(page, 'pdf', [b])
  await dlg.locator('[data-compare-pick="right"]').click()
  await expect(dlg.locator('[data-compare-summary]')).toContainText('no', { ignoreCase: true, timeout: 15_000 })
  await dlg.locator('[data-compare-mode="look"]').click()
  await expect(dlg.locator('[data-look-summary]')).toHaveText('1 of 2 pages look different.', { timeout: 20_000 })
  await expect(dlg.locator('[data-look-row="1"]')).toHaveAttribute('data-look-changed', 'yes')
  await expect(dlg.locator('[data-look-row="2"]')).toHaveText(/Looks the same/)
  await expect(dlg.locator('[data-look-page="1"] [data-look-diff]')).toBeVisible({ timeout: 15_000 })
  await page.locator('[data-compare-close]').click()

  // Read aloud: a test run records what it would say.
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current?.viewer.getPageView(0)?.renderingState === 3)
  await page.locator('[data-tool-id="read-page"]').click()
  const spoken = (): Promise<{ page: number; text: string }[]> => page.evaluate(async () => (await (globalThis as any).__press.pdf.speech()).spoken)
  await expect.poll(async () => (await spoken()).map((s) => s.page)).toEqual([1])
  expect((await spoken())[0].text).toBe('Plain page 1 The quick brown fox jumps over the lazy dog.')
  await page.locator('[data-tool-id="read-to-end"]').click()
  await expect.poll(async () => (await spoken()).map((s) => s.page)).toEqual([1, 1, 2])
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.currentPageNumber)).toBe(2)
})

test('Search PDFs in a folder finds the words in subfolders and opens a hit; a saved action runs on two files into a folder', async () => {
  const pdfOf = async (pages: string[]): Promise<Uint8Array> => {
    const d = await PDFDocument.create()
    const font = await d.embedFont(StandardFonts.Helvetica)
    for (const t of pages) d.addPage([612, 792]).drawText(t, { x: 72, y: 700, size: 14, font })
    return d.save()
  }
  const dir = tmpDir('press-e2e-search-')
  mkdirSync(join(dir, 'sub'))
  writeFileSync(join(dir, 'Alpha.pdf'), await pdfOf(['The convoy moves at dawn.', 'Nothing here.']))
  writeFileSync(join(dir, 'sub', 'Bravo.pdf'), await pdfOf(['First page.', 'Second convoy leaves at noon.']))
  writeFileSync(join(dir, 'Charlie.pdf'), await pdfOf(['No match.']))
  writeFileSync(join(dir, 'Locked.pdf'), readFileSync(ENCRYPTED_PDF))
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="search-files"]').click()
  await queuePick(page, 'folder', dir)
  await page.locator('[data-search-pick]').click()
  await page.locator('[data-search-query]').fill('convoy')
  await page.locator('[data-search-go]').click()
  await expect(page.locator('[data-search-status]')).toHaveText("2 matches in 4 PDFs. 1 couldn't be read (a password or damage) and were passed over.", { timeout: 20_000 })
  await expect(page.locator('[data-search-file]')).toHaveText([/^Alpha\.pdf/, /^Bravo\.pdf/])
  await page.locator('[data-search-file="Bravo.pdf"] [data-search-hit="2"]').click()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Bravo.pdf'))
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.pdf.bridge.getState().current?.viewer.currentPageNumber)).toBe(2)
  await expect(page.locator('[data-findbar] input').first()).toHaveValue('convoy')

  // A saved action: rotate right, then number the pages; run on two files.
  await page.locator('[data-tool-id="actions"]').click()
  await page.locator('[data-action-new]').click()
  await page.locator('[data-action-name]').fill('Publish')
  await page.locator('[data-step-add]').selectOption('rotate')
  await page.locator('[data-step-add]').selectOption('pageNumbers')
  await page.locator('[data-action-save]').click()
  await expect(page.locator('[data-action="Publish"]')).toBeVisible()
  expect(await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.pdf.actions.map((a: any) => [a.name, a.steps.map((s: any) => s.op)]))).toEqual([['Publish', ['rotate', 'pageNumbers']]])
  const out = tmpDir('press-e2e-actions-')
  await queuePick(page, 'pdf', [join(dir, 'Alpha.pdf'), join(dir, 'Charlie.pdf')])
  await queuePick(page, 'folder', out)
  await page.locator('[data-action-run]').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Ran "Publish" on 2 files' })).toBeVisible({ timeout: 20_000 })
  expect(existsSync(join(out, 'Charlie (Publish).pdf'))).toBe(true)
  const made = await PDFDocument.load(readFileSync(join(out, 'Alpha (Publish).pdf')))
  expect(made.getPages().map((p) => p.getRotation().angle)).toEqual([90, 90])
  // The original is untouched.
  expect((await PDFDocument.load(readFileSync(join(dir, 'Alpha.pdf')))).getPage(0).getRotation().angle).toBe(0)
})

test('Accessibility check lists what fails, and Fix sets the title and the language', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Orders.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="accessibility"]').click()
  const check = (id: string) => page.locator(`[data-access-check="${id}"]`)
  await expect(check('tagged')).toHaveAttribute('data-access-status', 'failed')
  await expect(check('title')).toHaveAttribute('data-access-status', 'failed')
  await expect(check('order')).toHaveAttribute('data-access-status', 'manual')
  await check('title').locator('[data-access-fix]').click()
  const ask = page.getByRole('dialog', { name: 'Title' })
  await expect(ask.locator('input.field')).toHaveValue('Orders')
  await ask.locator('input.field').fill('Field orders')
  await ask.locator('.btn.primary').click()
  await expect(check('title')).toHaveAttribute('data-access-status', 'passed')
  await expect(check('title')).toContainText('"Field orders", shown in the title bar.')
  await check('language').locator('[data-access-fix]').click()
  const lang = page.getByRole('dialog', { name: 'Language' })
  await lang.locator('input.field').fill('en-GB')
  await lang.locator('.btn.primary').click()
  await expect(check('language')).toContainText('en-GB.')
  const bytes = await page.evaluate(() => Array.from((globalThis as any).__press.pdf.store.getState().docs[0].bytes as Uint8Array))
  const doc = await PDFDocument.load(Uint8Array.from(bytes))
  expect(doc.getTitle()).toBe('Field orders')
  expect(String(doc.catalog.get(PDFName.of('Lang')))).toBe('(en-GB)')
})

test('Export pages as pictures draws what was typed into the form', async () => {
  const d = await PDFDocument.create()
  const p = d.addPage([612, 792])
  const f = d.getForm().createTextField('Name')
  f.setText('FILLED IN BY HAND')
  f.addToPage(p, { x: 72, y: 600, width: 300, height: 40 })
  launched = await launch()
  const { page, app } = launched
  const src = writeBytes('Filled.pdf', await d.save())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="export"]').click()
  await page.locator('.popup input.field').first().fill('1')
  await page.locator('[data-dialog-ok]').click()
  const png = join(src.replace(/[^\\/]+$/, ''), 'Filled (page 1).png')
  await expect.poll(() => existsSync(png), { timeout: 15_000 }).toBe(true)
  // The field's box at 150 dpi: dark pixels where the words are.
  const dark = await app.evaluate(({ nativeImage }, file) => {
    const img = nativeImage.createFromPath(file).crop({ x: 150, y: 316, width: 625, height: 83 })
    const px = img.toBitmap()
    let n = 0
    for (let i = 0; i < px.length; i += 4) if (px[i] < 100 && px[i + 1] < 100 && px[i + 2] < 100) n++
    return n
  }, png)
  expect(dark).toBeGreaterThan(200)
})

test('on a page turned 90 degrees, a dragged shape and a dragged link land where they were drawn', async () => {
  const d = await PDFDocument.load(await plain())
  d.getPage(0).setRotation(degrees(90))
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Turned.pdf', await d.save())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)
  const pageBox = async () => (await page.locator('.page[data-page-number="1"]').boundingBox())!
  let box = await pageBox()
  const drag = async (x0: number, y0: number, x1: number, y1: number): Promise<void> => {
    await page.mouse.move(box.x + x0, box.y + y0)
    await page.mouse.down()
    await page.mouse.move(box.x + x1, box.y + y1, { steps: 4 })
    await page.mouse.up()
  }
  const near = (a: { x: number; y: number; width: number; height: number }, b: [number, number, number, number]): void => {
    expect(Math.abs(a.x - (box.x + b[0]))).toBeLessThan(6)
    expect(Math.abs(a.y - (box.y + b[1]))).toBeLessThan(6)
    expect(Math.abs(a.width - (b[2] - b[0]))).toBeLessThan(8)
    expect(Math.abs(a.height - (b[3] - b[1]))).toBeLessThan(8)
  }
  await page.locator('[data-tool="shape"]').click()
  await page.locator('[data-shape-pick="square"]').click()
  await drag(120, 100, 320, 180)
  near((await page.locator('svg[data-mark-kind="shape"] path').boundingBox())!, [120, 100, 320, 180])
  // Saved and opened again: the rectangle is still there and the same size, turned with the page.
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="add-link"]').click()
  // The toolbar is shorter without the shape picker, so the page sits higher now: measure it again.
  box = await pageBox()
  await drag(150, 260, 400, 300)
  await page.locator('.popup input.field').fill('https://example.com')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Link added' })).toBeVisible()
  // Wait for the viewer to load the changed file, then look where the link is.
  await page.waitForFunction(() => {
    const b = (globalThis as any).__press.pdf.bridge.getState().current
    return b.version > 0 && b.viewer.getPageView(0)?.renderingState === 3
  })
  await expect(page.locator('.page[data-page-number="1"] .linkAnnotation')).toHaveCount(1)
  box = await pageBox()
  near((await page.locator('.page[data-page-number="1"] .linkAnnotation').first().boundingBox())!, [150, 260, 400, 300])
})

test('Reduce file size makes a large photo smaller to what the page needs, and the saved file is smaller', async () => {
  launched = await launch()
  const { page } = launched
  // A 3600 x 2400 photo-like picture (noise, so it stays large as a JPEG), made by the window's own canvas.
  const jpeg = new Uint8Array(
    await page.evaluate(async () => {
      const g = globalThis as any
      const c = new g.OffscreenCanvas(3600, 2400)
      const x = c.getContext('2d')
      const img = x.createImageData(3600, 2400)
      for (let i = 0; i < img.data.length; i += 4) {
        img.data[i] = (i * 7) % 255
        img.data[i + 1] = Math.random() * 255
        img.data[i + 2] = (i / 4) % 251
        img.data[i + 3] = 255
      }
      x.putImageData(img, 0, 0)
      const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
      return Array.from(new Uint8Array(await blob.arrayBuffer()))
    })
  )
  const doc = await PDFDocument.create()
  doc.addPage([612, 792]).drawImage(await doc.embedJpg(jpeg), { x: 36, y: 300, width: 540, height: 360 })
  const src = writeBytes('Photo.pdf', await doc.save())
  const before = readBytes(src).length
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="reduce-size"]').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Reduced from' })).toBeVisible({ timeout: 60_000 })
  const out = join(src.replace(/[^\\/]+$/, ''), 'Photo (smaller).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Photo (smaller).pdf')
  const after = readBytes(out)
  expect(after.length).toBeLessThan(before / 2)
  // The picture now has at most 1650 pixels a side (11 in at 150 dpi) and keeps its shape; it is still on the page.
  const saved = await PDFDocument.load(after)
  const sizes: number[][] = []
  for (const [, o] of saved.context.enumerateIndirectObjects()) {
    const d = (o as any).dict as PDFDict | undefined
    if (d?.get(PDFName.of('Subtype'))?.toString() === '/Image') sizes.push([Number(d.get(PDFName.of('Width'))?.toString()), Number(d.get(PDFName.of('Height'))?.toString())])
  }
  expect(sizes).toEqual([[1650, 1100]])
  const st = (await pdfState(page))!
  await viewerReady(page, st.id, 1)
})

test('Convert to a Word document: headings, paragraphs, a list and a picture come across, and it saves as a .docx', async () => {
  launched = await launch()
  const { page } = launched
  const doc = await PDFDocument.create()
  const reg = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const p = doc.addPage([612, 792])
  p.drawText('Range Day Briefing', { x: 72, y: 720, size: 24, font: bold })
  p.drawText('The range opens at dawn and closes at noon.', { x: 72, y: 690, size: 11, font: reg })
  p.drawText('• Eye protection', { x: 72, y: 660, size: 11, font: reg })
  p.drawText('• Ear protection', { x: 72, y: 646, size: 11, font: reg })
  p.drawImage(await doc.embedPng(readBytes(join(__dirname, '../fixtures/word/square.png'))), { x: 72, y: 450, width: 144, height: 144 })
  p.drawText('Lanes', { x: 72, y: 420, size: 16, font: bold })
  p.drawText('Lane one is for zeroing.', { x: 72, y: 396, size: 11, font: reg })
  const src = writeBytes('Briefing.pdf', await doc.save())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="convert-word"]').click()
  await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'is now a Word document' })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('[data-word-bar]')).toBeVisible()
  const shape = await page.evaluate(() => (globalThis as any).__press.word.json().content.map((n: any) => [n.attrs?.style ?? null, n.attrs?.numId ? 'list' : '', (n.content ?? []).map((c: any) => (c.type === 'text' ? c.text : c.type)).join('')]))
  expect(shape).toEqual([
    ['Heading1', '', 'Range Day Briefing'],
    [null, '', 'The range opens at dawn and closes at noon.'],
    ['ListParagraph', 'list', 'Eye protection'],
    ['ListParagraph', 'list', 'Ear protection'],
    [null, '', 'wImage'],
    ['Heading2', '', 'Lanes'],
    [null, '', 'Lane one is for zeroing.']
  ])
  const out = join(src.replace(/[^\\/]+$/, ''), 'Briefing.docx')
  await page.evaluate((path) => (globalThis as any).__press.word.saveTo(path), out)
  const { strFromU8, unzipSync } = await import('fflate')
  const parts = unzipSync(readBytes(out))
  const xml = strFromU8(parts['word/document.xml'])
  expect(xml).toContain('<w:pStyle w:val="Heading1"/>')
  expect(xml).toContain('Range Day Briefing')
  expect(xml).toMatch(/<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr>/)
  expect(Object.keys(parts).filter((k) => /^word\/media\/.+\.png$/.test(k))).toHaveLength(1)
})

test('a form without fields takes text, a check mark, a cross and the date, burned into the page on save', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Paper.pdf', await plain())
  await showPdfPage(page)
  await openAndWait(page, src)
  await page.locator('[data-tools-tab="forms"]').click()
  await expect(page.locator('[data-forms-tab]')).toContainText('no form fields')
  const place = async (kind: string, y: number): Promise<void> => {
    await page.locator(`[data-fill="${kind}"]`).click()
    await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 200, y } })
  }
  await place('check', 200)
  await place('cross', 240)
  await place('date', 280)
  await page.locator('[data-fill="text"]').click()
  await page.locator('.press-capture[data-capture="1"]').click({ position: { x: 200, y: 330 } })
  await page.locator('.popup input.field').fill('Filled in by hand')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('.press-mark.burn')).toHaveCount(4)
  const out = join(src.replace(/[^\\/]+$/, ''), 'Paper (filled).pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs[0].name === 'Paper (filled).pdf')
  const st = (await pdfState(page))!
  await viewerReady(page, st.id, 1)
  const text = (await pdfPagesText(page, st.id))[0]
  expect(text).toContain('Filled in by hand')
  expect(text).toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4}/)
  void queuePick
})

// Redaction that keeps the page's text: mark every "Jane", apply, and the copy that opens can still be searched for
// the rest of the page while the name is gone. The page where the name sits on a picture becomes a picture, and
// the Redact tab says which way each marked page went and why.
import { deflateSync } from 'zlib'
import { expect, test } from '@playwright/test'
import { PDFDocument, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { openPdf, pdfPagesText, pdfState, readBytes, showPdfPage, writeBytes } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** A grey 8x8 PNG. */
function greyPng(): Uint8Array {
  const crcTable = new Int32Array(256).map((_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c
  })
  const chunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'ascii')
    data.copy(out, 8)
    let crc = -1
    for (let i = 4; i < 8 + data.length; i++) crc = crcTable[(crc ^ out[i]) & 0xff] ^ (crc >>> 8)
    out.writeInt32BE(crc ^ -1, 8 + data.length)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(8, 0)
  head.writeUInt32BE(8, 4)
  head.set([8, 0, 0, 0, 0], 8)
  const raw = Buffer.alloc(9 * 8, 160)
  for (let y = 0; y < 8; y++) raw[y * 9] = 0
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

/** Three pages: an opening page, a contact page with the name in plain text, and a photo captioned with the name on it. */
async function contactPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const p1 = doc.addPage([612, 792])
  p1.drawText('Case File', { x: 72, y: 700, size: 22, font })
  const p2 = doc.addPage([612, 792])
  p2.drawText('Contact Sheet', { x: 72, y: 700, size: 22, font })
  p2.drawText('Name: Jane Q. Public', { x: 72, y: 660, size: 12, font })
  p2.drawText('Address: 12 Elm Street', { x: 72, y: 636, size: 12, font })
  const p3 = doc.addPage([612, 792])
  p3.drawText('Photo Page', { x: 72, y: 700, size: 22, font })
  p3.drawImage(await doc.embedPng(greyPng()), { x: 72, y: 500, width: 240, height: 120 })
  p3.drawText('Jane at the gate', { x: 90, y: 520, size: 12, font })
  return doc.save()
}

/** Every stream of the file, inflated, and the file itself, as one text to search. */
async function everything(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const parts = [Buffer.from(bytes).toString('latin1')]
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) parts.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1'))
    parts.push(obj.toString())
  }
  return parts.join('\n')
}

test('apply redactions keeps the text outside the marks and reports each page', async () => {
  launched = await launch()
  const { page } = launched
  const src = writeBytes('Contacts.pdf', await contactPdf())
  const original = readBytes(src)
  await showPdfPage(page)
  await openPdf(page, src)

  await page.locator('[data-tools-tab="redact"]').click()
  await page.locator('[data-redact-terms]').fill('Jane')
  await page.locator('[data-redact-mark-all]').click()
  await expect(page.locator('[data-redact-result]')).toContainText('2 matches marked on 2 pages')
  await page.locator('[data-redact-apply]').click()
  await expect(page.locator('[data-redact-warning]')).toContainText('This removes the marked content for good')
  await expect(page.locator('[data-redact-warning]')).toContainText('keep the rest of their text')
  await page.locator('[data-dialog-ok]').click()
  await expect(page.locator('[data-pdf-tab]')).toHaveCount(2, { timeout: 60_000 })
  const toast = page.locator('.notices .toast').last()
  await expect(toast).toContainText('1 marked page kept its other text and 1 became a picture')
  await expect(toast).toContainText('The original is unchanged')

  // The copy is open, and its Redact tab lists how each marked page went.
  const red = (await pdfState(page))!
  expect(red.name).toBe('Contacts (redacted).pdf')
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, red.id)
  await expect(page.locator('[data-redact-report] li')).toHaveCount(2)
  await expect(page.locator('[data-redact-outcome="2"][data-way="text"]')).toHaveText('p. 2text kept')
  await expect(page.locator('[data-redact-outcome="3"][data-way="picture"]')).toHaveText('p. 3made a picture: a picture lies under a mark')

  // Find still finds the rest of page 2, and not the name.
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  const find = page.locator('[data-findbar] input').first()
  await find.fill('Address')
  await expect(page.locator('[data-find-count]')).toHaveText('1 of 1')
  await find.fill('Jane')
  await expect(page.locator('[data-find-count]')).toHaveText('No matches')
  await page.getByRole('button', { name: 'Close find' }).click()

  const texts = await pdfPagesText(page, red.id)
  expect(texts[1]).toContain('Contact Sheet')
  expect(texts[1]).toContain('Address: 12 Elm Street')
  expect(texts[2].trim()).toBe('')

  // The saved copy holds the name nowhere, even inflated; the original is byte for byte what it was.
  const saved = await everything(readBytes(red.path!))
  expect(saved).not.toContain('Jane')
  expect(saved.toLowerCase()).not.toContain(Buffer.from('Jane', 'latin1').toString('hex'))
  expect(Buffer.from(readBytes(src)).equals(Buffer.from(original))).toBe(true)
})

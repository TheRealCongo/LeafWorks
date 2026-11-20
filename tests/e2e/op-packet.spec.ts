// Scenario op-packet: a new document from the OPORD template, two Planner frames inserted
// as figures, export, an annex PDF merged on, and the last page signed. Every step is checked in the file it made:
// the exported PDF passes Press's checks, the merged file has the right pages with the annex last, and the signature
// is on the last page of the saved file.
import { expect, test, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { deflateSync } from 'zlib'
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import { docText } from './docs'
import { closeLikeUser, launch, tmpDir } from './helpers'
import { TEXT_PDF, copyPdf, pdfPagesText, pdfState, queuePick, readBytes, reopenWithPdfJs, showPdfPage } from './pdfs'

/** A PNG with a plain background and a diagonal route, 480 x 300, made here so the test needs no picture file. */
function routePicture(bg: [number, number, number], line: [number, number, number]): Buffer {
  const [w, h] = [480, 300]
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1)
    for (let x = 0; x < w; x++) {
      const on = Math.abs(y - (x * h) / w) < 6
      const [r, g, b] = on ? line : bg
      raw.set([r, g, b, 255], row + 1 + x * 4)
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (buf: Buffer): number => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc(body))
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const planner = (frame: string) => ({ app: 'planner', board: 'op-board', frame })

/** Planner's way of sending: the picture first, then the payload that names it (written aside and renamed). */
function sendFigure(inbox: string, name: string, caption: string, frame: string, png: Buffer): void {
  mkdirSync(inbox, { recursive: true })
  writeFileSync(join(inbox, `${name}.png`), png)
  writeFileSync(join(inbox, `${name}.json.tmp`), JSON.stringify({ kind: 'figure', from: 'planner', png: `${name}.png`, caption, source: planner(frame) }))
  renameSync(join(inbox, `${name}.json.tmp`), join(inbox, `${name}.json`))
}

/** How many pictures each page of a file draws (its image XObjects), by page. */
async function pictureCounts(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes)
  return doc.getPages().map((p) => {
    const xobjects = p.node.Resources()?.lookup(PDFName.of('XObject'))
    if (!xobjects || !('entries' in xobjects)) return 0
    let n = 0
    for (const [, ref] of (xobjects as any).entries()) {
      const obj = doc.context.lookup(ref)
      if (obj instanceof PDFRawStream && String(obj.dict.get(PDFName.of('Subtype'))) === '/Image') n++
    }
    return n
  })
}

async function goToPage(page: Page, n: number): Promise<void> {
  await page.evaluate((p) => ((globalThis as any).__press.pdf.bridge.getState().current.viewer.currentPageNumber = p), n)
  await page.waitForFunction((p) => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(p - 1)?.renderingState === 3, n)
}

const notice = (page: Page, kind: string) => page.locator(`[data-notice="${kind}"]`)

test('op-packet: OPORD template, two Planner figures, export, annex merged on, last page signed', async () => {
  test.setTimeout(300_000)
  const ud = tmpDir('press-e2e-ud-')
  const inbox = join(ud, 'inbox')
  const dir = tmpDir('press-e2e-doc-')
  const target = join(dir, 'Operation Blue Fox.md')
  const { app, page } = await launch(ud)
  try {
    // A new document from the OPORD template, saved so that figures have a folder to land in.
    await page.evaluate(() => (globalThis as any).__press.page('library'))
    await page.locator('[data-template="opord"]').click()
    await page.locator('.doc-surface').first().waitFor()
    expect(await page.evaluate((p) => (globalThis as any).__press.store.saveTo(p), target)).toBe(true)
    const template = (await docText(page))!
    expect(template).toContain('style: opord')

    // Two Planner frames, each after the paragraph the cursor is in.
    const first = routePicture([20, 40, 90], [255, 200, 40])
    const second = routePicture([70, 20, 30], [120, 220, 255])
    await page.locator('.doc-surface p', { hasText: 'Issued ' }).first().click()
    sendFigure(inbox, 'route-blue', 'Route Blue to the line of departure', 'f-blue', first)
    await expect.poll(() => docText(page), { timeout: 30_000 }).toContain('![Route Blue to the line of departure](figures/route-blue.png)')
    await page.locator('.doc-surface p', { hasText: '1st Platoon attacks' }).first().click()
    sendFigure(inbox, 'route-red', 'Route Red to the objective', 'f-red', second)
    await expect.poll(() => docText(page), { timeout: 30_000 }).toContain('![Route Red to the objective](figures/route-red.png)')
    const text = (await docText(page))!
    const at = (s: string): number => text.indexOf(s)
    expect(at('Issued ')).toBeLessThan(at('![Route Blue'))
    expect(at('![Route Blue')).toBeLessThan(at('## 1. Situation'))
    expect(at('1st Platoon attacks')).toBeLessThan(at('![Route Red'))
    expect(at('![Route Red')).toBeLessThan(at('## 3. Execution'))
    // Both pictures are beside the document and both sources are in the sidecar. Neither insert touched the original
    // template text, so the document still validates as an OPORD.
    expect(readFileSync(join(dir, 'figures', 'route-blue.png')).equals(first)).toBe(true)
    expect(readFileSync(join(dir, 'figures', 'route-red.png')).equals(second)).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, 'Operation Blue Fox.press.json'), 'utf8')).figures).toEqual({
      'figures/route-blue.png': planner('f-blue'),
      'figures/route-red.png': planner('f-red')
    })
    await expect(page.locator('.doc-surface img')).toHaveCount(2)
    expect(await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(1)

    // Export. The checks Press runs on the PDF find no error, and both pictures are in the file.
    expect(await page.evaluate(() => (globalThis as any).__press.store.save())).toBeTruthy()
    await page.evaluate(() => (globalThis as any).__press.exportPdf())
    await expect.poll(() => page.evaluate(() => (globalThis as any).__press.lastExport()), { timeout: 150_000 }).not.toBeNull()
    const exported = await page.evaluate(() => (globalThis as any).__press.lastExport())
    expect(exported.path.endsWith('.pdf')).toBe(true)
    expect(exported.issues.filter((i: any) => i.severity === 'error')).toEqual([])
    expect(exported.pages).toBeGreaterThanOrEqual(2)
    const exportedBytes = readBytes(exported.path)
    const exportedDoc = await PDFDocument.load(exportedBytes)
    expect(exportedDoc.getPageCount()).toBe(exported.pages)
    const exportedPictures = await pictureCounts(exportedBytes)
    expect(exportedPictures.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(2)
    const asExported = Buffer.from(exportedBytes)

    // Merge an annex on the end: the exported packet first, the annex fixture second.
    const annex = copyPdf(TEXT_PDF, 'Annex A.pdf')
    await showPdfPage(page)
    await page.locator('[data-tool-id="merge"]').click()
    await queuePick(page, 'merge', [exported.path, annex])
    await page.locator('[data-merge-add]').click()
    await expect(page.locator('[data-merge-item]')).toHaveCount(2)
    await page.locator('[data-dialog-ok]').click()
    const total = exported.pages + 3
    await page.waitForFunction((n) => (globalThis as any).__press.pdf.bridge.getState().current?.doc.numPages === n, total)
    const merged = (await pdfState(page))!
    expect(merged).toMatchObject({ name: 'Merged.pdf', pages: total })
    const { TEXT_PAGES } = await import('../../scripts/make-pdf-fixtures.mjs')
    const texts = await pdfPagesText(page, merged.id)
    expect(texts).toHaveLength(total)
    // The packet's own pages come first, the three annex pages last and in order.
    expect(texts[0]).toContain('Route Blue to the line of departure')
    for (const [i, lines] of TEXT_PAGES.entries()) {
      const pageText = texts[exported.pages + i].replace(/\s+/g, ' ')
      expect(pageText).toContain(lines[0])
      expect(pageText).toContain(lines[lines.length - 1])
    }
    expect(texts.slice(0, exported.pages).join(' ')).not.toContain('Closing Page')

    // Sign the last page with a typed signature, then save under a new name.
    await goToPage(page, total)
    await page.locator('[data-tool="signature"]').click()
    await page.locator('[data-pad-tab="type"]').click()
    await page.locator('[data-pad-typed]').fill('Alex Reviewer')
    await page.locator('[data-pad-use]').click()
    await page.locator(`.press-capture[data-capture="${total}"]`).click({ position: { x: 250, y: 300 } })
    await expect(page.locator('.press-mark.signature')).toHaveCount(1)
    expect(await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.map((m: any) => ({ kind: m.kind, page: m.page })))).toEqual([{ kind: 'signature', page: total }])

    const out = join(dir, 'Operation Blue Fox packet.pdf')
    await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
    await page.waitForFunction(() => (globalThis as any).__press.pdf.store.getState().docs.some((d: any) => d.name === 'Operation Blue Fox packet.pdf'))
    await expect(page.locator('.notices .toast').last()).toContainText('Saved Operation Blue Fox packet.pdf')

    // The saved file: the right page count, the annex last, and the signature on the last page only.
    const saved = readBytes(out)
    const savedDoc = await PDFDocument.load(saved)
    expect(savedDoc.getPageCount()).toBe(total)
    const savedPictures = await pictureCounts(saved)
    expect(savedPictures.slice(0, exported.pages)).toEqual(exportedPictures)
    expect(savedPictures.slice(exported.pages, total - 1)).toEqual([0, 0])
    expect(savedPictures[total - 1]).toBe(1)
    const reread = await reopenWithPdfJs(saved)
    expect(reread.warnings).toEqual([])
    expect(reread.pages).toBe(total)
    const lastText = (await pdfPagesText(page, (await pdfState(page))!.id)).at(-1)!
    expect(lastText).toContain('The end of the fixture.')

    // The tools never wrote over their inputs: the exported PDF and the annex are as they were.
    expect(Buffer.from(readBytes(exported.path)).equals(asExported)).toBe(true)
    expect(Buffer.from(readBytes(annex)).equals(Buffer.from(readBytes(TEXT_PDF)))).toBe(true)
    await expect(notice(page, 'error')).toHaveCount(0)
  } finally {
    await closeLikeUser(app)
  }
})

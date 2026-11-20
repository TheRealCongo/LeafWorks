// Brief 07, scenario pdf-organize: merge three PDFs, delete page 2, rotate page 5, move page 7 to the front, split off
// pages 1-3. Page counts and order are right. Then undo and redo, extract, and the keyboard-free page operations.
import { existsSync, readdirSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { folder, pdfPagesText, pdfState, queuePick, showPdfPage, viewerReady, writeBytes, readBytes } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** A PDF whose pages say "<label>1", "<label>2" and so on, so order is easy to check. */
async function labelled(label: string, pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let i = 1; i <= pages; i++) doc.addPage([400, 500]).drawText(`${label}${i}`, { x: 60, y: 400, size: 36, font })
  return doc.save()
}

const words = (t: string[]): string[] => t.map((x) => x.trim())

test('merge three PDFs, delete, rotate, move and split', async () => {
  launched = await launch()
  const { page } = launched
  const a = writeBytes('Alpha.pdf', await labelled('A', 3))
  const b = writeBytes('Bravo.pdf', await labelled('B', 2))
  const c = writeBytes('Charlie.pdf', await labelled('C', 3))
  await showPdfPage(page)

  // Merge.
  await page.locator('[data-tool-id="merge"]').click()
  await queuePick(page, 'merge', [a, b, c])
  await page.locator('[data-merge-add]').click()
  await expect(page.locator('[data-merge-item]')).toHaveCount(3)
  await page.locator('[data-dialog-ok]').click()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current?.doc.numPages === 8)
  let st = (await pdfState(page))!
  expect(st.name).toBe('Merged.pdf')
  expect(st.pages).toBe(8)
  expect(words(await pdfPagesText(page, st.id))).toEqual(['A1', 'A2', 'A3', 'B1', 'B2', 'C1', 'C2', 'C3'])
  await expect(page.locator('[data-pdf-tab]')).toHaveCount(1)

  // Delete page 2.
  await page.locator('[data-thumb="2"]').click()
  await page.locator('[data-page-op="delete"]').click()
  await viewerReady(page, st.id, 1)
  expect(words(await pdfPagesText(page, st.id))).toEqual(['A1', 'A3', 'B1', 'B2', 'C1', 'C2', 'C3'])

  // Rotate page 5 (C1) to the right.
  await page.locator('[data-thumb="5"]').click()
  await page.locator('[data-page-op="rotate-right"]').click()
  await viewerReady(page, st.id, 2)
  const rotations = await page.evaluate(async () => {
    const b = (globalThis as any).__press.pdf.bridge.getState().current
    const out: number[] = []
    for (let n = 1; n <= b.doc.numPages; n++) out.push((await b.doc.getPage(n)).rotate)
    return out
  })
  expect(rotations).toEqual([0, 0, 0, 0, 90, 0, 0])

  // Move page 7 to the front.
  await page.locator('[data-thumb="7"]').click()
  await page.locator('[data-page-op="move"]').click()
  await page.locator('.popup input.field').fill('1')
  await page.locator('.popup .btn.primary').click()
  await viewerReady(page, st.id, 3)
  expect(words(await pdfPagesText(page, st.id))).toEqual(['C3', 'A1', 'A3', 'B1', 'B2', 'C1', 'C2'])
  st = (await pdfState(page))!
  expect(st.dirty).toBe(true)
  expect(st.undo).toBe(3)

  // Undo takes the move back; redo does it again.
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.undo'))
  await viewerReady(page, st.id, 4)
  expect(words(await pdfPagesText(page, st.id))[0]).toBe('A1')
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.redo'))
  await viewerReady(page, st.id, 5)
  expect(words(await pdfPagesText(page, st.id))[0]).toBe('C3')

  // Split: pages 1-3 and 4-7 go to a folder.
  const out = folder()
  await page.locator('[data-tool-id="split"]').click()
  await page.locator('.popup input.field').first().fill('1-3, 4-7')
  await queuePick(page, 'folder', out)
  await page.locator('[data-dialog-ok]').click()
  await expect(page.locator('.notices .toast').last()).toContainText('Saved 2 files', { timeout: 15_000 })
  const files = readdirSync(out).sort()
  expect(files).toHaveLength(2)
  const counts: number[] = []
  const firsts: string[] = []
  for (const f of files) {
    const doc = await PDFDocument.load(readBytes(join(out, f)))
    counts.push(doc.getPageCount())
    firsts.push(f)
  }
  expect(counts).toEqual([3, 4])
  expect(firsts[0]).toContain('pages 1-3')
})

test('extract opens a new PDF and can delete the pages afterwards', async () => {
  launched = await launch()
  const { page } = launched
  const a = writeBytes('Delta.pdf', await labelled('D', 5))
  await showPdfPage(page)
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), a)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current?.doc.numPages === 5)
  await page.locator('[data-thumb="2"]').click()
  await page.locator('[data-thumb="3"]').click({ modifiers: ['Shift'] })
  await page.locator('[data-page-op="extract"]').click()
  await page.locator('.popup .toggle').nth(1).click() // Delete after extracting
  await page.locator('[data-dialog-ok]').click()
  await expect(page.locator('[data-pdf-tab]')).toHaveCount(2)
  const tabs = await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs.map((d: any) => ({ name: d.name, pages: d.pages })))
  expect(tabs).toEqual([
    { name: 'Delta.pdf', pages: 3 },
    { name: 'Delta (pages 2-3).pdf', pages: 2 }
  ])
  expect(existsSync(a)).toBe(true)
})

test('merge: each file opens to page pictures where pages are dropped and moved, and the range follows', async () => {
  launched = await launch()
  const { page } = launched
  const a = writeBytes('Alpha.pdf', await labelled('A', 3))
  const b = writeBytes('Bravo.pdf', await labelled('B', 2))
  await showPdfPage(page)
  await page.locator('[data-tool-id="merge"]').click()
  await queuePick(page, 'merge', [a, b])
  await page.locator('[data-merge-add]').click()
  await expect(page.locator('[data-merge-item]')).toHaveCount(2)

  // Alpha's pages: three pictures, drawn.
  await page.locator('[data-merge-expand="Alpha.pdf"]').click()
  await expect(page.locator('[data-merge-page]')).toHaveCount(3)
  await expect(page.locator('[data-merge-page] img')).toHaveCount(3)
  const range = page.getByLabel('Pages of Alpha.pdf')
  await expect(range).toHaveValue('')

  // Drop page 2; the range says 1,3. Bring page 3 forward; it says 3,1.
  await page.locator('[data-merge-drop="2"]').click()
  await expect(range).toHaveValue('1,3')
  await expect(page.locator('[data-merge-page="2"]')).toHaveAttribute('data-merge-on', '0')
  await page.getByRole('button', { name: 'Move page 3 earlier' }).click()
  await expect(range).toHaveValue('3,1')
  // Use page 2 again: it joins at the end because the order is no longer ascending; drop it once more.
  await page.locator('[data-merge-restore="2"]').click()
  await expect(range).toHaveValue('3,1-2')
  await page.locator('[data-merge-drop="2"]').click()
  await expect(range).toHaveValue('3,1')
  // Typing a range changes the strip.
  await range.fill('2')
  await expect(page.locator('[data-merge-page][data-merge-on="1"]')).toHaveCount(1)
  await expect(page.locator('[data-merge-drop]')).toBeDisabled()
  await range.fill('3,1')

  // Dragging a picture reorders too: page 1 onto page 3's place.
  await page.locator('[data-merge-page="1"][data-merge-on="1"]').dragTo(page.locator('[data-merge-page="3"][data-merge-on="1"]'))
  await expect(range).toHaveValue('1,3')
  await range.fill('3,1')

  await page.locator('[data-dialog-ok]').click()
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current?.doc.numPages === 4)
  const st = (await pdfState(page))!
  expect(st.name).toBe('Merged.pdf')
  expect(words(await pdfPagesText(page, st.id))).toEqual(['A3', 'A1', 'B1', 'B2'])
})


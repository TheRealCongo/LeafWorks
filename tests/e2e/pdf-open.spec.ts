// Brief 07, opening and viewing: a PDF opens through the ways Press offers (the bottom bar Open button, Ctrl+O,
// Library Recent, a file named at launch, a dropped file) and shows on the PDF page. The native file dialog is
// replaced in the main process, so the whole path a person takes runs: click, dialog, read, open, draw.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { TG, copyFixture, openDoc } from './docs'
import { launch, type Launched } from './helpers'
import { BROKEN_PDF, ENCRYPTED_PDF, FORM_PDF, GUIDE_PDF, SCANNED_PDF, TEXT_PDF, copyPdf, damagedButReadable, folder, layeredPdf, pdfState, queuePick, writeBytes } from './pdfs'
// The functions given to page.evaluate run in the window; these names are its globals.
declare const document: any
declare const window: any
declare const DataTransfer: any
declare const DragEvent: any

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** The next Open dialog answers with these files. The options it was given are kept in `globalThis.__lastOpen`. */
async function stubOpenDialog(app: ElectronApplication, paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, files) => {
    ;(dialog as any).showOpenDialog = async (...args: any[]) => {
      ;(globalThis as any).__lastOpen = args[args.length - 1]
      return { canceled: false, filePaths: files }
    }
  }, paths)
}

const currentPage = (page: Page): Promise<string> => page.evaluate(() => (globalThis as any).__press.pages.getState().page)

/** True once the viewer shows the PDF with this name and has drawn the page in view. */
async function drawn(page: Page, name: string): Promise<void> {
  await expect(page.locator('[data-pdf-tab].lit')).toContainText(name)
  await page.waitForFunction(() => {
    const b = (globalThis as any).__press.pdf.bridge.getState().current
    return !!b && b.viewer.getPageView(b.viewer.currentPageNumber - 1)?.renderingState === 3
  })
}

test('Open on the bottom bar shows a PDF with pages, a text layer, zoom, page box, Find and thumbnails', async () => {
  launched = await launch()
  const { app, page } = launched
  const path = copyPdf(TEXT_PDF, 'Fieldnotes.pdf')
  expect(await currentPage(page)).toBe('library')
  await stubOpenDialog(app, [path])
  await page.locator('[data-file-action="open"]').click()

  // The dialog offered PDFs first-class, not only Markdown.
  const filters: { name: string; extensions: string[] }[] = await app.evaluate(() => (globalThis as any).__lastOpen.filters)
  expect(filters[0].extensions).toContain('pdf')

  await expect.poll(() => currentPage(page)).toBe('pdf')
  await drawn(page, 'Fieldnotes.pdf')
  const st = await pdfState(page)
  expect(st).toMatchObject({ name: 'Fieldnotes.pdf', pages: 3, page: 1, dirty: false, locked: null })

  // The page is drawn (a canvas with pixels) and its text is selectable.
  const canvas = page.locator('.page[data-page-number="1"] canvas').first()
  await expect(canvas).toBeVisible()
  expect(await canvas.evaluate((c: any) => c.width * c.height)).toBeGreaterThan(100_000)
  await expect(page.locator('.page[data-page-number="1"] .textLayer')).toContainText('Field Notes')

  // Continuous scroll: three pages are in the scroller, and scrolling to the last one moves the page box.
  await expect(page.locator('.page[data-page-number]')).toHaveCount(3)
  const box = page.locator('input[aria-label="Page number"]')
  await expect(box).toHaveValue('1')
  await page.locator('[data-viewer-scroll]').evaluate((el: any) => {
    const third = el.querySelector('.page[data-page-number="3"]')
    el.scrollTop = third.offsetTop - 10
  })
  await expect(box).toHaveValue('3')
  await expect(page.locator('.page[data-page-number="3"] canvas').first()).toBeVisible()

  // Find from the last page, for a word that is only on page 1: the search wraps round and still counts it.
  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  await page.locator('[data-findbar] input').first().fill('fox')
  await expect(page.locator('[data-find-count]')).toHaveText('1 of 2')
  await page.getByRole('button', { name: 'Close find' }).click()

  // Zoom redraws the page at the new size.
  const widthAt = (): Promise<number> => page.locator('.page[data-page-number="3"]').evaluate((el: any) => el.getBoundingClientRect().width)
  await page.locator('select[aria-label="Zoom"]').selectOption('1')
  const w100 = await widthAt()
  await page.locator('select[aria-label="Zoom"]').selectOption('2')
  expect(await widthAt()).toBeGreaterThan(w100 * 1.8)

  // Thumbnails: one per page, and at least the first is drawn.
  await expect(page.locator('[data-thumb]')).toHaveCount(3)
  await expect(page.locator('[data-thumb-drawn]').first()).toBeVisible()
  await expect(page.locator('[data-thumb-count]')).toBeVisible()

  // The DOC readout names it.
  await expect(page.locator('[data-readout="doc"] .val')).toHaveText('Fieldnotes.pdf')
})

test('Ctrl+O opens a second PDF as another tab in the Viewer head, and the tabs switch between them', async () => {
  launched = await launch()
  const { app, page } = launched
  const a = copyPdf(TEXT_PDF, 'First.pdf')
  const b = copyPdf(FORM_PDF, 'Second.pdf')
  await stubOpenDialog(app, [a])
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.open'))
  await expect.poll(() => currentPage(page)).toBe('pdf')
  await drawn(page, 'First.pdf')

  await stubOpenDialog(app, [b])
  await page.keyboard.press('Control+o')
  await drawn(page, 'Second.pdf')
  await expect(page.locator('[data-pdf-tab]')).toHaveCount(2)
  await expect(page.locator('[data-pdf-tab]').nth(0)).toContainText('First.pdf')
  await expect(page.locator('[data-pdf-tab]').nth(1)).toContainText('Second.pdf')

  await page.locator('[data-pdf-tab]').nth(0).locator('.name').click()
  await drawn(page, 'First.pdf')
  expect((await pdfState(page))?.name).toBe('First.pdf')
  await expect(page.locator('[data-readout="doc"] .val')).toHaveAttribute('title', /First\.pdf\nSecond\.pdf/)
})

test('on the PDF page the top bar shows the file name and page of the PDF, and the Write items come back on Write', async () => {
  launched = await launch()
  const { page } = launched
  const caps = (): Promise<string[]> => page.locator('.topbar .readout .cap').allTextContents()
  const val = (id: string) => page.locator(`.topbar [data-readout="${id}"] .val`)
  const writeFacts = async (): Promise<string[]> => [await val('style').innerText(), await val('words').innerText(), await val('issues').innerText()]

  await openDoc(page, copyFixture(join(TG, 'tables.md')))
  await expect(val('doc')).toHaveText('tables.md')
  await expect(val('words')).toHaveText(/^[0-9,]+$/)
  await expect(val('issues')).not.toHaveText('—') // the issue count lands a moment after the open
  const before = await writeFacts()
  expect(before[0]).not.toBe('—')
  expect(await caps()).toEqual(['Doc', 'Style', 'Release', 'Pages', 'Words', 'Issues'])

  // A PDF in front: its file name, its page count and the page in view; nothing of the Write document.
  const path = copyPdf(TEXT_PDF, 'Fieldnotes.pdf')
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await expect.poll(() => currentPage(page)).toBe('pdf')
  await drawn(page, 'Fieldnotes.pdf')
  await expect(val('doc')).toHaveText('Fieldnotes.pdf')
  await expect(val('pdf-page')).toHaveText('1 / 3')
  await page.evaluate(() => ((globalThis as any).__press.pdf.bridge.getState().current.viewer.currentPageNumber = 3))
  await expect(val('pdf-page')).toHaveText('3 / 3')
  expect(await caps()).toEqual(['Doc', 'Page'])
  for (const id of ['style', 'release', 'pages', 'words', 'issues']) await expect(page.locator(`.topbar [data-readout="${id}"]`)).toHaveCount(0)

  // Back on Write the document's items return as they were.
  await page.evaluate(() => (globalThis as any).__press.page('write'))
  await expect(val('doc')).toHaveText('tables.md')
  expect(await caps()).toEqual(['Doc', 'Style', 'Release', 'Pages', 'Words', 'Issues'])
  expect(await writeFacts()).toEqual(before)
})

test('with no PDF open the PDF page shows no facts of the Write document in the top bar', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(join(TG, 'tables.md')))
  await expect(page.locator('.topbar [data-readout="doc"] .val')).toHaveText('tables.md')
  await page.evaluate(() => (globalThis as any).__press.page('pdf'))
  await expect.poll(() => currentPage(page)).toBe('pdf')
  await expect(page.locator('.topbar [data-readout="doc"] .val')).toHaveText('—')
  await expect(page.locator('.topbar [data-readout="pdf-page"] .val')).toHaveText('—')
  expect(await page.locator('.topbar .readout .cap').allTextContents()).toEqual(['Doc', 'Page'])
  for (const id of ['style', 'release', 'pages', 'words', 'issues']) await expect(page.locator(`.topbar [data-readout="${id}"]`)).toHaveCount(0)
})

test('a PDF opens from Library Recent, and opening it again keeps one tab', async () => {
  launched = await launch()
  const { app, page } = launched
  const path = copyPdf(TEXT_PDF, 'Recent me.pdf')
  await stubOpenDialog(app, [path])
  await page.locator('[data-file-action="open"]').click()
  await drawn(page, 'Recent me.pdf')

  await page.evaluate(() => (globalThis as any).__press.page('library'))
  const row = page.locator(`[data-recent-path="${path.replace(/\\/g, '\\\\')}"]`)
  await expect(row).toBeVisible()
  await row.click()
  await expect.poll(() => currentPage(page)).toBe('pdf')
  await drawn(page, 'Recent me.pdf')
  await expect(page.locator('[data-pdf-tab]')).toHaveCount(1)
})

test('a PDF named on the command line opens on the PDF page at launch', async () => {
  const path = copyPdf(TEXT_PDF, 'From launch.pdf')
  launched = await launch(undefined, { args: [path] })
  const { page } = launched
  await expect.poll(() => currentPage(page)).toBe('pdf')
  await drawn(page, 'From launch.pdf')
  await expect(page.locator('.page[data-page-number="1"] .textLayer')).toContainText('Field Notes')
})

test('a PDF dropped on the window opens', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyPdf(TEXT_PDF, 'Dropped.pdf')
  // An input element gives a File that has a path on disk, as a file dragged from Explorer does.
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'drop-source'
    document.body.appendChild(input)
  })
  await page.locator('#drop-source').setInputFiles(path)
  await page.evaluate(() => {
    const file = (document.getElementById('drop-source') as any).files[0]
    const dt = new DataTransfer()
    dt.items.add(file)
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await expect.poll(() => currentPage(page)).toBe('pdf')
  await drawn(page, 'Dropped.pdf')
})

test('an encrypted PDF asks for its password (press), a damaged one says so, a scan shows as images', async () => {
  launched = await launch()
  const { app, page } = launched

  // Encrypted: a wrong password is refused, the right one opens it.
  await stubOpenDialog(app, [ENCRYPTED_PDF])
  await page.locator('[data-file-action="open"]').click()
  await page.locator('.popup input[type="password"]').fill('wrong')
  await page.locator('.popup .btn.primary').click()
  await expect(page.locator('.popup')).toContainText("didn't work")
  await page.locator('.popup input[type="password"]').fill('press')
  await page.locator('.popup .btn.primary').click()
  await drawn(page, 'encrypted.pdf')
  await expect(page.locator('.page[data-page-number="1"] canvas').first()).toBeVisible()
  // Its owner allows everything, so opened with its password it can be changed (and is saved protected again).
  await expect(page.locator('[data-pdf-flag="locked"]')).toHaveCount(0)

  // Damaged but readable: pdf.js rebuilds what it needs. The message names the damage and says what Press can do.
  await stubOpenDialog(app, [damagedButReadable('broken.pdf')])
  await page.locator('[data-file-action="open"]').click()
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog).toContainText('damaged')
  await expect(dialog).toContainText("can't change it")
  await dialog.getByRole('button', { name: 'Open anyway' }).click()
  await drawn(page, 'broken.pdf')
  await expect(page.locator('[data-pdf-flag="locked"]')).toContainText('damaged')

  // Cut short, nothing to rebuild: it says so in plain words and opens nothing new.
  const before = (await pdfState(page))?.id
  await stubOpenDialog(app, [BROKEN_PDF])
  await page.locator('[data-file-action="open"]').click()
  await expect(page.locator('.notices .toast').last()).toContainText("can't open")
  await expect(page.locator('.notices .toast').last()).toContainText('damaged or cut short')
  await expect(page.locator('.popup[role="dialog"]')).toHaveCount(0)
  expect((await pdfState(page))?.id).toBe(before)

  // Scanned: pages are pictures. They show, and the head says how many have no text.
  await stubOpenDialog(app, [SCANNED_PDF])
  await page.locator('[data-file-action="open"]').click()
  await drawn(page, 'scanned.pdf')
  await expect(page.locator('.page[data-page-number="1"] canvas').first()).toBeVisible()
  await expect(page.locator('[data-pdf-flag="notext"]')).toContainText('no text', { timeout: 15_000 })
})

test('a PDF that is no longer there says so and opens nothing', async () => {
  launched = await launch()
  const { app, page } = launched
  await stubOpenDialog(app, [copyPdf(TEXT_PDF, 'gone.pdf') + '.missing.pdf'])
  await page.locator('[data-file-action="open"]').click()
  await expect(page.locator('.notices .toast').last()).toContainText("doesn't exist")
  expect(await pdfState(page)).toBeNull()
})

test('Find can include the text of notes, and Match case and Whole word apply to them too', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyPdf(TEXT_PDF, 'Notes.pdf')
  await page.evaluate(() => (globalThis as any).__press.page('pdf'))
  const id = await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)
  await drawn(page, 'Notes.pdf')
  await page.evaluate((i) => (globalThis as any).__press.pdf.actions.addMark(i, { kind: 'note', page: 2, at: { x: 120, y: 600 }, text: 'Ask legal about the fox wording', color: 'yellow' }), id)

  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  const input = page.locator('[data-findbar] input').first()
  await input.fill('legal')
  await expect(page.locator('[data-find-count]')).toHaveText('No matches')
  await expect(page.locator('[data-find-notes-count]')).toHaveCount(0)

  await page.locator('[data-find-notes-toggle]').click()
  await expect(page.locator('[data-find-notes-count]')).toHaveText('1 in notes')
  await page.locator('[data-find-list-toggle]').click()
  await expect(page.locator('[data-find-note-hit]')).toHaveCount(1)
  await expect(page.locator('[data-find-note-hit]')).toContainText('Page 2')
  await expect(page.locator('[data-find-note-hit]')).toContainText('Ask legal about')

  // The page text and the note both hold "fox".
  await input.fill('fox')
  await expect(page.locator('[data-find-count]')).toContainText('of 2')
  await expect(page.locator('[data-find-notes-count]')).toHaveText('1 in notes')
  // Whole word: "fox" is a word in the note and in the page; "wor" is not a word anywhere.
  await input.fill('wor')
  await page.getByText('Whole word').click()
  await expect(page.locator('[data-find-notes-count]')).toHaveText('None in notes')
  await page.getByText('Whole word').click()
  await expect(page.locator('[data-find-notes-count]')).toHaveText('1 in notes')
  // Match case.
  await input.fill('LEGAL')
  await expect(page.locator('[data-find-notes-count]')).toHaveText('1 in notes')
  await page.getByText('Match case').click()
  await expect(page.locator('[data-find-notes-count]')).toHaveText('None in notes')
})

test('the Pages pane shows Attachments and Layers only when the PDF has them', async () => {
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.page('pdf'))
  const open = (path: string): Promise<string> => page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)

  // A plain PDF has neither.
  await open(copyPdf(TEXT_PDF, 'Plain.pdf'))
  await drawn(page, 'Plain.pdf')
  await expect(page.locator('[data-thumbs-tab]')).toHaveCount(2)
  await expect(page.locator('[data-thumbs-tab="attachments"]')).toHaveCount(0)
  await expect(page.locator('[data-thumbs-tab="layers"]')).toHaveCount(0)

  // Attachments: listed with a size; clicking one saves a copy into the folder the user picks.
  const withFile = await PDFDocument.create()
  withFile.addPage([300, 300])
  await withFile.attach(new TextEncoder().encode('attached words'), 'notes.txt', { mimeType: 'text/plain' })
  await open(writeBytes('Attached.pdf', await withFile.save()))
  await drawn(page, 'Attached.pdf')
  await page.locator('[data-thumbs-tab="attachments"]').click()
  await expect(page.locator('[data-pdf-attachments] li')).toHaveCount(1)
  await expect(page.locator('[data-pdf-attachments] li')).toContainText('notes.txt')
  const out = folder()
  await queuePick(page, 'folder', out)
  await page.locator('[data-pdf-attachments] li button').click()
  await expect.poll(() => existsSync(join(out, 'notes.txt'))).toBe(true)
  expect(readFileSync(join(out, 'notes.txt'), 'utf8')).toBe('attached words')

  // Layers: both start on; hiding one takes its words off the page and leaves the other.
  await open(writeBytes('Layered.pdf', await layeredPdf()))
  await drawn(page, 'Layered.pdf')
  await expect(page.locator('[data-thumbs-tab="layers"]')).toHaveCount(1)
  await page.locator('[data-thumbs-tab="layers"]').click()
  await expect(page.locator('[data-pdf-layers] input[type="checkbox"]')).toHaveCount(2)
  const colours = (): Promise<{ red: number; blue: number }> =>
    page.locator('.page[data-page-number="1"] canvas').first().evaluate((c: any) => {
      // While the viewer redraws the page after a layer is switched, the old canvas has no size: not drawn yet.
      if (c.width === 0 || c.height === 0) return { red: NaN, blue: NaN }
      const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let red = 0
      let blue = 0
      for (let i = 0; i < px.length; i += 4) {
        if (px[i] > 200 && px[i + 1] < 70 && px[i + 2] < 70) red++
        if (px[i + 2] > 200 && px[i] < 70 && px[i + 1] < 70) blue++
      }
      return { red, blue }
    })
  await expect.poll(async () => (await colours()).red).toBeGreaterThan(500)
  expect((await colours()).blue).toBeGreaterThan(500)
  await page.getByLabel('Red words').uncheck()
  await expect.poll(async () => (await colours()).red, { timeout: 10_000 }).toBe(0)
  expect((await colours()).blue).toBeGreaterThan(500)
  await page.getByLabel('Red words').check()
  await expect.poll(async () => (await colours()).red, { timeout: 10_000 }).toBeGreaterThan(500)
})

test('a real document opens: the Studio user guide (46 pages, pictures) draws, searches and lists its pages', async () => {
  launched = await launch()
  const { app, page } = launched
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  const path = copyPdf(GUIDE_PDF, 'ClipWorks User Guide.pdf')
  await stubOpenDialog(app, [path])
  await page.locator('[data-file-action="open"]').click()
  await expect.poll(() => currentPage(page)).toBe('pdf')
  await drawn(page, 'ClipWorks User Guide.pdf')
  expect(await pdfState(page)).toMatchObject({ pages: 46, page: 1, dirty: false, locked: null, noText: [] })
  await expect(page.locator('.page[data-page-number="1"] .textLayer')).toContainText('BIFROST STUDIO')
  await expect(page.locator('[data-thumb]')).toHaveCount(46)

  // A page with a picture on it draws something other than white.
  await page.locator('[data-viewer-scroll]').evaluate((el: any) => {
    const p = el.querySelector('.page[data-page-number="10"]')
    el.scrollTop = p.offsetTop - 10
  })
  const ink = page.locator('.page[data-page-number="10"] canvas').first()
  await expect(ink).toBeVisible()
  await expect
    .poll(() =>
      ink.evaluate((c: any) => {
        const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        let dark = 0
        for (let i = 0; i < px.length; i += 16) if (px[i] < 200) dark++
        return dark
      })
    )
    .toBeGreaterThan(200)

  await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
  await page.locator('[data-findbar] input').first().fill('Studio')
  await expect(page.locator('[data-find-count]')).toHaveText(/^\d+ of \d+$/)
  expect(errors).toEqual([])
})

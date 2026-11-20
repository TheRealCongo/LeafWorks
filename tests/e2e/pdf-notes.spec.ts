// Brief 08, PDF notes as threads (#72, #73) and Compare PDFs (#74): open a PDF with a note, reply, resolve and save;
// reopen it and the thread shows; import notes from reviewers' copies twice and each note is there once; compare two PDFs
// and the change list names the changed page.
import { existsSync, readdirSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { folder, openPdf, pdfState, queuePick, reopenWithPdfJs, showPdfPage, writeBytes } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

interface Note {
  page: number
  author: string
  text: string
}

/** A PDF whose pages say these lines, with these notes (plain /Text annotations, as any reader writes them). */
async function pdfWith(lines: string[], notes: Note[] = [], from?: Uint8Array): Promise<Uint8Array> {
  const doc = from ? await PDFDocument.load(from) : await PDFDocument.create()
  if (!from) {
    const font = await doc.embedFont(StandardFonts.Helvetica)
    lines.forEach((line, i) => {
      const p = doc.addPage([612, 792])
      p.drawText(`Page ${i + 1}`, { x: 72, y: 720, size: 20, font })
      p.drawText(line, { x: 72, y: 680, size: 12, font })
    })
  }
  for (const n of notes) {
    const page = doc.getPage(n.page - 1)
    const ref = doc.context.register(
      doc.context.obj({
        Type: 'Annot',
        Subtype: 'Text',
        Rect: [420, 600, 440, 620],
        Contents: PDFHexString.fromText(n.text),
        T: PDFHexString.fromText(n.author),
        Name: 'Comment',
        F: 4,
        C: [1, 0.9, 0],
        M: PDFString.fromDate(new Date(Date.UTC(2026, 9, 12, 9, 30)))
      })
    )
    const have = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    if (have) have.push(ref)
    else page.node.set(PDFName.of('Annots'), doc.context.obj([ref]))
  }
  return doc.save()
}

const PAGES = ['The meeting is on Tuesday.', 'The price is 40 dollars.', 'Closing words.']

/** What the saved file holds for the annotations on a page: their subtype, text, author and links to other annotations. */
async function annotationsOf(path: string, pageNo: number) {
  const doc = await PDFDocument.load(readFileSync(path))
  const arr = doc.getPage(pageNo - 1).node.lookupMaybe(PDFName.of('Annots'), PDFArray)
  const out: { ref: string; subtype: string; text: string; author: string; irt: string | null; rt: string | null; state: string | null; model: string | null }[] = []
  for (let i = 0; i < (arr?.size() ?? 0); i++) {
    const ref = arr!.get(i)
    const d = arr!.lookup(i, PDFDict)
    const str = (k: string): string => {
      const v = d.get(PDFName.of(k))
      return v instanceof PDFHexString || v instanceof PDFString ? v.decodeText() : ''
    }
    const name = (k: string): string | null => {
      const v = d.get(PDFName.of(k))
      return v ? v.toString().replace(/^\//, '') : null
    }
    out.push({
      ref: ref.toString(),
      subtype: name('Subtype') ?? '',
      text: str('Contents'),
      author: str('T'),
      irt: d.get(PDFName.of('IRT'))?.toString() ?? null,
      rt: name('RT'),
      state: str('State') || null,
      model: str('StateModel') || null
    })
  }
  return out
}

async function openNotes(page: Page): Promise<void> {
  await showPdfPage(page)
  await page.locator('[data-tools-tab="notes"]').click()
}

const noteRows = (page: Page) => page.locator('[data-notes-list] > li')

test('a note takes a reply and is resolved; saved and reopened, the thread shows', async () => {
  launched = await launch()
  const { page } = launched
  const path = writeBytes('Notes.pdf', await pdfWith(PAGES, [{ page: 2, author: 'Maria', text: 'Check the date here.' }]))
  await showPdfPage(page)
  await openPdf(page, path)
  await openNotes(page)
  await expect(noteRows(page)).toHaveCount(1)
  const row = noteRows(page).first()
  await expect(row).toContainText('Maria')
  await expect(row).toContainText('Check the date here.')
  await expect(row).toHaveAttribute('data-note-state', 'open')

  await row.locator('[data-note-reply]').click()
  await page.locator('.popup input.field').fill('Which date do you mean?')
  await page.locator('.popup .btn.primary').click()
  await expect(row.locator('[data-note-replies] li')).toHaveCount(1)
  await expect(row.locator('[data-note-replies] li')).toContainText('Which date do you mean?')

  await row.locator('[data-note-resolve="resolve"]').click()
  await expect(row).toHaveAttribute('data-note-state', 'resolved')
  await expect(row.locator('[data-note-resolve="reopen"]')).toBeVisible()

  const out = join(folder(), 'Notes saved.pdf')
  await page.evaluate((p) => (globalThis as any).__press.pdf.actions.savePdf(undefined, { as: true, path: p }), out)
  await expect.poll(() => (existsSync(out) ? readFileSync(out).length : 0)).toBeGreaterThan(100)

  // In the file: the reply is a /Text annotation tied to the note with /IRT and /RT /R; the state is the standard review state.
  const annots = await annotationsOf(out, 2)
  const note = annots.find((a) => a.text === 'Check the date here.')!
  const reply = annots.find((a) => a.text === 'Which date do you mean?')!
  expect(note.author).toBe('Maria')
  expect(reply.subtype).toBe('Text')
  expect(reply.irt).toBe(note.ref)
  expect(reply.rt).toBe('R')
  const done = annots.find((a) => a.state === 'Completed')!
  expect(done.model).toBe('Review')
  expect(done.irt).toBe(note.ref)
  const read = await reopenWithPdfJs(new Uint8Array(readFileSync(out)))
  expect(read.warnings).toEqual([])
  expect(read.pages).toBe(3)

  // Reopened: one note, its reply under it, resolved.
  await openPdf(page, out)
  await openNotes(page)
  await expect(noteRows(page)).toHaveCount(1)
  await expect(noteRows(page).first()).toHaveAttribute('data-note-state', 'resolved')
  await expect(noteRows(page).first().locator('[data-note-replies] li')).toContainText('Which date do you mean?')
  // Reopen takes it back: the state returns to None.
  await noteRows(page).first().locator('[data-note-resolve="reopen"]').click()
  await expect(noteRows(page).first()).toHaveAttribute('data-note-state', 'open')
})

test('Import notes from copies adds each note once, keeps the authors, writes a new file and leaves the copies alone', async () => {
  launched = await launch()
  const { page } = launched
  const base = await pdfWith(PAGES, [{ page: 2, author: 'Maria', text: 'Check the date here.' }])
  const path = writeBytes('Plan.pdf', base)
  // Two reviewers' copies of the same file: Ines's note is in both, Tom's only in his.
  const ines: Note = { page: 3, author: 'Ines', text: 'Add the sign-off line.' }
  const copyA = writeBytes('Plan - Ines.pdf', await pdfWith([], [ines], base))
  const copyB = writeBytes('Plan - Tom.pdf', await pdfWith([], [ines, { page: 1, author: 'Tom', text: 'Say which room.' }], base))
  const copiesBefore = [readFileSync(copyA), readFileSync(copyB)]

  await showPdfPage(page)
  await openPdf(page, path)
  await openNotes(page)
  await expect(noteRows(page)).toHaveCount(1)

  await queuePick(page, 'pdf', [copyA, copyB])
  await page.locator('[data-import-notes]').click()
  // The merged file is a new one beside the original, and it is the one in front.
  await expect.poll(async () => (await pdfState(page))?.name).toBe('Plan (with notes).pdf')
  const merged = (await pdfState(page))!.path!
  expect(dirname(merged)).toBe(dirname(path))
  await openNotes(page)
  await expect(noteRows(page)).toHaveCount(3)
  const rows = await noteRows(page).allTextContents()
  expect(rows.join('\n')).toContain('Maria')
  expect(rows.join('\n')).toContain('Ines')
  expect(rows.join('\n')).toContain('Tom')
  expect(rows.filter((r) => r.includes('Add the sign-off line.'))).toHaveLength(1)
  // By page: Tom's on page 1, Maria's on page 2, Ines's on page 3.
  expect((await annotationsOf(merged, 1)).map((a) => a.author)).toEqual(['Tom'])
  expect((await annotationsOf(merged, 2)).map((a) => a.author)).toEqual(['Maria'])
  expect((await annotationsOf(merged, 3)).map((a) => a.author)).toEqual(['Ines'])
  // The copies and the original are as they were.
  expect(readFileSync(copyA).equals(copiesBefore[0])).toBe(true)
  expect(readFileSync(copyB).equals(copiesBefore[1])).toBe(true)
  expect(readFileSync(path).equals(Buffer.from(base))).toBe(true)

  // The same copies again: nothing is added and no file is made.
  const files = readdirSync(dirname(path)).sort()
  await queuePick(page, 'pdf', [copyA, copyB])
  await page.locator('[data-import-notes]').click()
  await expect(page.locator('[data-notice]').filter({ hasText: 'No new notes' }).first()).toBeVisible()
  expect(readdirSync(dirname(path)).sort()).toEqual(files)
  await expect(noteRows(page)).toHaveCount(3)
})

test('Summarize notes makes a new draft that lists each note and its replies', async () => {
  launched = await launch()
  const { page } = launched
  const path = writeBytes('Summary.pdf', await pdfWith(PAGES, [{ page: 2, author: 'Maria', text: 'Check the date here.' }]))
  await showPdfPage(page)
  await openPdf(page, path)
  await openNotes(page)
  await noteRows(page).first().locator('[data-note-reply]').click()
  await page.locator('.popup input.field').fill('Which date do you mean?')
  await page.locator('.popup .btn.primary').click()
  await expect(noteRows(page).first().locator('[data-note-replies] li')).toHaveCount(1)
  await page.locator('[data-summarize-notes]').click()
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.pages.getState().page)).toBe('write')
  await expect.poll(async () => (await page.evaluate(() => (globalThis as any).__press.store.text())) ?? '').toContain('Check the date here.')
  const text = (await page.evaluate(() => (globalThis as any).__press.store.text())) as string
  expect(text).toContain('title: Notes on Summary')
  expect(text).toContain('### Page 2')
  expect(text).toContain('**Maria**')
  expect(text).toContain('replied: Which date do you mean?')
})

test('Compare PDFs: the change list names the changed page, Next and Previous step through it, an identical pair has none', async () => {
  launched = await launch()
  const { page } = launched
  const a = writeBytes('Version A.pdf', await pdfWith(PAGES))
  const b = writeBytes('Version B.pdf', await pdfWith(['The meeting is on Tuesday.', 'The price is 45 dollars.', 'Closing words.', 'An appendix was added.']))
  await showPdfPage(page)
  await openPdf(page, a)
  await page.locator('[data-tools-tab="tools"]').click()
  await page.locator('[data-tool-id="compare-pdfs"]').click()
  const dlg = page.locator('[data-compare-pdfs]')
  await expect(dlg).toBeVisible()
  // The PDF in front starts on the left.
  await expect(dlg.locator('[data-compare-name="left"]')).toHaveText('Version A.pdf')
  await queuePick(page, 'pdf', [b])
  await dlg.locator('[data-compare-pick="right"]').click()
  await expect(dlg.locator('[data-compare-name="right"]')).toHaveText('Version B.pdf')
  await expect(dlg.locator('[data-compare-summary]')).toContainText('Left has 3 pages, right has 4 pages')
  const changes = dlg.locator('[data-compare-change]')
  await expect(changes).toHaveCount(2)
  await expect(changes.nth(0)).toHaveAttribute('data-compare-change-page', '2')
  await expect(changes.nth(0)).toContainText('40')
  await expect(changes.nth(0)).toContainText('45')
  await expect(changes.nth(1)).toHaveAttribute('data-compare-change', 'added')
  await expect(changes.nth(1)).toHaveAttribute('data-compare-change-page', '4')
  await expect(dlg.locator('[data-compare-position]')).toHaveText('1 of 2')
  // Both pages are drawn with the changed words marked.
  await expect(dlg.locator('[data-compare-page="left"][data-page="2"] [data-compare-hit]')).not.toHaveCount(0, { timeout: 15_000 })
  await expect(dlg.locator('[data-compare-page="right"][data-page="2"] [data-compare-hit]')).not.toHaveCount(0)
  await dlg.locator('[data-compare-next]').click()
  await expect(dlg.locator('[data-compare-position]')).toHaveText('2 of 2')
  await expect(dlg.locator('[data-compare-page="left"]')).toContainText('No such page on this side')
  await dlg.locator('[data-compare-prev]').click()
  await expect(dlg.locator('[data-compare-position]')).toHaveText('1 of 2')

  // The same file on both sides: no differences, and no list.
  await queuePick(page, 'pdf', [a])
  await dlg.locator('[data-compare-pick="right"]').click()
  await expect(dlg.locator('[data-compare-summary]')).toHaveText('No differences in the text: 3 pages compared.')
  await expect(dlg.locator('[data-compare-change]')).toHaveCount(0)
  await page.locator('[data-compare-close]').click()
  await expect(dlg).toHaveCount(0)
  // Nothing was written.
  expect(readdirSync(dirname(a)).sort()).toEqual(['Version A.pdf'])
})

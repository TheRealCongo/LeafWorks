// Brief 04: export the Studio guide and check the PDF with the original check_guide.py and Press's own checks.
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { expect, test } from '@playwright/test'
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib'
import { launch, type Launched } from './helpers'
import { GUIDE, ROOT, copyFixture, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const REFERENCE_PAGES = 46

/** Exports the focused document through the Proof page's own function and waits for the result. */
async function exportNow(page: Launched['page']): Promise<{ path: string; pages: number; ms: number; issues: { code: string; severity: string; message: string }[] }> {
  await page.evaluate(() => (globalThis as any).__press.exportPdf())
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.lastExport()), { timeout: 120_000 }).not.toBeNull()
  return page.evaluate(() => (globalThis as any).__press.lastExport())
}

/** check_guide.py through scripts/oracles.mjs, which picks the Python (PRESS_PYTHON, uv, python3). */
function checkGuide(pdf: string): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/oracles.mjs'), 'check', pdf], { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

test('the Studio guide exports to a PDF that passes check_guide.py and LeafWorks\' own checks', async () => {
  test.setTimeout(240_000)
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  const r = await exportNow(page)
  // PRESS_EXPORT_OUT keeps a copy of the PDF and the result for a person to look at.
  const out = process.env.PRESS_EXPORT_OUT
  if (out) {
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'guide.pdf'), readFileSync(r.path))
    writeFileSync(join(out, 'result.json'), JSON.stringify(r, null, 1))
  }
  // The PDF is named after the document's title (the fixture keeps its original title), not after its file name.
  expect(r.path).toBe(join(dirname(path), 'Bifrost Studio User Guide.pdf'))
  expect(existsSync(r.path)).toBe(true)
  const errors = r.issues.filter((i) => i.severity === 'error')
  expect(errors, JSON.stringify(errors, null, 1)).toEqual([])
  expect(Math.abs(r.pages - REFERENCE_PAGES)).toBeLessThanOrEqual(2)

  const oracle = checkGuide(r.path)
  expect(oracle.status, oracle.out).toBe(0)

  // Bookmarks: one per part (the cover's parts and every chapter and appendix) with the section bands under them.
  const pdf = await PDFDocument.load(readFileSync(r.path))
  const outlines = pdf.catalog.lookupMaybe(PDFName.of('Outlines'), PDFDict)
  expect(outlines?.has(PDFName.of('First'))).toBe(true)
  expect(pdf.getAuthor() ?? '').toBe('')
  expect(pdf.getCreator()).toMatch(/^LeafWorks /)
  expect(pdf.getTitle()).toBe('Bifrost Studio User Guide')
  // Tagged PDF (on by default): a structure tree, a language and a title.
  expect(pdf.catalog.has(PDFName.of('StructTreeRoot'))).toBe(true)
  expect(pdf.catalog.get(PDFName.of('Lang'))?.toString()).toBe('(en)')

  // For the reviewer: pages 1, 2, 9 and the first table page (page 10) beside the reference's, in test-results/visual/.
  const visual = join(ROOT, 'test-results/visual')
  const shots = spawnSync(process.execPath, [join(ROOT, 'scripts/oracles.mjs'), 'render', r.path, '1,2,9,10', join(visual, 'press')], { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  const ref = spawnSync(process.execPath, [join(ROOT, 'scripts/oracles.mjs'), 'render', join(ROOT, 'tests/fixtures/studio-guide/ClipWorks User Guide.pdf'), '1,2,9,10', join(visual, 'reference')], { cwd: ROOT, encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  expect(shots.status, shots.stderr).toBe(0)
  expect(ref.status, ref.stderr).toBe(0)

  test.info().annotations.push({ type: 'export', description: `${r.pages} pages in ${(r.ms / 1000).toFixed(1)} s` })
})

test('a band forced to the bottom of a page is caught by LeafWorks\' checks', async () => {
  test.setTimeout(240_000)
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  const text = readFileSync(path, 'utf8')
  const band = '## Section II - First Start and the System Check'
  const eol = text.includes(String.fromCharCode(13)) ? String.fromCharCode(13, 10) : String.fromCharCode(10)
  writeFileSync(path, text.replace(band, band + eol + eol + '<!-- pagebreak -->'))
  await openDoc(page, path)
  const r = await exportNow(page)
  const caught = r.issues.filter((i) => i.code === 'band-at-bottom')
  expect(caught.length, JSON.stringify(r.issues, null, 1)).toBeGreaterThan(0)
  const oracle = checkGuide(r.path)
  // Recorded, not asserted: whether the original oracle sees it too.
  const failures = oracle.out.trim().split(String.fromCharCode(10)).slice(1).map((l) => l.trim()).join(' | ') || 'no failures'
  test.info().annotations.push({ type: 'check_guide.py', description: `exit ${oracle.status}: ${failures}` })
  console.log(`check_guide.py on the forced band: exit ${oracle.status}: ${failures}`)
})

test('the Pages pane lays out the guide and reports the page count', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  const t0 = Date.now()
  await page.keyboard.press('Shift+4')
  await expect(page.locator('.readout[data-readout="pages"] .val')).toHaveText(/^\d+$/, { timeout: 60_000 })
  // Includes the 500 ms wait after the last change. Target: re-pagination under 3 s.
  const ms = Date.now() - t0
  test.info().annotations.push({ type: 'pages', description: `laid out in ${ms} ms` })
  console.log(`Pages pane: the guide laid out in ${ms} ms`)
  expect(ms).toBeLessThan(3000 + 500)
  const n = Number(await page.locator('.readout[data-readout="pages"] .val').textContent())
  expect(Math.abs(n - REFERENCE_PAGES)).toBeLessThanOrEqual(2)
  await expect(page.locator('[data-page-size]')).toHaveText('Letter, 612 × 792 pt')
})

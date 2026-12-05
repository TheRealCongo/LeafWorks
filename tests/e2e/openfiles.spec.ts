/**
 * Opening files: .md, .pdf, .docx and .press given at start, handed over by a second start (the single-instance rule),
 * and leafworks:// links with a label. A .docx (Open with, build/installer.nsh) opens as a Word tab on the Write page. A .pdf opens on the PDF page with its first page drawn; a .press is imported (the dialog
 * names the folder inside the work folder, never the real Documents folder) and its document opens in Write.
 */
import { spawn } from 'child_process'
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { pressLink } from '../../src/shared/openRequest'
import { GUIDE, ROOT, TG, copyFixture, docInfo, openDoc } from './docs'
import { launch, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

// The functions given to page.evaluate run in the window; these names are its globals.
declare const document: any
declare const window: any
declare const DataTransfer: any
declare const DragEvent: any

const electronExe = require('electron') as unknown as string
const PDF = join(ROOT, 'tests/fixtures/pdf/text.pdf')
/** The import folder is named after the guide's title; the document keeps the fixture's file name. */
const NAME = 'Bifrost Studio User Guide'
const FILE = 'ClipWorks User Guide.md'
// A leafworks:// link names a file on a Windows drive (parsePressLink refuses any other path), so the specs that make a
// link from a temp folder run on Windows only.
const DRIVE_PATHS = process.platform === 'win32'
const DRIVE_PATHS_WHY = 'leafworks:// links name a Windows drive path; this PC has none'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

interface Opened {
  path: string
  at?: string
  route: string
}
const opened = (page: Page): Promise<Opened[]> => page.evaluate(() => (globalThis as any).__press.opened())
const docNames = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.map((d: { name: string }) => d.name))

const pageId = (page: Page): Promise<string> => page.evaluate(() => (globalThis as any).__press.pages.getState().page)
const pdfNames = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs.map((d: { name: string }) => d.name))
const dialog = (page: Page) => page.locator('.popup[role="dialog"]')

/** The PDF page shows this PDF and its first page is drawn (a canvas with pixels). */
async function pdfOnScreen(page: Page, name: string): Promise<void> {
  await expect.poll(() => pageId(page)).toBe('pdf')
  await expect(page.locator('[data-pdf-tab].lit')).toContainText(name)
  await page.waitForFunction(() => {
    const b = (globalThis as any).__press.pdf.bridge.getState().current
    return !!b && b.viewer.getPageView(b.viewer.currentPageNumber - 1)?.renderingState === 3
  })
  const canvas = page.locator('.page[data-page-number="1"] canvas').first()
  await expect(canvas).toBeVisible()
  expect(await canvas.evaluate((c: any) => c.width * c.height)).toBeGreaterThan(100_000)
}

/**
 * A package of the Studio guide, made by the app itself (Export › Package), in a folder of its own. New packages are
 * .leafworks; with `ext` '.press' the same file is copied to the old name, as a package made before the rename is.
 */
async function makePackage(ext: '.leafworks' | '.press' = '.press'): Promise<string> {
  const out = join(tmpDir('press-e2e-pack-'), 'Guide.leafworks')
  const maker = await launch()
  try {
    await openDoc(maker.page, copyFixture(GUIDE))
    await queuePick(maker.page, 'save', out)
    await maker.page.evaluate(() => void (globalThis as any).__press.runCommand('proof.package'))
    await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  } finally {
    await maker.app.close().catch(() => {})
  }
  if (ext === '.leafworks') return out
  const old = out.replace(/\.leafworks$/, '.press')
  copyFileSync(out, old)
  return old
}

/** A PDF in its own temp folder. */
function copyPdf(): string {
  const dir = tmpDir('press-e2e-pdf-')
  const to = join(dir, 'Scan.pdf')
  copyFileSync(PDF, to)
  return to
}

/** A second start of Press on the same settings folder, as a double-click or "Open with" does. Resolves with its exit code. */
function secondStart(userData: string, args: string[]): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(electronExe, [ROOT, `--user-data-dir=${userData}`, ...args], {
      env: { ...process.env, PRESS_TEST: '1' },
      stdio: 'ignore',
      windowsHide: true
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('The second start did not end: it should hand its files to the first LeafWorks and quit.'))
    }, 30_000)
    child.on('error', reject)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

/** True when the cursor is in the paragraph with this label and the paragraph is on screen. */
async function cursorIn(page: Page, label: string): Promise<boolean> {
  return page.evaluate((l) => {
    const g = globalThis as any
    const el = g.document.querySelector(`.doc-surface [data-label="${l}"]`)
    const sel = g.getSelection()
    if (!el || !sel?.anchorNode) return false
    const r = el.getBoundingClientRect()
    return el.contains(sel.anchorNode) && r.bottom > 0 && r.top < g.innerHeight
  }, label)
}

test('a .md file given at start opens in Write', async () => {
  const md = copyFixture(join(TG, 'crlf.md'))
  launched = await launch(undefined, { args: [md] })
  const { page } = launched
  await expect.poll(() => docNames(page)).toEqual(['crlf.md'])
  await expect(page.locator('.pagetabs [data-page-tab="write"]')).toHaveClass(/lit/)
  await expect(page.locator('.doc-surface').first()).toBeVisible()
  expect(await opened(page)).toEqual([{ path: md, route: 'write' }])
})

test('a .pdf given at start opens on the PDF page with its pages drawn; no document opens', async () => {
  const pdf = copyPdf()
  launched = await launch(undefined, { args: [pdf] })
  const { page } = launched
  await pdfOnScreen(page, 'Scan.pdf')
  expect(await opened(page)).toEqual([{ path: pdf, route: 'pdf' }])
  expect(await pdfNames(page)).toEqual(['Scan.pdf'])
  expect(await docNames(page)).toEqual([])
})

test('a .press file given at start is imported into the work folder and its document opens in Write', async () => {
  test.setTimeout(120_000)
  const pack = await makePackage()
  const work = tmpDir('press-e2e-work-')
  launched = await launch(undefined, { args: [pack], env: { PRESS_WORK_FOLDER: work } })
  const { page } = launched
  // The dialog names a folder inside the work folder; Documents\LeafWorks is never offered in a test run.
  const folder = join(work, NAME)
  await expect(dialog(page)).toContainText('Import package')
  await expect(dialog(page).locator('p')).toContainText(folder)
  await dialog(page).locator('[data-choice="import"]').click()
  await expect.poll(() => docNames(page), { timeout: 30_000 }).toEqual([FILE])
  await expect(page.locator('.pagetabs [data-page-tab="write"]')).toHaveClass(/lit/)
  expect(readFileSync(join(folder, FILE)).equals(readFileSync(GUIDE))).toBe(true)
  expect(readdirSync(join(folder, 'figures'))).toHaveLength(8)
  expect(await opened(page)).toEqual([{ path: pack, route: 'package' }])
})

test('a .leafworks file handed over by a second start asks first; Cancel writes nothing', async () => {
  test.setTimeout(120_000)
  const pack = await makePackage('.leafworks')
  const work = tmpDir('press-e2e-work-')
  launched = await launch(undefined, { env: { PRESS_WORK_FOLDER: work } })
  const { page, userData } = launched
  expect(await secondStart(userData, [pack])).toBe(0)
  await expect(dialog(page)).toContainText('Import package')
  await expect(dialog(page).locator('p')).toContainText(join(work, NAME))
  await dialog(page).locator('[data-choice="cancel"]').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await opened(page)).toEqual([{ path: pack, route: 'package' }])
  expect(await docNames(page)).toEqual([])
  expect(existsSync(join(work, NAME))).toBe(false)
})

test('a .press file dropped on the window goes to Import too', async () => {
  test.setTimeout(120_000)
  const pack = await makePackage()
  const work = tmpDir('press-e2e-work-')
  launched = await launch(undefined, { env: { PRESS_WORK_FOLDER: work } })
  const { page } = launched
  // An input element gives a File that has a path on disk, as a file dragged from Explorer does.
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'drop-source'
    document.body.appendChild(input)
  })
  await page.locator('#drop-source').setInputFiles(pack)
  await page.evaluate(() => {
    const file = (document.getElementById('drop-source') as any).files[0]
    const dt = new DataTransfer()
    dt.items.add(file)
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await expect(dialog(page).locator('p')).toContainText(join(work, NAME))
  await dialog(page).locator('[data-choice="cancel"]').click()
  expect(await opened(page)).toEqual([{ path: pack, route: 'package' }])
  expect(existsSync(join(work, NAME))).toBe(false)
})

test('a .md and a .pdf at start both open, in the order given; other files and switches are ignored', async () => {
  const md = copyFixture(join(TG, 'bom.md'))
  const pdf = copyPdf()
  const txt = join(tmpDir('press-e2e-txt-'), 'notes.txt')
  writeFileSync(txt, 'x')
  launched = await launch(undefined, { args: [pdf, txt, '--some-switch', md] })
  const { page } = launched
  await expect.poll(() => docNames(page)).toEqual(['bom.md'])
  expect(await opened(page)).toEqual([
    { path: pdf, route: 'pdf' },
    { path: md, route: 'write' }
  ])
  expect(await pdfNames(page)).toEqual(['Scan.pdf'])
  // The last file opened decides the page.
  expect(await pageId(page)).toBe('write')
})

test('a second start hands its .md and .pdf to the running LeafWorks, which keeps its one window', async () => {
  launched = await launch()
  const { page, app, userData } = launched
  expect(await opened(page)).toEqual([])
  const md = copyFixture(join(TG, 'crlf.md'))
  const pdf = copyPdf()
  const code = await secondStart(userData, [md, pdf])
  expect(code).toBe(0)
  await expect.poll(() => docNames(page)).toEqual(['crlf.md'])
  expect(await opened(page)).toEqual([
    { path: md, route: 'write' },
    { path: pdf, route: 'pdf' }
  ])
  await pdfOnScreen(page, 'Scan.pdf')
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  // And again: a later start adds to what is open.
  const md2 = copyFixture(join(TG, 'bom.md'))
  expect(await secondStart(userData, [md2])).toBe(0)
  await expect.poll(() => docNames(page)).toEqual(['crlf.md', 'bom.md'])
})

const wordNames = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as any).__press.word.store.getState().docs.map((d: { name: string }) => d.name))

/** A Word document in its own temp folder, named with an upper-case extension as Explorer may hand it over. */
function copyDocx(name = 'Briefing.DOCX'): string {
  const to = join(tmpDir('press-e2e-docx-'), name)
  copyFileSync(join(ROOT, 'tests/fixtures/word/briefing-libreoffice.docx'), to)
  return to
}

test('a .docx given at start (Open with) opens as a Word tab on the Write page', async () => {
  const docx = copyDocx()
  launched = await launch(undefined, { args: [docx] })
  const { page } = launched
  await expect.poll(() => wordNames(page)).toEqual(['Briefing.DOCX'])
  await expect(page.locator('[data-word-bar]')).toBeVisible()
  await expect(page.locator('.pagetabs [data-page-tab="write"]')).toHaveClass(/lit/)
  expect(await opened(page)).toEqual([{ path: docx, route: 'word' }])
  expect(await docNames(page)).toEqual([])
})

test('a second start hands its .docx to the running LeafWorks, which keeps its one window', async () => {
  launched = await launch()
  const { page, app, userData } = launched
  const docx = copyDocx('Plan.docx')
  expect(await secondStart(userData, [docx])).toBe(0)
  await expect.poll(() => wordNames(page)).toEqual(['Plan.docx'])
  await expect(page.locator('[data-word-bar]')).toBeVisible()
  expect(await opened(page)).toEqual([{ path: docx, route: 'word' }])
  // The app's windows: a Word document's hidden layout window (offscreen, never shown) is not one.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.webContents.isOffscreen()).length)).toBe(1)
})

const visible = (app: Launched['app']): Promise<boolean> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => w.isVisible()))

test('a --background start stays hidden; a second --background start shows nothing; a second start with a file still hands it over', async () => {
  // An AI app's connector starts Press with --background: the window exists but is not shown.
  launched = await launch(undefined, { args: ['--background'] })
  const { page, app, userData } = launched
  expect(await visible(app)).toBe(false)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  // The connector starting again changes nothing: no window shown, nothing opened, no second window.
  expect(await secondStart(userData, ['--background'])).toBe(0)
  expect(await visible(app)).toBe(false)
  expect(await opened(page)).toEqual([])
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  // A person opening a file with Press while it runs hidden gets the file in that window.
  const md = copyFixture(join(TG, 'crlf.md'))
  expect(await secondStart(userData, [md])).toBe(0)
  await expect.poll(() => docNames(page)).toEqual(['crlf.md'])
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
})

test('a second start with no files only quits', async () => {
  launched = await launch()
  const { page, userData } = launched
  expect(await secondStart(userData, [])).toBe(0)
  expect(await opened(page)).toEqual([])
  expect(await docNames(page)).toEqual([])
})

test('leafworks:// with at=1-5 opens the guide and puts the cursor in paragraph 1-5', async () => {
  test.skip(!DRIVE_PATHS, DRIVE_PATHS_WHY)
  const guide = copyFixture(GUIDE)
  launched = await launch(undefined, { args: [pressLink(guide, '1-5')] })
  const { page } = launched
  await expect.poll(() => docNames(page)).toEqual(['ClipWorks User Guide.md'])
  await expect.poll(() => cursorIn(page, '1-5')).toBe(true)
  await expect(page.locator('.doc-surface [data-label="1-5"]')).toBeInViewport()
  expect(await opened(page)).toEqual([{ path: guide, at: '1-5', route: 'write' }])
  expect((await docInfo(page))?.dirty).toBe(false)
})

test('a leafworks:// link far down the guide scrolls to it, also from a second start', async () => {
  test.skip(!DRIVE_PATHS, DRIVE_PATHS_WHY)
  launched = await launch()
  const { page, userData } = launched
  const guide = copyFixture(GUIDE)
  expect(await secondStart(userData, [pressLink(guide, 'B-2')])).toBe(0)
  await expect.poll(() => docNames(page)).toEqual(['ClipWorks User Guide.md'])
  await expect.poll(() => cursorIn(page, 'B-2')).toBe(true)
  await expect(page.locator('.doc-surface [data-label="B-2"]')).toBeInViewport()
  // A link to another place in the open document moves the cursor and opens nothing twice.
  expect(await secondStart(userData, [pressLink(guide, '1-5')])).toBe(0)
  await expect.poll(() => cursorIn(page, '1-5')).toBe(true)
  expect(await docNames(page)).toEqual(['ClipWorks User Guide.md'])
})

test('a leafworks:// link to a paragraph that is not there says so and still opens the document', async () => {
  test.skip(!DRIVE_PATHS, DRIVE_PATHS_WHY)
  const guide = copyFixture(GUIDE)
  launched = await launch(undefined, { args: [pressLink(guide, '7-99')] })
  const { page } = launched
  await expect.poll(() => docNames(page)).toEqual(['ClipWorks User Guide.md'])
  await expect(page.locator('[data-notice="warn"]')).toContainText('No paragraph 7-99')
})

test('a leafworks:// link to a PDF opens it on the PDF page', async () => {
  test.skip(!DRIVE_PATHS, DRIVE_PATHS_WHY)
  const pdf = copyPdf()
  launched = await launch(undefined, { args: [pressLink(pdf, 'page 3')] })
  const { page } = launched
  await pdfOnScreen(page, 'Scan.pdf')
  expect(await opened(page)).toEqual([{ path: pdf, at: 'page 3', route: 'pdf' }])
})

test('leafworks:// links LeafWorks will not follow are ignored: a network path, a program, a relative path, another action', async () => {
  launched = await launch()
  const { page, userData } = launched
  // One link per second start: Playwright starts the program through cmd.exe, which reads the % signs of several
  // encoded links at once as variable names, so a launch holds one link at most.
  for (const link of [
    'leafworks://open?path=%5C%5Cserver%5Cshare%5Ca.md',
    'leafworks://open?path=C%3A%5CWindows%5Cnotepad.exe',
    'leafworks://open?path=docs%5Ca.md',
    'leafworks://save?path=C%3A%5Ca.md'
  ]) {
    expect(await secondStart(userData, [link]), link).toBe(0)
  }
  // Nothing was asked for; the app is up and idle.
  await page.waitForTimeout(500)
  expect(await opened(page)).toEqual([])
  expect(await docNames(page)).toEqual([])
  await expect(page.locator('[data-notice]')).toHaveCount(0)
})

test('opening by a link changes nothing on disk', async () => {
  test.skip(!DRIVE_PATHS, DRIVE_PATHS_WHY)
  const guide = copyFixture(GUIDE)
  const before = readFileSync(guide)
  launched = await launch(undefined, { args: [pressLink(guide, '1-5')] })
  const { page } = launched
  await expect.poll(() => docNames(page)).toEqual(['ClipWorks User Guide.md'])
  await expect.poll(() => cursorIn(page, '1-5')).toBe(true)
  expect((await docInfo(page))?.dirty).toBe(false)
  expect(readFileSync(guide).equals(before)).toBe(true)
})

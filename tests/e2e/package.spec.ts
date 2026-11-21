// Packages (.leafworks, and .press from before the rename). The Studio guide is exported as a package and imported in another folder, and the bytes of
// the .md and every figure match; "Leave out review threads" writes a package with none; import confirms the folder and
// never overwrites; a figure from outside the document's folder travels in assets/. Dialogs answer from the test queue
// (press.test.queuePick: 'save' for the package, 'package' for the file to import, 'folder' for the folder to put it in).
import { createHash } from 'crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { basename, dirname, join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { GUIDE, copyFixture, openDoc } from './docs'
import { launch, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** The import folder is named after the guide's title; the document keeps the fixture's file name. */
const NAME = 'Bifrost Studio User Guide'
const FILE = 'ClipWorks User Guide.md'
const STEM = 'ClipWorks User Guide' // a package names the sidecar after the file, not the title
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const run = (page: Page, id: string): Promise<void> => page.evaluate((c) => void (globalThis as any).__press.runCommand(c), id)
const docCount = (page: Page): Promise<number> => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)
const focusedPath = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const st = (globalThis as any).__press.store.docs.getState()
    return st.docs.find((d: any) => d.id === st.focused)?.path ?? null
  })
const zipOf = (file: string): Record<string, Uint8Array> => unzipSync(new Uint8Array(readFileSync(file)))
const dialog = (page: Page) => page.locator('.popup[role="dialog"]')

/** Exports the focused document with the Export › Package command, into a new folder, and waits for the file. */
async function exportPackage(page: Page, name = 'Guide.leafworks'): Promise<string> {
  const out = join(tmpDir('press-e2e-pkg-'), name)
  await queuePick(page, 'save', out)
  await run(page, 'proof.package')
  await expect.poll(() => existsSync(out), { timeout: 30_000 }).toBe(true)
  return out
}

test('the Studio guide exported as .leafworks and imported in another folder: the .md and every figure match', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  const src = copyFixture(GUIDE)
  await openDoc(page, src)
  await page.evaluate(() => (globalThis as any).__press.page('proof'))

  // Export › Package, from the button on the Proof page's Export pane.
  const out = join(tmpDir('press-e2e-pkg-'), 'Guide.leafworks')
  await queuePick(page, 'save', out)
  await page.locator('[data-pane="export"] [data-export-package]').click()
  await expect(page.locator('[data-notice="ok"]')).toContainText('Packed Guide.leafworks: 8 figures')
  const zip = zipOf(out)
  expect(Object.keys(zip).sort()).toEqual([
    'ClipWorks User Guide.md',
    ...['audio', 'color', 'cut', 'deliver', 'edit', 'graphics', 'media', 'photo'].map((n) => `figures/page-${n}.png`),
    'press-package.json'
  ])
  expect(JSON.parse(strFromU8(zip['press-package.json']))).toMatchObject({ format: 'press-package', version: 1, document: FILE })

  // Import it in another folder: the dialog says where it goes, "Choose another folder" picks the folder, Import unpacks.
  const elsewhere = tmpDir('press-e2e-import-')
  await queuePick(page, 'package', out)
  await queuePick(page, 'folder', elsewhere)
  await run(page, 'file.importPackage')
  await expect(dialog(page)).toContainText('Import package')
  await dialog(page).locator('[data-choice="other"]').click()
  const folder = join(elsewhere, NAME)
  await expect(dialog(page).locator('p')).toContainText(folder)
  await dialog(page).locator('[data-choice="import"]').click()

  await expect.poll(() => focusedPath(page), { timeout: 30_000 }).toBe(join(folder, FILE))
  expect(readFileSync(join(folder, FILE)).equals(readFileSync(src))).toBe(true)
  const figures = readdirSync(join(dirname(src), 'figures'))
  expect(figures).toHaveLength(8)
  for (const f of figures) expect(readFileSync(join(folder, 'figures', f)).equals(readFileSync(join(dirname(src), 'figures', f))), f).toBe(true)
  expect(readdirSync(folder).sort()).toEqual([FILE, 'figures'])
  expect(await docCount(page)).toBe(2)
  // The imported document finds its figures.
  const status = await page.evaluate(([doc]) => (globalThis as any).press.files.figures(doc, ['figures/page-media.png']), [join(folder, FILE)])
  expect(status).toEqual({ 'figures/page-media.png': 'ok' })
})

test('Leave out review threads writes a package with no threads and no suggestions in its sidecar', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  const src = copyFixture(GUIDE)
  const sidecar = src.replace(/\.md$/, '.press.json')
  const alice = { id: 'a1', name: 'Alice', color: '#336699', kind: 'person' }
  const text = JSON.stringify(
    {
      format: 'press-sidecar',
      version: 1,
      threads: [{ id: 't1', anchor: { quote: 'Purpose', prefix: '', suffix: '' }, comments: [{ id: 'c1', author: alice, text: 'Is this the right word?', createdAt: '2026-10-18T10:00:00.000Z', mentions: [] }] }],
      suggestions: [{ id: 's1', author: alice, kind: 'text', anchor: { quote: 'Purpose', prefix: '', suffix: '' }, markdown: 'Aim', createdAt: '2026-10-18T10:00:00.000Z', status: 'open' }],
      figures: { 'figures/page-media.png': { app: 'studio', project: 'p1', timecode: '00:00:01:00' } }
    },
    null,
    2
  ) + '\n'
  writeFileSync(sidecar, text)
  await openDoc(page, src)
  await page.evaluate(() => (globalThis as any).__press.page('proof'))

  // By default the review travels with the document.
  const full = zipOf(await exportPackage(page, 'with.leafworks'))
  const kept = JSON.parse(strFromU8(full[`${STEM}.press.json`]))
  expect(kept.threads).toHaveLength(1)
  expect(kept.suggestions).toHaveLength(1)

  const chip = page.locator('[data-pane="export"] [data-export-opt="leave-out-review"]')
  await expect(chip).toHaveAttribute('aria-pressed', 'false')
  await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  const lean = zipOf(await exportPackage(page, 'without.leafworks'))
  const left = JSON.parse(strFromU8(lean[`${STEM}.press.json`]))
  expect(left.threads).toEqual([])
  expect(left.suggestions).toEqual([])
  expect(left.figures).toEqual({ 'figures/page-media.png': { app: 'studio', project: 'p1', timecode: '00:00:01:00' } })
  await expect(page.locator('[data-notice="ok"]').last()).toContainText('1 review thread and 1 suggestion were left out')
  // The writer's own review file is not touched.
  expect(readFileSync(sidecar, 'utf8')).toBe(text)
})

test('import confirms the folder, can be cancelled, and never overwrites: the next import gets a folder of its own', async () => {
  test.setTimeout(150_000)
  launched = await launch()
  const { page } = launched
  const src = copyFixture(GUIDE)
  await openDoc(page, src)
  // The package under its old .press name, as one made before the rename: it still goes to Import.
  const pkg = (await exportPackage(page)).replace(/\.leafworks$/, '.press')
  copyFileSync(pkg.replace(/\.press$/, '.leafworks'), pkg)
  const elsewhere = tmpDir('press-e2e-import-')

  // A package given to Open (the command line, drag and drop) goes to Import. Cancel writes nothing.
  await page.evaluate((p) => void (globalThis as any).__press.open(p), pkg)
  await expect(dialog(page)).toContainText('Import package')
  await expect(dialog(page).locator('p')).toContainText('Nothing that is already on the disk is changed')
  await dialog(page).locator('[data-choice="cancel"]').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await docCount(page)).toBe(1)
  expect(readdirSync(elsewhere)).toEqual([])

  // Open again, pick the folder, import.
  await queuePick(page, 'folder', elsewhere)
  await page.evaluate((p) => void (globalThis as any).__press.open(p), pkg)
  await dialog(page).locator('[data-choice="other"]').click()
  await dialog(page).locator('[data-choice="import"]').click()
  const first = join(elsewhere, NAME)
  await expect.poll(() => focusedPath(page), { timeout: 30_000 }).toBe(join(first, FILE))

  // The first copy is edited; importing the same package again, from the Library, leaves it alone. Open is done once
  // the document is in Recent (its last step), so the page cannot change under the click below.
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.settings.getState().settings.recent.map((r: any) => r.path))).toContain(join(first, FILE))
  writeFileSync(join(first, 'figures', 'page-media.png'), 'EDITED AFTER IMPORT')
  await page.evaluate(() => (globalThis as any).__press.page('library'))
  await queuePick(page, 'package', pkg)
  await queuePick(page, 'folder', elsewhere)
  await page.locator('[data-library-action="import-package"]').click()
  await dialog(page).locator('[data-choice="other"]').click()
  const second = join(elsewhere, `${NAME} (2)`)
  await expect(dialog(page).locator('p')).toContainText(second)
  await dialog(page).locator('[data-choice="import"]').click()
  await expect.poll(() => focusedPath(page), { timeout: 30_000 }).toBe(join(second, FILE))
  expect(readFileSync(join(first, 'figures', 'page-media.png'), 'utf8')).toBe('EDITED AFTER IMPORT')
  expect(readFileSync(join(second, 'figures', 'page-media.png')).equals(readFileSync(join(dirname(src), 'figures', 'page-media.png')))).toBe(true)
  expect(readdirSync(elsewhere).sort()).toEqual([NAME, `${NAME} (2)`])
})

test('a figure from outside the document\'s folder travels in assets/ and the imported document finds it', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  const root = tmpDir('press-e2e-doc-')
  const dir = join(root, 'Work', 'Order')
  mkdirSync(join(dir, 'figures'), { recursive: true })
  mkdirSync(join(root, 'Shared'), { recursive: true })
  const inside = Buffer.concat([PNG, Buffer.from('inside')])
  const above = Buffer.concat([PNG, Buffer.from('above')])
  const far = Buffer.concat([PNG, Buffer.from('far')])
  writeFileSync(join(dir, 'figures', 'in.png'), inside)
  writeFileSync(join(root, 'Work', 'above.png'), above)
  const farPath = join(root, 'Shared', 'Far.PNG')
  writeFileSync(farPath, far)
  const body = (a: string, b: string): string =>
    ['---', 'title: Order', '---', '', '# Chapter 1 - Order', '<!-- header: Order -->', '', '![Figure 1-1. In.](figures/in.png)', '', `![Figure 1-2. Above.](${a}){width=50}`, '', `![Figure 1-3. Far.](${b})`, ''].join('\n')
  const farRef = farPath.replace(/\\/g, '/')
  const doc = join(dir, 'Order.md')
  writeFileSync(doc, body('../above.png', farRef))
  await openDoc(page, doc)

  const out = await exportPackage(page, 'Order.leafworks')
  const zip = zipOf(out)
  const aboveName = `assets/${sha(above)}.png`
  const farName = `assets/${sha(far)}.png`
  expect(Object.keys(zip).sort()).toEqual(['Order.md', 'figures/in.png', aboveName, farName, 'press-package.json'].sort())
  expect(strFromU8(zip['Order.md'])).toBe(body(aboveName, farName))
  // The document on disk is as it was.
  expect(readFileSync(doc, 'utf8')).toBe(body('../above.png', farRef))

  const elsewhere = tmpDir('press-e2e-import-')
  await queuePick(page, 'package', out)
  await queuePick(page, 'folder', elsewhere)
  await run(page, 'file.importPackage')
  await dialog(page).locator('[data-choice="other"]').click()
  await dialog(page).locator('[data-choice="import"]').click()
  const folder = join(elsewhere, 'Order')
  await expect.poll(() => focusedPath(page), { timeout: 30_000 }).toBe(join(folder, 'Order.md'))
  expect(readFileSync(join(folder, ...aboveName.split('/')))).toEqual(above)
  expect(readFileSync(join(folder, ...farName.split('/')))).toEqual(far)
  const status = await page.evaluate(([d, paths]) => (globalThis as any).press.files.figures(d, paths), [join(folder, 'Order.md'), ['figures/in.png', aboveName, farName]] as const)
  expect(status).toEqual({ 'figures/in.png': 'ok', [aboveName]: 'ok', [farName]: 'ok' })
  expect(basename(folder)).toBe('Order')
})

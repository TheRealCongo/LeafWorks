// Library › Templates and File › Save as template: the six built-in
// templates with their thumbnails, a new unsaved document from each, the user's own templates in
// %APPDATA%\LeafWorks\templates (the test's own userData), and the figures that go with one.
import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { longDate } from '../../src/shared/templates'
import { docInfo, docText, openDoc } from './docs'
import { closeLikeUser, launch, tmpDir } from './helpers'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const BUILTIN: [id: string, name: string, style: string][] = [
  ['guide', 'Guide', 'Guide'],
  ['sop', 'SOP', 'Guide'],
  ['opord', 'OPORD', 'OPORD'],
  ['minutes', 'Minutes', 'Paper'],
  ['memo', 'Memo', 'Paper'],
  ['mod-readme', 'Mod readme', 'Paper']
]

const run = (page: Page, id: string) => page.evaluate((c) => (globalThis as any).__press.runCommand(c), id)
const docs = (page: Page) => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)
const focusedDoc = (page: Page) =>
  page.evaluate(() => {
    const st = (globalThis as any).__press.store.docs.getState()
    const d = st.docs.find((x: any) => x.id === st.focused)
    return d ? { path: d.path, name: d.name, dirty: d.dirty, style: d.style, issues: d.issues } : null
  })

test('Library › Templates lists the six built-in templates, and each makes a clean, unsaved document', async () => {
  test.setTimeout(150_000)
  const { app, page } = await launch()
  try {
    await page.evaluate(() => (globalThis as any).__press.page('library'))
    const cards = page.locator('[data-template-kind="builtin"]')
    await expect(cards).toHaveCount(6)
    expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-template')))).toEqual(BUILTIN.map((b) => b[0]))
    expect(await cards.locator('.name').allTextContents()).toEqual(BUILTIN.map((b) => b[1]))
    // Every card has its thumbnail, and it loaded.
    const sizes = await cards.locator('img').evaluateAll((imgs) => imgs.map((i: any) => ({ w: i.naturalWidth as number, h: i.naturalHeight as number })))
    expect(sizes).toHaveLength(6)
    for (const s of sizes) {
      expect(s.w).toBeGreaterThan(100)
      expect(s.h).toBeGreaterThan(s.w) // a portrait page
    }
    await expect(page.locator('[data-template-kind="user"]')).toHaveCount(0)

    let opened = 0
    for (const [id, name, style] of BUILTIN) {
      await page.evaluate(() => (globalThis as any).__press.page('library'))
      await page.locator(`[data-template="${id}"]`).click()
      opened++
      await expect.poll(() => docs(page)).toBe(opened)
      expect(await page.evaluate(() => (globalThis as any).__press.pages.getState().page)).toBe('write')
      const d = (await focusedDoc(page))!
      // Unsaved, and counted as changed, so closing it asks.
      expect(d).toMatchObject({ path: null, name: 'Untitled.md', dirty: true, style })
      await expect.poll(async () => (await focusedDoc(page))!.issues).not.toBeNull()
      const issues = (await focusedDoc(page))!.issues
      expect({ id, errors: issues.errors }).toEqual({ id, errors: 0 })
      const text = (await docText(page))!
      expect(text).toContain(`title: Untitled ${name}`)
      expect(text).toContain(`${longDate(new Date())}`)
      expect(text).not.toMatch(/template:|\{\{/)
    }

    // The same templates are in the command palette's list.
    const commands = await page.evaluate(() => Object.keys((globalThis as any).__press.registry.getState().commands).filter((c) => c.startsWith('template.new.')))
    expect(commands).toHaveLength(6)
    expect(await run(page, 'file.newFromTemplate')).toBe(true)
  } finally {
    await closeLikeUser(app)
  }
})

test('every built-in template exports to a PDF that the checks accept', async () => {
  test.setTimeout(240_000)
  const { app, page } = await launch()
  try {
    for (const [id, name] of BUILTIN) {
      await page.evaluate(() => (globalThis as any).__press.page('library'))
      await page.locator(`[data-template="${id}"]`).click()
      const target = join(tmpDir('press-e2e-doc-'), `${name}.md`)
      expect(await page.evaluate((p) => (globalThis as any).__press.store.saveTo(p), target)).toBe(true)
      await page.evaluate(() => (globalThis as any).__press.exportPdf())
      await expect.poll(() => page.evaluate(() => (globalThis as any).__press.lastExport()), { timeout: 120_000 }).not.toBeNull()
      const r = await page.evaluate(() => (globalThis as any).__press.lastExport())
      expect(existsSync(r.path)).toBe(true)
      const errors = r.issues.filter((i: any) => i.severity === 'error')
      expect({ id, errors }).toEqual({ id, errors: [] })
      expect(r.pages).toBeGreaterThanOrEqual(1)
      test.info().annotations.push({ type: id, description: `${r.pages} page${r.pages === 1 ? '' : 's'}, ${(r.ms / 1000).toFixed(1)} s` })
    }
  } finally {
    await closeLikeUser(app)
  }
})

test('Save as template keeps the document and its figures, and a document made from it brings them along', async () => {
  test.setTimeout(150_000)
  const ud = tmpDir('press-e2e-ud-')
  const dir = tmpDir('press-e2e-doc-')
  mkdirSync(join(dir, 'figures'))
  writeFileSync(join(dir, 'figures', 'logo.png'), PNG)
  const src = join(dir, 'Team memo.md')
  writeFileSync(src, '---\ntitle: Weekly memo\ndate: 3 March 2026\nauthor: Someone Else\n---\n\n## Weekly memo\n\n**To:** Everyone\n\n![Team logo](figures/logo.png)\n\nBody text.\n')
  const { app, page } = await launch(ud)
  const answer = async (text: string): Promise<void> => {
    const field = page.locator('.popup input.field')
    await field.waitFor()
    await field.fill(text)
    await field.press('Enter')
  }
  try {
    await openDoc(page, src)

    expect(await run(page, 'file.saveAsTemplate')).toBe(true)
    await answer('Team memo')
    await answer('A memo for the team')
    await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Saved the template Team memo' })).toBeVisible({ timeout: 30_000 })

    const tpl = join(ud, 'templates')
    const text = readFileSync(join(tpl, 'Team memo.md'), 'utf8')
    expect(text.split(/\r?\n/).slice(0, 6)).toEqual(['---', 'title: {{title}}', 'date: {{date}}', 'author: {{author}}', 'template: Team memo | A memo for the team', '---'])
    expect(text).toContain('![Team logo](figures/logo.png)')
    // The thumbnail is a PNG drawn by the render window, and the figure is kept beside the template.
    const thumb = readFileSync(join(tpl, 'Team memo.png'))
    expect(thumb.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(thumb.length).toBeGreaterThan(2000)
    expect(readFileSync(join(tpl, 'Team memo', 'figures', 'logo.png')).equals(PNG)).toBe(true)
    // Saving the template did not change the document or write beside it.
    expect(readFileSync(src, 'utf8')).toContain('title: Weekly memo')
    expect(existsSync(join(dir, 'Team memo.press.json'))).toBe(false)

    // It is in the Library, under Yours, with its thumbnail.
    await page.evaluate(() => (globalThis as any).__press.page('library'))
    const mine = page.locator('[data-template-kind="user"]')
    await expect(mine).toHaveCount(1)
    await expect(mine.locator('.name')).toHaveText('Team memo')
    await expect(mine.locator('.what')).toHaveText('A memo for the team')
    expect(await mine.locator('img').evaluate((i: any) => i.naturalWidth as number)).toBeGreaterThan(100)

    // A new document from it is unsaved; its figure arrives with the first save.
    await mine.click()
    await expect.poll(() => docs(page)).toBe(2)
    const made = (await focusedDoc(page))!
    expect(made).toMatchObject({ path: null, dirty: true })
    const madeText = (await docText(page))!
    expect(madeText).toContain('title: Untitled Team memo')
    expect(madeText).not.toContain('template:')
    expect(madeText).toContain('![Team logo](figures/logo.png)')
    const target = join(tmpDir('press-e2e-doc-'), 'New memo.md')
    expect(await page.evaluate((p) => (globalThis as any).__press.store.saveTo(p), target)).toBe(true)
    await expect.poll(() => existsSync(join(target, '..', 'figures', 'logo.png'))).toBe(true)
    expect(statSync(join(target, '..', 'figures', 'logo.png')).size).toBe(PNG.length)
    expect((await docInfo(page))!.dirty).toBe(false)

    // Saving under the same name asks before it replaces.
    await openDoc(page, src)
    expect(await run(page, 'file.saveAsTemplate')).toBe(true)
    await answer('Team memo')
    await answer('A shorter description')
    await expect(page.locator('.popup', { hasText: 'Replace the template?' })).toBeVisible()
    expect(readFileSync(join(tpl, 'Team memo.md'), 'utf8')).toContain('A memo for the team')
    await page.locator('.popup .btn.primary').click()
    await expect(page.locator('[data-notice="ok"]').filter({ hasText: 'Saved the template Team memo' }).last()).toBeVisible({ timeout: 30_000 })
    expect(readFileSync(join(tpl, 'Team memo.md'), 'utf8')).toContain('A shorter description')
  } finally {
    await closeLikeUser(app)
  }
})

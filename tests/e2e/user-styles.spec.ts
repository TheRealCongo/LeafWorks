// User styles (docs/spec/files.md, Styles): a style in the settings folder's styles\<id>\ is listed in Library › Styles,
// draws the Draft view with its screen.css and the Pages view with its print.css, and Duplicate copies a built-in one.
import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { launch, tmpDir, type Launched } from './helpers'
import { openDoc, ROOT } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** A user style that is Paper's page with every band in a colour the test reads back (Draft and Pages apart). */
function writeUserStyle(userData: string): void {
  const dir = join(userData, 'styles', 'e2e-style')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'style.json'), JSON.stringify({ format: 'press-style', version: 1, id: 'e2e-style', name: 'E2E Style', description: 'A user style for the e2e run.' }))
  writeFileSync(join(dir, 'print.css'), `${readFileSync(join(ROOT, 'resources/styles/paper/print.css'), 'utf8')}\n.doc .band { color: rgb(1, 2, 3); }\n`)
  writeFileSync(join(dir, 'screen.css'), ".doc-surface[data-style='e2e-style'] [data-tg='band'] { color: rgb(4, 5, 6); }\n")
}

test('a user style is listed, draws the Draft and Pages views, and Duplicate makes one', async () => {
  test.setTimeout(120_000)
  const userData = tmpDir('press-e2e-ud-')
  writeUserStyle(userData)
  launched = await launch(userData)
  const { page } = launched

  // Library › Styles: the built-in styles, then the user's.
  await page.keyboard.press('Shift+1')
  const styles = page.locator('[data-pane="styles"]')
  await expect(styles.locator('[data-style-id="paper"][data-style-kind="builtin"]')).toBeVisible()
  await expect(styles.locator('[data-style-id="e2e-style"][data-style-kind="user"]')).toContainText('E2E Style')

  // A document that names it: the Draft view carries the style and its screen.css.
  const doc = join(tmpDir('press-e2e-doc-'), 'Styled.md')
  writeFileSync(doc, '---\ntitle: Styled\nstyle: e2e-style\n---\n\n## First band\n\nSome text under the band.\n')
  await openDoc(page, doc)
  const band = page.locator('.doc-surface[data-style="e2e-style"] [data-tg="band"]').first()
  await expect(band).toBeVisible()
  expect(await band.evaluate((el) => (globalThis as any).getComputedStyle(el).color)).toBe('rgb(4, 5, 6)')
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('E2E Style')

  // The Pages view lays it out with the style's print.css.
  await page.keyboard.press('Shift+4')
  await expect(page.locator('.readout[data-readout="pages"] .val')).toHaveText(/^\d+$/, { timeout: 60_000 })
  const frame = page.frames().find((f) => f.url().includes('render.html'))!
  await expect.poll(() => frame.evaluate(() => {
    const g = globalThis as any
    const b = g.document.querySelector('.pagedjs_page .band')
    return b ? String(g.getComputedStyle(b).color) : null
  }), { timeout: 30_000 }).toBe('rgb(1, 2, 3)')

  // Duplicate copies a built-in style into the user's folder, and the list shows the copy.
  await page.keyboard.press('Shift+1')
  await styles.locator('[data-style-duplicate="paper"]').click()
  await expect(styles.locator('[data-style-id="paper-copy"][data-style-kind="user"]')).toContainText('Paper copy')
  expect(existsSync(join(userData, 'styles', 'paper-copy', 'print.css'))).toBe(true)
  expect(readFileSync(join(userData, 'styles', 'paper-copy', 'screen.css'), 'utf8')).toContain("[data-style='paper-copy']")
})

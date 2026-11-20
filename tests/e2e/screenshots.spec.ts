import { join } from 'path'
import { test, type Page } from '@playwright/test'
import { launch } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, openDoc } from './docs'

// Screenshots for reviewers. Off in normal runs; to take them:
//   PRESS_SCREENSHOTS=1 npx playwright test screenshots     (on Linux under xvfb-run, after npm run build)
// They go to docs/screenshots/, or to the folder in PRESS_SCREENSHOTS_DIR.
test.skip(!process.env.PRESS_SCREENSHOTS, 'set PRESS_SCREENSHOTS=1 to take the screenshots')

const OUT = process.env.PRESS_SCREENSHOTS_DIR || join(__dirname, '../../docs/screenshots')
const PAGES = ['library', 'write', 'review', 'proof', 'pdf']
const THEMES = ['light', 'dark', 'high-contrast']

async function setTheme(page: Page, id: string): Promise<void> {
  await page.locator('[data-gear]').click()
  await page.locator('[data-settings-tab="appearance"]').click()
  await page.locator(`[data-theme-id="${id}"]`).click()
  await page.keyboard.press('Escape')
  await page.locator('.popup').waitFor({ state: 'detached' })
}

test('01-shell: the Write page in the Light preset', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.evaluate(() => (globalThis as any).__press.page('write'))
    await page.locator('#page-root > .page[data-page="write"]').waitFor()
    await page.evaluate(() => (globalThis as any).document.fonts.ready)
    await page.screenshot({ path: join(OUT, '01-shell.png') })
  } finally {
    await app.close()
  }
})

test('every page with the Studio guide open, in the Light, Dark and High contrast presets', async () => {
  const { app, page } = await launch()
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await openDoc(page, copyFixture(GUIDE))
    await cursorAtEnd(page, '1-22')
    await page.evaluate(() => (globalThis as any).document.fonts.ready)
    for (const theme of THEMES) {
      await setTheme(page, theme)
      for (const p of PAGES) {
        await page.evaluate((id) => (globalThis as any).__press.page(id), p)
        await page.locator(`#page-root > .page[data-page="${p}"]`).waitFor()
        // The Proof page lays the pages out first.
        if (p === 'proof') await page.locator('.readout[data-readout="pages"] .val').filter({ hasText: /^\d+$/ }).waitFor({ timeout: 60_000 })
        await page.waitForTimeout(150)
        await page.screenshot({ path: join(OUT, `${p}-${theme}.png`) })
      }
    }
  } finally {
    await app.close()
  }
})

// The undo checks for ("Undo everywhere, deep"): at least 500 undo steps; undo after Save
// goes back to the text from before the save; Replace all, History restore, an Outline drag and a clean merge are one
// step each.
import { readFileSync, writeFileSync } from 'fs'
import { expect, test, type Page } from '@playwright/test'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'
import { launch, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function start(): Promise<{ page: Page; path: string; original: string }> {
  launched = await launch()
  const path = copyFixture(GUIDE)
  const original = readFileSync(path, 'utf8')
  await openDoc(launched.page, path)
  return { page: launched.page, path, original }
}

test('500 edits and then 500 undos give back the original bytes', async () => {
  test.setTimeout(240_000)
  const { page, original } = await start()
  expect(await docText(page)).toBe(original)
  // Each edit is a character typed in one of two places far apart, so that none joins the one before it in a single undo step.
  const places = ['1-1', '2-5']
  for (let i = 0; i < 500; i++) {
    await cursorAtEnd(page, places[i % 2])
    await page.keyboard.type(i % 10 === 0 ? ' ' : 'x')
  }
  expect(await docText(page)).not.toBe(original)
  expect((await docInfo(page))?.dirty).toBe(true)
  // Every edit was a step of its own: after 499 undos the first edit is still there, and the 500th takes it away.
  for (let i = 0; i < 499; i++) await page.keyboard.press('Control+z')
  expect(await docText(page)).not.toBe(original)
  await page.keyboard.press('Control+z')
  expect(await docText(page)).toBe(original)
  expect((await docInfo(page))?.dirty).toBe(false)
  // Nothing is left to undo, and nothing breaks when it is asked to.
  await page.keyboard.press('Control+z')
  expect(await docText(page)).toBe(original)
})

test('three edits, Save, and three undos give back the text from before the edits', async () => {
  const { page, path, original } = await start()
  for (const [label, text] of [['1-1', ' First.'], ['2-5', ' Second.'], ['5-12', ' Third.']] as const) {
    await cursorAtEnd(page, label)
    await page.keyboard.type(text)
  }
  const edited = (await docText(page))!
  expect(edited).not.toBe(original)
  await page.keyboard.press('Control+s')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(false)
  expect(readFileSync(path, 'utf8')).toBe(edited)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z')
  expect(await docText(page)).toBe(original)
  // The text is not the saved one any more, so the document is changed again; redo brings the edits back.
  expect((await docInfo(page))?.dirty).toBe(true)
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+y')
  expect(await docText(page)).toBe(edited)
  expect((await docInfo(page))?.dirty).toBe(false)
})

test('Replace all is one undo step', async () => {
  const { page, original } = await start()
  await cursorAtEnd(page, '1-1')
  await page.keyboard.press('Control+h')
  await page.locator('[data-find-query]').fill('the ')
  await page.locator('[data-find-replace]').fill('THE ')
  // The counter reads "1 of 42" once the search has run.
  const counter = page.locator('[data-find-count]')
  await expect(counter).toHaveText(/^\d+ of \d+$/)
  expect(Number(((await counter.textContent()) ?? '').split(' of ')[1])).toBeGreaterThan(20)
  await page.locator('[data-find-replace-all]').click()
  const replaced = (await docText(page))!
  expect(replaced).not.toBe(original)
  expect(replaced.split('THE ').length).toBeGreaterThan(20)
  // One Ctrl+Z, from the text.
  await page.keyboard.press('Escape')
  await page.locator('.doc-surface').first().click({ position: { x: 300, y: 6 } })
  await page.keyboard.press('Control+z')
  expect(await docText(page)).toBe(original)
})

test('History restore is one undo step', async () => {
  const { page, path } = await start()
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' Saved words.')
  await page.keyboard.press('Control+s')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(false)
  const saved = (await docText(page))!
  await cursorAtEnd(page, '2-5')
  await page.keyboard.type(' Words after the save.')
  await cursorAtEnd(page, '5-12')
  await page.keyboard.type(' More words after the save.')
  const before = (await docText(page))!
  expect(before).not.toBe(saved)
  await page.evaluate(() => (globalThis as any).__press.runCommand('doc.history'))
  await page.locator('[data-history-entry]').first().click()
  await page.locator('[data-history-restore]').click()
  await expect.poll(() => docText(page)).toBe(saved)
  expect(readFileSync(path, 'utf8')).toBe(saved)
  // One Ctrl+Z puts back everything typed after the save.
  await page.locator('.doc-surface').first().click({ position: { x: 300, y: 6 } })
  await page.keyboard.press('Control+z')
  expect(await docText(page)).toBe(before)
})

test('an Outline drag is one undo step', async () => {
  const { page, original } = await start()
  const from = page.locator('[data-outline-num="1-3"]')
  const to = page.locator('[data-outline-num="1-9"]')
  await expect(from).toBeVisible()
  // Both rows in view before the drag: a pane that scrolls in the middle of a drag drops it. (The Outline starts with
  // the Cover row, so 1-9 sits just below the fold at the test window's size.)
  await to.scrollIntoViewIfNeeded()
  await from.dragTo(to, { targetPosition: { x: 40, y: 12 } })
  await expect.poll(() => docText(page), { message: 'the drag moved the paragraph' }).not.toBe(original)
  await page.locator('.doc-surface').first().click({ position: { x: 300, y: 6 } })
  await page.keyboard.press('Control+z')
  expect(await docText(page)).toBe(original)
  expect((await docInfo(page))?.dirty).toBe(false)
})

test('a clean merge is one undo step', async () => {
  const { page, path } = await start()
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' Mine.')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
  const mine = (await docText(page))!
  // Another program changes a different paragraph on disk.
  writeFileSync(path, readFileSync(path, 'utf8').replace('save often', 'save very often'))
  await expect(page.locator('[data-banner="changed"]')).toBeVisible({ timeout: 15000 })
  await page.locator('[data-banner-action="merge"]').click()
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  const merged = (await docText(page))!
  expect(merged).toContain(' Mine.')
  expect(merged).toContain('save very often')
  await page.locator('.doc-surface').first().click({ position: { x: 300, y: 6 } })
  await page.keyboard.press('Control+z')
  expect(await docText(page)).toBe(mine)
})

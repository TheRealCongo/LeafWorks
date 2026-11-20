import { readFileSync, writeFileSync } from 'fs'
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** Rewrites the file on disk the way another program would, changing the first `from` to `to`. */
function editOnDisk(path: string, from: string, to: string): string {
  const src = readFileSync(path, 'utf8')
  if (!src.includes(from)) throw new Error(`"${from}" is not in the fixture`)
  const next = src.replace(from, to)
  writeFileSync(path, next)
  return next
}

// Text the guide has once each: one near the start (paragraph 1-1) and one far below it.
const NEAR = 'Bifrost-Studio-Setup.exe'
const FAR = 'save often'

test('a clean document reloads when the file changes on disk', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  const next = editOnDisk(path, FAR, 'save very often')
  await expect.poll(() => docText(page), { timeout: 15000 }).toBe(next)
  expect((await docInfo(page))?.dirty).toBe(false)
  await expect(page.locator('[data-banner]')).toHaveCount(0)
})

test('a dirty document offers Merge, and a clean merge keeps both edits', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' Mine.')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
  editOnDisk(path, FAR, 'save very often')
  await expect(page.locator('[data-banner="changed"]')).toBeVisible({ timeout: 15000 })
  await page.locator('[data-banner-action="merge"]').click()
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  const text = (await docText(page))!
  expect(text).toContain(' Mine.')
  expect(text).toContain('save very often')
  // Ours is not on disk yet, so the document stays unsaved.
  expect((await docInfo(page))?.dirty).toBe(true)
})

test('a same-block conflict asks, and Use theirs takes the disk version of that block', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' Mine.')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
  const theirs = editOnDisk(path, NEAR, 'Bifrost-Studio-Setup.exe (theirs)')
  await expect(page.locator('[data-banner="changed"]')).toBeVisible({ timeout: 15000 })
  await page.locator('[data-banner-action="merge"]').click()
  await page.locator('[data-choice="theirs"]').click()
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  const text = (await docText(page))!
  expect(text).not.toContain(' Mine.')
  expect(text).toBe(theirs)
  expect((await docInfo(page))?.dirty).toBe(false)
})

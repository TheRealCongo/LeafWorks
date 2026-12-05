// Planner's Send frames to Press, standalone: a figure payload dropped into the inbox is inserted into the open
// document after the cursor (at the end without one), its picture copied into figures/ and its source recorded in
// the sidecar. The fake sender here is a file pair in the inbox, a PNG and the payload beside it.
import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { docText, openDoc } from './docs'
import { closeLikeUser, launch, tmpDir } from './helpers'

// A 1 x 1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const planner = (frame: string) => ({ app: 'planner', board: 'b1', frame })

/** The blocks of the open document's text, one string each. */
async function blocksOf(page: Page): Promise<string[]> {
  return (await docText(page))!.split(/\r?\n[ \t]*\r?\n/).map((b) => b.trim())
}

/** Planner's way of sending: the picture first, then the payload that names it. */
function sendFigure(inbox: string, name: string, caption: string, frame: string): void {
  mkdirSync(inbox, { recursive: true })
  writeFileSync(join(inbox, `${name}.png`), PNG)
  const json = JSON.stringify({ kind: 'figure', from: 'planner', png: `${name}.png`, caption, source: planner(frame) })
  writeFileSync(join(inbox, `${name}.json.tmp`), json)
  renameSync(join(inbox, `${name}.json.tmp`), join(inbox, `${name}.json`))
}

const notice = (page: Page, kind: string) => page.locator(`[data-notice="${kind}"]`)

test('a figure payload is inserted after the cursor, with its picture and source kept', async () => {
  test.setTimeout(120_000)
  const ud = tmpDir('press-e2e-ud-')
  const inbox = join(ud, 'inbox')
  const dir = tmpDir('press-e2e-doc-')
  const doc = join(dir, 'Order.md')
  writeFileSync(doc, '---\ntitle: Order\ndate: 1 May 2026\n---\n\nFirst paragraph.\n\nSecond paragraph.\n')
  const { app, page } = await launch(ud)
  try {
    await openDoc(page, doc)

    // A document just opened has its cursor at the start, so the first figure goes after the first block.
    sendFigure(inbox, 'frame-one', 'Route Blue', 'f1')
    await expect.poll(() => docText(page), { timeout: 20_000 }).toContain('![Route Blue](figures/frame-one.png)')
    expect((await blocksOf(page)).slice(-3)).toEqual(['First paragraph.', '![Route Blue](figures/frame-one.png)', 'Second paragraph.'])
    expect(readFileSync(join(dir, 'figures', 'frame-one.png')).equals(PNG)).toBe(true)
    const sidecar = JSON.parse(readFileSync(join(dir, 'Order.press.json'), 'utf8'))
    expect(sidecar).toMatchObject({ format: 'press-sidecar', version: 1, figures: { 'figures/frame-one.png': planner('f1') } })
    await expect(notice(page, 'ok').filter({ hasText: 'Route Blue' }).first()).toBeVisible()

    // With the cursor in the last paragraph, the next one goes right after it: at the end.
    await page.locator('.doc-surface p', { hasText: 'Second paragraph.' }).click()
    sendFigure(inbox, 'frame-two', 'Route Red', 'f2')
    await expect.poll(() => docText(page), { timeout: 20_000 }).toContain('![Route Red](figures/frame-two.png)')
    expect((await blocksOf(page)).slice(-4)).toEqual(['First paragraph.', '![Route Blue](figures/frame-one.png)', 'Second paragraph.', '![Route Red](figures/frame-two.png)'])
    expect(JSON.parse(readFileSync(join(dir, 'Order.press.json'), 'utf8')).figures).toEqual({
      'figures/frame-one.png': planner('f1'),
      'figures/frame-two.png': planner('f2')
    })

    // The figures are shown, and each insert is one undo step.
    await expect(page.locator('.doc-surface img').first()).toBeVisible()
    await page.evaluate(() => (globalThis as any).__press.runCommand('edit.undo'))
    expect(await docText(page)).not.toContain('frame-two.png')
    expect(await docText(page)).toContain('frame-one.png')

    // Press alone cannot make a fresh picture: the command says so.
    await page.evaluate(() => (globalThis as any).__press.runCommand('figures.update'))
    await expect(notice(page, 'info').filter({ hasText: 'Open BaseWorks to update figures from RoadWorks.' })).toBeVisible()
  } finally {
    await closeLikeUser(app)
  }
})

test('a figure that arrives with no saved document is not lost: it says what to do and the picture stays in done', async () => {
  test.setTimeout(90_000)
  const ud = tmpDir('press-e2e-ud-')
  const inbox = join(ud, 'inbox')
  const { app, page } = await launch(ud)
  try {
    await page.evaluate(() => (globalThis as any).__press.runCommand('file.new'))
    // New TG document asks for a style first; Create takes the one picked (Paper).
    await page.locator('[data-new-create]').click()
    await page.locator('.doc-surface').first().waitFor()
    const before = await docText(page)
    sendFigure(inbox, 'early', 'Too early', 'f9')
    await expect(notice(page, 'warn').filter({ hasText: 'Save the document first' })).toBeVisible({ timeout: 20_000 })
    expect(await docText(page)).toBe(before)
    expect(existsSync(join(inbox, 'done', 'early.json'))).toBe(true)
    expect(existsSync(join(inbox, 'done', 'early.png'))).toBe(true)
    expect(existsSync(join(inbox, 'early.png'))).toBe(false)
  } finally {
    await closeLikeUser(app)
  }
})

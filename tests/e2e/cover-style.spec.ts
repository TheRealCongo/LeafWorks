// LeafWorks 0.6.0, the style list and the cover on the Write page: one test for each line of the V1 handoff's "Done
// when". Members never see the front matter: the cover is typed on the page, the rest in the Inspector, and the style is
// picked from a list (New TG document, the Style readout, Library > Styles, the bar for a style LeafWorks doesn't have).
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { agentEndpoint, callTool } from './agent'
import { launch, settingsSaved, tmpDir, type Launched } from './helpers'
import { ROOT, copyFixture, docInfo, docText, openDoc } from './docs'
import { openPdf, pdfPagesText } from './pdfs'

const SAMPLE = join(ROOT, 'resources/sample/LeafWorks Sample Guide.md')

let launched: Launched | null = null
// The documents are left with unsaved changes, so the app is closed without the Save question.
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const lf = (s: string | null): string => (s ?? '').replace(/\r\n/g, '\n')
const text = async (page: Page): Promise<string> => lf(await docText(page))
const coverField = (page: Page, key: string): Locator => page.locator(`.lw-cover-wrap .lw-f[data-key="${key}"]`).first()
const titleLines = (page: Page): Locator => page.locator('.lw-cover .cover-title .line')
const lastNotice = (page: Page): Locator => page.locator('[data-notice]').last()
const windowTitle = (app: ElectronApplication): Promise<string> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle() ?? '')
const focusedKey = (page: Page): Promise<string | undefined> => page.evaluate(() => (globalThis as any).document.activeElement?.dataset?.key as string | undefined)
const issueCodes = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const st = (globalThis as any).__press.store.docs.getState()
    return ((st.docs.find((d: any) => d.id === st.focused)?.issues?.issues ?? []) as { code: string }[]).map((i) => i.code)
  })

/** Clicks a field, selects what it holds and types over it, as a person does. */
async function retype(page: Page, el: Locator, value: string): Promise<void> {
  await el.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type(value)
}

/** Exports the focused document through the Proof page's own function and waits for the result. */
async function exportNow(page: Page): Promise<{ path: string }> {
  await page.evaluate(() => (globalThis as any).__press.exportPdf())
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.lastExport()), { timeout: 120_000 }).not.toBeNull()
  return page.evaluate(() => (globalThis as any).__press.lastExport())
}

test("the Sample Guide's cover is typed on the page: each change undoes, marks it unsaved, and reaches Pages and the PDF", async () => {
  test.setTimeout(240_000)
  launched = await launch()
  const { app, page } = launched
  await openDoc(page, copyFixture(SAMPLE))

  // The cover is drawn at the top of the Draft as the Guide prints it, selected, with its details in the Inspector.
  await expect(page.locator('.lw-cover[data-cover="guide"]')).toBeVisible()
  await expect(titleLines(page)).toHaveText(['LEAFWORKS', 'SAMPLE GUIDE'])
  await expect(page.locator('[data-inspector="cover"]')).toBeVisible()
  await expect(page.locator('[data-pane="inspector"] .badge')).toHaveText('Cover')
  await expect(page.locator('[data-outline="cover"]')).toHaveClass(/lit/)
  expect(await page.locator('body').innerText()).not.toMatch(/cover_title|cover_subtitle|front matter/i)

  // The subtitle, the title's second line and the Status text, each typed where it prints.
  await retype(page, coverField(page, 'cover_subtitle'), 'A Changed Subtitle')
  await expect.poll(() => text(page)).toContain('\ncover_subtitle: A Changed Subtitle\n')
  await retype(page, titleLines(page).nth(1), 'CHANGED GUIDE')
  await expect.poll(() => text(page)).toContain('\ncover_title: LEAFWORKS | CHANGED GUIDE\n')
  await retype(page, coverField(page, 'authority'), 'A changed status line.')
  await expect.poll(() => text(page)).toContain('\nauthority: A changed status line.\n')

  // Unsaved: the document, the Editor's name and the window title say so.
  expect((await docInfo(page))?.dirty).toBe(true)
  await expect(page.locator('[data-pane="editor"] .pane-head .badge')).toContainText('●')
  await expect.poll(() => windowTitle(app)).toContain('●')

  // Ctrl+Z takes each change back, the last first, and the document is as saved again.
  await page.keyboard.press('Control+Z')
  await expect.poll(() => text(page)).toContain('\nauthority: A sample guide that comes with LeafWorks.')
  expect(await text(page)).toContain('\ncover_title: LEAFWORKS | CHANGED GUIDE\n')
  await page.keyboard.press('Control+Z')
  await expect.poll(() => text(page)).toContain('\ncover_title: LEAFWORKS | SAMPLE GUIDE\n')
  await expect(titleLines(page)).toHaveText(['LEAFWORKS', 'SAMPLE GUIDE'])
  await page.keyboard.press('Control+Z')
  await expect.poll(() => text(page)).toContain('\ncover_subtitle: A Short Guide to Read, Change and Export\n')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(false)

  // Ctrl+Y puts them back.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Y')
  await expect.poll(() => text(page)).toContain('\nauthority: A changed status line.\n')
  expect(await text(page)).toContain('\ncover_title: LEAFWORKS | CHANGED GUIDE\n')
  expect(await text(page)).toContain('\ncover_subtitle: A Changed Subtitle\n')

  // Pages draws the changed cover.
  await page.evaluate(() => (globalThis as any).__press.page('proof'))
  await expect(page.locator('.readout[data-readout="pages"] .val')).toHaveText(/^\d+$/, { timeout: 60_000 })
  const frame = page.frames().find((f) => f.url().includes('render.html'))!
  await expect
    .poll(() => frame.evaluate(() => String((globalThis as any).document.querySelector('.pagedjs_page')?.textContent ?? '')), { timeout: 60_000 })
    .toContain('CHANGED GUIDE')

  // Export PDF writes it; the PDF page shows it.
  const r = await exportNow(page)
  await page.evaluate(() => (globalThis as any).__press.page('pdf'))
  const id = await openPdf(page, r.path)
  const first = (await pdfPagesText(page, id))[0] ?? ''
  expect(first.replace(/\s+/g, '').toUpperCase()).toContain('CHANGEDGUIDE')
  expect(first).toContain('A changed status line.')
})

test('New TG document asks for a style, the Style readout switches it, and Library › Styles uses one for the document', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched

  // Ctrl+N: the style comes first. Esc leaves without a document.
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.new'))
  const dialog = page.locator('.popup.lw-new')
  await expect(dialog).toBeVisible()
  // The dialog listens for Esc once it has been drawn: press again until it has.
  await expect(async () => {
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0, { timeout: 500 })
  }).toPass()
  expect(await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(0)

  await page.evaluate(() => (globalThis as any).__press.runCommand('file.new'))
  await expect(dialog.locator('.pane-head .title')).toHaveText('New TG document')
  await expect(dialog.locator('[data-pick]')).toHaveCount(5)
  await expect(dialog.locator('[data-pick="paper"]')).toHaveAttribute('aria-selected', 'true')
  await expect(dialog.locator('[data-pick="guide"] .style-page')).toHaveText('Letter, margins 1 / 0.8 / 0.78 / 0.96 in, cover')
  await expect(dialog.locator('.acts .btn.primary')).toHaveText('Create')
  await dialog.locator('[data-pick="guide"]').click()
  await expect(dialog.locator('[data-pick="guide"]')).toHaveAttribute('aria-selected', 'true')
  await dialog.locator('[data-new-create]').click()
  await expect(dialog).toHaveCount(0)

  // A new Guide: its cover waits for its lines, with the fields it needs written empty, and nothing unsaved yet.
  await expect(page.locator('.lw-cover[data-cover="guide"]')).toBeVisible()
  expect(await text(page)).toMatch(/^---\nstyle: guide\ntitle:\ncover_title:\ncover_subtitle:\nauthority:\ndate:\n---/)
  expect((await docInfo(page))?.dirty).toBe(false)
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('Guide')
  await titleLines(page).first().click()
  await page.keyboard.type('FIELD MANUAL')
  await expect.poll(() => text(page)).toContain('\ncover_title: FIELD MANUAL\n')

  // The Style readout opens the same list; a pick switches the style and says what is still needed.
  await page.locator('button[data-readout="style"]').click()
  const pick = page.locator('[data-style-pick]')
  await expect(pick.locator('[data-pick="guide"]')).toHaveAttribute('aria-selected', 'true')
  await pick.locator('[data-pick="training-guide"]').click()
  await expect(lastNotice(page)).toHaveText(/^Switched to Training Guide; F8 takes you to the \d+ empty fields? it needs\./)
  await expect.poll(() => text(page)).toContain('\nstyle: training-guide\n')
  expect(await text(page)).toContain('\ndistribution_1:\n')
  expect(await text(page)).toContain('\ncover_title: FIELD MANUAL\n')
  await expect(page.locator('.lw-cover[data-cover="training-guide"]')).toBeVisible()
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('Training Guide')
  // Ctrl+Z switches it back, though the focus is in no text.
  await page.keyboard.press('Control+Z')
  await expect.poll(() => text(page)).toContain('\nstyle: guide\n')
  await expect(page.locator('.lw-cover[data-cover="guide"]')).toBeVisible()

  // Library › Styles: plain words, no style ids, Use for this document on each row and In use on the current one.
  await page.evaluate(() => (globalThis as any).__press.page('library'))
  const styles = page.locator('[data-styles]')
  await expect(styles.locator('[data-styles-intro]')).toContainText('Use for this document gives the document in front, Untitled.md, that look')
  await expect(styles.locator('[data-style-in-use="guide"]')).toHaveText('In use')
  await expect(styles.locator('[data-style-use]')).toHaveCount(4)
  await expect(styles.locator('.style-id')).toHaveCount(0)
  await styles.locator('[data-style-use="memo"]').click()
  await expect(lastNotice(page)).toContainText('Untitled.md now prints as Memorandum')
  await expect(styles.locator('[data-style-in-use="memo"]')).toHaveText('In use')
  expect(await text(page)).toContain('\nstyle: memo\n')
  await lastNotice(page).locator('.btn', { hasText: 'Show the cover' }).click()
  await expect(page.locator('.lw-cover[data-cover="memo"]')).toBeVisible()
})

test("a guided SOP's distribution lines and signature are typed in the Inspector, and the front matter never shows", async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.page('library'))
  await page.locator('[data-guided-type="example/sop"]').click()
  await page.locator('[data-guided-create]').click()
  await expect(page.locator('.lw-cover[data-cover="memo"]')).toBeVisible()
  const panel = page.locator('[data-inspector="cover"]')
  await expect(panel).toBeVisible()

  // Each question the form left in a line is a blank: click it and type the answer over it.
  await panel.locator('[data-field-key="distribution_1"] .lw-ask').click()
  await page.keyboard.type('FM 3-21.8')
  await expect.poll(() => text(page)).toMatch(/^distribution_1: Distribution: Unit training use only\. Adapted for the game from FM 3-21\.8,$/m)
  await panel.locator('[data-field-key="distribution_2"] .lw-ask').click()
  await page.keyboard.type('The Infantry Rifle Platoon and Squad')
  await expect.poll(() => text(page)).toMatch(/^distribution_2: The Infantry Rifle Platoon and Squad, and the \S+ standing procedures\.$/m)

  // The signature: name, rank and unit, title.
  const sig = panel.locator('[data-field-key="signature"] .lw-f')
  await expect(sig).toHaveCount(3)
  await sig.nth(0).click()
  await page.keyboard.type('JOHN A. SMITH')
  await sig.nth(1).click()
  await page.keyboard.type('SSG, 1st Example Company')
  await sig.nth(2).click()
  await page.keyboard.type('Training NCO')
  await expect.poll(() => text(page)).toMatch(/^signature: JOHN A\. SMITH \| SSG, 1st Example Company \| Training NCO$/m)

  // The first page's header shows the lines as they print; nothing anywhere shows the front matter.
  await expect(page.locator('.lw-pubhead')).toContainText('Adapted for the game from FM 3-21.8,')
  expect(await page.locator('body').innerText()).not.toMatch(/distribution_1|signature:|front matter|^---$/im)
})

test('a document that names a Bifrost Press style shows the bar and switches to Training Guide', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  const path = join(tmpDir('press-e2e-doc-'), 'EXCO TG 1 Reporting Contact (Press).md')
  writeFileSync(
    path,
    '---\ntitle: EXCO TG 1 Reporting Contact\nstyle: tfh-guide\nrelease: unit\ncover_title: REPORTING CONTACT | TRAINING GUIDE\ncover_subtitle: Spot Reports - Revision 1.0\nauthority: The unit owns this guide.\ndate: 5 December 2026\n---\n\n# Chapter 1 - Reporting\n<!-- header: Reporting -->\n\n1-1. Report contact at once.\n'
  )
  await openDoc(page, path)
  const bar = page.locator('[data-banner="style"]')
  await expect(bar).toContainText("LeafWorks doesn't have the tfh-guide style this document names, so it prints as Paper")
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('Paper')
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveClass(/warn/)
  await expect.poll(() => issueCodes(page)).toContain('unknown-style')

  await bar.locator('[data-banner-use="training-guide"]').click()
  await expect(bar).toHaveCount(0)
  await expect.poll(() => text(page)).toContain('\nstyle: training-guide\n')
  expect(await text(page)).toContain('\nrelease: unit\n')
  await expect(lastNotice(page)).toHaveText('Switched to Training Guide; F8 takes you to the 1 empty field it needs.')
  await expect(page.locator('.lw-cover[data-cover="training-guide"]')).toBeVisible()
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('Training Guide')
  await expect.poll(() => issueCodes(page)).not.toContain('unknown-style')
})

test("an agent's set_meta is a change of its own: the Style readout follows, the document is unsaved and Close asks (B51, B52)", async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page, userData } = launched
  await openDoc(page, copyFixture(SAMPLE))
  await page.locator('[data-agents="edit"]').click()
  await settingsSaved(page)
  const e = await agentEndpoint(userData)
  const r = await callTool(e, 'set_meta', { fields: { style: 'training-guide' } })
  expect(r.isError, r.text).toBe(false)
  await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('Training Guide')
  await expect(page.locator('.lw-cover[data-cover="training-guide"]')).toBeVisible()
  expect((await docInfo(page))?.dirty).toBe(true)
  void page.evaluate(() => (globalThis as any).__press.runCommand('file.close'))
  await expect(page.locator('.popup', { hasText: 'Unsaved changes' })).toBeVisible()
  await page.locator('[data-choice="cancel"]').click()
  expect(await text(page)).toContain('\nstyle: training-guide\n')
})

test('an empty field the style needs is counted, marked and reached with F8, with a plain message', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(SAMPLE))
  const issues = page.locator('button[data-readout="issues"] .val')
  await expect(issues).toHaveText('0')

  await retype(page, coverField(page, 'cover_subtitle'), 'x')
  await page.keyboard.press('Backspace')
  await expect.poll(() => text(page)).toMatch(/^cover_subtitle:$/m)
  await expect(issues).toHaveText('1')
  await expect(page.locator('.lw-gmark[data-issue-key="cover_subtitle"]')).toBeVisible()
  await expect(page.locator('[data-outline="cover"] .issues')).toHaveText('1')

  // F8 from the text goes to the field, and the notice says plainly what it needs and where.
  await page.evaluate(() => (globalThis as any).__press.store.cursorAtEnd('P-2'))
  await page.keyboard.press('F8')
  await expect(lastNotice(page)).toContainText('Issue 1 of 1: The Guide style needs a subtitle: type it under the cover title.')
  await expect.poll(() => focusedKey(page)).toBe('cover_subtitle')

  // Proof › Preflight lists it under the field's name; a click goes to it too.
  await page.locator('.brand').click()
  await page.evaluate(() => (globalThis as any).__press.page('proof'))
  const row = page.locator('[data-preflight] [data-issue-field="cover_subtitle"]')
  await expect(row).toContainText('The Guide style needs a subtitle: type it under the cover title.')
  await expect(row.locator('.where')).toHaveText('Source, Subtitle')
  await row.click()
  await expect.poll(() => focusedKey(page)).toBe('cover_subtitle')

  // Typing it in takes the issue away.
  await page.keyboard.type('Back Again')
  await expect(issues).toHaveText('0')
  await expect(page.locator('.lw-gmark')).toHaveCount(0)
})

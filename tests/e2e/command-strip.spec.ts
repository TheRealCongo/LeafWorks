// The command strip: buttons that follow the block at the caret, the right-click menu, Turn into (in the formatting bar
// above the text since the strip handed it over), table commands.
import { readFileSync } from 'fs'
import { expect, test, type Page } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, docText, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const strip = (page: Page) => page.locator('.cmd-strip')
const cmd = (page: Page, id: string) => page.locator(`.cmd-strip [data-command="${id}"]`)
/** The formatting bar's paragraph style picker: Turn into. */
const turnInto = (page: Page) => page.locator('[data-format-bar] [data-command="write.turnInto"]')

/** Whether a registered command is available (its when() is true) right now. */
const available = (page: Page, id: string): Promise<boolean> =>
  page.evaluate((c) => {
    const def = (globalThis as any).__press.registry.getState().commands[c]
    return !!def && (def.when ? !!def.when() : true)
  }, id)

/** Clicks into the first cell of the nth table (0 is Table I-1; 1 is Table 1-1, widths 24 76). */
async function clickTable(page: Page, n: number): Promise<void> {
  await page.locator('.doc-surface [data-tg="table"]').nth(n).locator('[data-tg="cell"]').first().click()
}

/** The widths comment above the table whose caption starts with this. */
function widthsOf(text: string, caption: string): number[] {
  const at = text.indexOf(`Table: ${caption}`)
  const before = text.slice(0, at)
  const m = [...before.matchAll(/<!-- widths: ([\d. ]+) -->/g)].pop()
  return m ? m[1].trim().split(/\s+/).map(Number) : []
}

test('the strip shows table commands with the caret in a table, and not in a paragraph', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))

  await cursorAtEnd(page, '1-5')
  await expect(strip(page)).toHaveAttribute('data-strip', 'para')
  await expect(cmd(page, 'write.newParagraph')).toBeVisible()
  // Turn into is the formatting bar's paragraph style picker, so the strip leaves it out.
  await expect(cmd(page, 'write.turnInto')).toHaveCount(0)
  await expect(turnInto(page)).toBeVisible()
  await expect(cmd(page, 'write.insertReference')).toBeVisible()
  await expect(page.locator('.cmd-strip [data-command^="write.table."]')).toHaveCount(0)
  expect(await available(page, 'write.table.rowBelow')).toBe(false)
  expect(await available(page, 'write.turnInto.subhead')).toBe(true)

  await clickTable(page, 1)
  await expect(strip(page)).toHaveAttribute('data-strip', 'table')
  for (const id of ['rowAbove', 'rowBelow', 'columnLeft', 'columnRight', 'deleteRow', 'deleteColumn']) {
    await expect(cmd(page, `write.table.${id}`)).toBeVisible()
  }
  await expect(cmd(page, 'write.turnInto')).toHaveCount(0)
  expect(await available(page, 'write.table.columnRight')).toBe(true)
  expect(await available(page, 'write.turnInto.subhead')).toBe(false)
  // Each button names its command and shortcut in the tooltip.
  await expect(cmd(page, 'write.table.rowBelow')).toHaveAttribute('title', 'Insert row below')
  // The caret in the header: a row can't go above it, and the button says why.
  await expect(cmd(page, 'write.table.rowAbove')).toHaveAttribute('aria-disabled', 'true')
  await expect(cmd(page, 'write.table.rowAbove')).toHaveAttribute('title', /header/)

  await cursorAtEnd(page, '1-5')
  await expect(strip(page)).toHaveAttribute('data-strip', 'para')
  await expect(page.locator('.cmd-strip [data-command^="write.table."]')).toHaveCount(0)
})

test('Turn into makes a paragraph a subhead, and one Ctrl+Z restores it', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  const before = readFileSync(path, 'utf8')
  expect(await docText(page)).toBe(before)

  await cursorAtEnd(page, '1-5')
  await turnInto(page).click()
  await expect(page.locator('.popmenu')).toBeVisible()
  await page.locator('.popmenu [data-command="write.turnInto.subhead"]').click()

  await expect.poll(() => docText(page)).not.toBe(before)
  const after = (await docText(page))!
  expect(after).toMatch(/^### \*\*Finish\.\*\* The progress bar shows/m)
  expect(after).not.toMatch(/^1-5\. \*\*Finish/m)
  // The paragraphs after it took the numbers up: the old 1-6 is 1-5 now.
  expect(after).toMatch(/^1-5\. \*\*Installer errors\.\*\*/m)
  await expect(page.locator('.doc-surface h3.subhead').filter({ hasText: 'Finish.' })).toHaveCount(1)
  // The caret stayed in the block, and the strip now follows a subhead.
  await expect(strip(page)).toHaveAttribute('data-strip', 'subhead')

  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(before)
})

test('Add column keeps the other widths relative, and one Ctrl+Z takes it back', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  const before = (await docText(page))!
  expect(widthsOf(before, 'Table 1-1.')).toEqual([24, 76])

  await clickTable(page, 1)
  await cmd(page, 'write.table.columnRight').click()
  await expect.poll(() => docText(page)).not.toBe(before)
  const after = (await docText(page))!
  const w = widthsOf(after, 'Table 1-1.')
  expect(w).toHaveLength(3)
  // The two old columns keep their numbers, so their proportions stay 24 : 76; the new column sits between them.
  expect([w[0], w[2]]).toEqual([24, 76])
  expect(w[1]).toBeGreaterThan(0)
  await expect(page.locator('.doc-surface [data-tg="table"]').nth(1).locator('[data-tg="row"]').first().locator('[data-tg="cell"]')).toHaveCount(3)
  // The caret is still in the first cell, now at the same place in the grid.
  await expect(strip(page)).toHaveAttribute('data-strip', 'table')

  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(before)
})

test('Add row and Delete row change the table by one row, each one undo step', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  const before = (await docText(page))!
  const rows = (t: string): number => (t.slice(t.indexOf('| INSTALL LOCATION'), t.indexOf('Table: Table 1-1.')).match(/^\|/gm) ?? []).length

  await page.locator('.doc-surface [data-tg="table"]').nth(1).locator('[data-tg="row"]').nth(1).locator('[data-tg="cell"]').first().click()
  await cmd(page, 'write.table.rowBelow').click()
  await expect.poll(async () => rows((await docText(page))!)).toBe(rows(before) + 1)

  // The caret moved to the new row; deleting it brings the table back.
  await cmd(page, 'write.table.deleteRow').click()
  await expect.poll(() => docText(page)).toBe(before)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => rows((await docText(page))!)).toBe(rows(before) + 1)
})

test('Escape on a strip button puts the focus back in the text', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await cursorAtEnd(page, '1-5')
  await cmd(page, 'write.insertReference').focus()
  expect(await page.evaluate(() => !!(globalThis as any).document.activeElement.closest('.cmd-strip'))).toBe(true)
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => !!(globalThis as any).document.activeElement.closest('.ProseMirror'))).toBe(true)
})

test('the right-click menu lists the same commands as the strip', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))

  await page.locator('.doc-surface [data-tg="para"]').filter({ hasText: 'Finish.' }).first().click({ button: 'right' })
  const menu = page.locator('.popmenu')
  await expect(menu).toBeVisible()
  for (const id of ['write.newParagraph', 'write.insertReference', 'write.turnInto.subhead', 'write.insertTable', 'write.insertSymbol']) {
    await expect(menu.locator(`[data-command="${id}"]`)).toHaveCount(1)
  }
  await expect(menu.locator('[data-command^="write.table."]')).toHaveCount(0)
  // The paragraph is one already.
  await expect(menu.locator('[data-command="write.turnInto.para"]')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  expect(await page.evaluate(() => !!(globalThis as any).document.activeElement.closest('.ProseMirror'))).toBe(true)

  await page.locator('.doc-surface [data-tg="table"]').nth(1).locator('[data-tg="cell"]').nth(3).click({ button: 'right' })
  await expect(menu.locator('[data-command="write.table.columnLeft"]')).toHaveCount(1)
  await expect(menu.locator('[data-command="write.table.deleteRow"]')).toHaveCount(1)
  await expect(menu.locator('[data-command="write.turnInto.subhead"]')).toHaveCount(0)
  await menu.locator('[data-command="write.table.rowBelow"]').click()
  await expect(menu).toHaveCount(0)
  await expect(page.locator('.doc-surface [data-tg="table"]').nth(1).locator('[data-tg="row"]')).toHaveCount(6)
})

test('Insert table asks for rows and columns, adds the caption and puts the caret in it', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await cursorAtEnd(page, '1-5')

  await page.evaluate(() => (globalThis as any).__press.runCommand('write.insertTable'))
  const dialog = page.locator('.table-dialog')
  await expect(dialog).toBeVisible()
  await dialog.locator('[data-table-size="rows"]').fill('2')
  await dialog.locator('[data-table-size="columns"]').fill('3')
  await dialog.locator('[data-dialog-ok]').click()
  await expect(dialog).toHaveCount(0)

  // The caret is in the new caption, so typing goes there.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const n = (globalThis as any).document.getSelection()?.anchorNode
        const el = n && (n.nodeType === 1 ? n : n.parentElement)
        return !!el?.closest('[data-tg="table-caption"]')
      })
    )
    .toBe(true)
  await page.keyboard.type('Probe table.')
  const text = (await docText(page))!
  expect(text).toMatch(/\| {2}\| {2}\| {2}\|\n\| --- \| --- \| --- \|\n\| {2}\| {2}\| {2}\|\nTable: Table 1-2\. Probe table\./)
  // The table that was 1-2 is 1-3 now, and the paragraph that names it follows.
  expect(text).toContain('Table: Table 1-3. Installer errors.')
  expect(text).toContain('Table 1-3 lists the installer')
})

test('the palette offers the commands for the block at the caret, and opens Insert table', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await cursorAtEnd(page, '1-5')

  await page.keyboard.press('Control+k')
  const palette = page.locator('.palette')
  await palette.locator('input').fill('turn into subhead')
  await expect(palette.locator('[role="option"]')).toHaveCount(1)
  await expect(palette.locator('[role="option"]')).toContainText('Turn into subhead')
  await palette.locator('input').fill('delete row')
  await expect(palette.locator('[role="option"]')).toHaveCount(0)
  await palette.locator('input').fill('insert table')
  await expect(palette.locator('[role="option"]')).toHaveCount(1)
  await page.keyboard.press('Enter')
  const dialog = page.locator('.table-dialog')
  await expect(dialog).toBeVisible()
  // The rows box has the focus, so the writer can type the size straight away.
  await expect(dialog.locator('[data-table-size="rows"]')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('Insert reference lists numbered blocks and types the reference text', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await cursorAtEnd(page, '1-5')

  await cmd(page, 'write.insertReference').click()
  const picker = page.locator('.palette')
  await expect(picker).toBeVisible()
  await picker.locator('input').fill('table 1-1')
  // The table itself, and the paragraph that mentions it.
  await expect(picker.locator('[role="option"]')).toHaveCount(2)
  await picker.locator('[role="option"]', { has: page.locator('.ref-label', { hasText: /^Table 1-1$/ }) }).click()
  await expect(picker).toHaveCount(0)
  await expect.poll(async () => await docText(page)).toMatch(/^1-5\. \*\*Finish\.\*\* .*later\. Table 1-1\r?$/m)
  // The reference is underlined and shows what it names when hovered.
  const ref = page.locator('.doc-surface .tg-ref', { hasText: 'Table 1-1' }).last()
  await ref.hover()
  await expect(page.locator('.ref-tip')).toHaveText(/^Table 1-1: Installer settings\./)
  await page.mouse.move(5, 5)
  await expect(page.locator('.ref-tip')).toBeHidden()
})

test('Shift+Enter acts as Enter, Alt+X turns a hex code into its character, Ctrl+Shift+Enter adds a page break', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await cursorAtEnd(page, '1-5')

  await page.keyboard.press('Control+Enter')
  await page.keyboard.type('Degrees: 00B0')
  await page.keyboard.press('Alt+x')
  expect(await docText(page)).toMatch(/^1-6\. Degrees: \u00b0$/m)

  // TG has no line break: Shift+Enter starts the next paragraph, as Enter does.
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Next.')
  const t = (await docText(page))!
  expect(t).toMatch(/^1-6\. Degrees: \u00b0$/m)
  expect(t).toMatch(/^1-7\. Next\.$/m)

  await expect(page.locator('.doc-surface [data-tg="pagebreak"]')).toHaveCount(0)
  await page.keyboard.press('Control+Shift+Enter')
  await expect(page.locator('.doc-surface [data-tg="pagebreak"]')).toHaveCount(1)
  expect(await docText(page)).toMatch(/^1-7\. Next\.\n\n<!-- pagebreak -->\n/m)
  // One Ctrl+Z takes the break away.
  await page.keyboard.press('Control+z')
  await expect(page.locator('.doc-surface [data-tg="pagebreak"]')).toHaveCount(0)
})

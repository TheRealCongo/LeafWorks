// The dialog checks for ("Consistent dialogs"): every dialog is opened here; Esc cancels
// with no change, Enter runs the main action, and the main button is a verb. (The scan that finds a dialog made outside
// ui/dialogs.tsx, or a window.alert, confirm or prompt, is the unit test tests/unit/renderer/dialogs.test.ts. The
// Discard recovered text dialog needs a crash to open and is covered in recovery.spec.ts.)
import { readFileSync, writeFileSync } from 'fs'
import { expect, test, type Page } from '@playwright/test'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'
import { launch, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** What a person would see change: the settings, the open documents and their text, the page. */
const snapshot = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const g = globalThis as any
    const p = g.__press
    const st = p.store.docs.getState()
    return JSON.stringify({
      settings: p.settings.getState().settings,
      page: p.pages.getState().page,
      docs: st.docs.map((d: any) => ({ name: d.name, dirty: d.dirty })),
      text: p.store.text(),
      focused: st.focused
    })
  })

/** The main action of a dialog is a verb that says what it does, never OK, Yes or Submit. */
const VERBS = /^(Save|Discard|Delete|Merge|Restore|Reload|Open|Replace|Insert|Remove|Rename|Apply|Confirm|Split|Use theirs|Use mine|Use both)$/

const dialog = (page: Page) => page.locator('.popup[role="dialog"]')
/** The dialog with exactly this title. */
const titled = (page: Page, title: string) => dialog(page).filter({ has: page.locator('.pane-head .title', { hasText: new RegExp(`^${title}$`) }) })

async function mainButton(page: Page): Promise<string | null> {
  const b = dialog(page).locator('.acts .btn.primary')
  return (await b.count()) ? ((await b.first().textContent()) ?? '').trim() : null
}

/** A document with one saved snapshot and later edits, for History. */
async function documentWithHistory(page: Page): Promise<{ snapshotText: string }> {
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' First edit.')
  await page.keyboard.press('Control+s')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(false)
  await expect.poll(() => page.evaluate(() => (globalThis as any).__press.store.history().then((h: unknown[]) => h.length))).toBeGreaterThan(0)
  const snapshotText = (await docText(page))!
  await page.keyboard.type(' Second edit.')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
  return { snapshotText }
}

test('Commands (the palette): Esc closes it with no change, Enter runs the chosen command', async () => {
  launched = await launch()
  const { page } = launched
  await page.keyboard.press('Control+K')
  const box = page.locator('.popup.palette')
  await expect(box).toBeVisible()
  await expect(box.locator('.pane-head .title')).toHaveText('Commands')
  await page.keyboard.type('go to proof')
  const before = await snapshot(page)
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  expect(await snapshot(page)).toBe(before)
  await page.keyboard.press('Control+K')
  await page.keyboard.type('go to proof')
  await page.keyboard.press('Enter')
  await expect(box).toHaveCount(0)
  expect((await snapshot(page)).includes('"page":"proof"')).toBe(true)
})

test('Shortcuts and Settings: Esc closes them with no change, and they have no main action to run', async () => {
  launched = await launch()
  const { page } = launched
  const before = await snapshot(page)
  for (const [open, title] of [
    [() => page.keyboard.press('?'), 'Shortcuts'],
    [() => page.locator('[data-gear]').click(), 'Settings']
  ] as const) {
    await open()
    await expect(dialog(page)).toHaveCount(1)
    await expect(dialog(page).locator('.pane-head .title')).toHaveText(title)
    expect(await mainButton(page)).toBeNull()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    expect(await snapshot(page)).toBe(before)
  }
})

test('Delete theme: Esc keeps the theme, Enter runs DELETE', async () => {
  launched = await launch()
  const { page } = launched
  await page.locator('[data-gear]').click()
  await page.locator('[data-action="duplicate"]').click()
  const open = async (): Promise<void> => {
    await page.locator('[data-action="delete"]').click()
    await expect(titled(page, 'Delete theme')).toHaveCount(1)
  }
  await open()
  const label = await mainButton(page)
  expect(label).toBe('Delete')
  expect(label).toMatch(VERBS)
  const before = await snapshot(page)
  await page.keyboard.press('Escape')
  await expect(titled(page, 'Delete theme')).toHaveCount(0)
  expect(await snapshot(page)).toBe(before)
  await open()
  await page.keyboard.press('Enter')
  await expect(titled(page, 'Delete theme')).toHaveCount(0)
  const custom = await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.theme.custom.length)
  expect(custom).toBe(0)
})

test('Unsaved changes: Esc keeps the document open and changed, Enter runs SAVE', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' Words to keep.')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
  await page.keyboard.press('Control+w')
  const box = dialog(page).filter({ hasText: 'Unsaved changes' })
  await expect(box).toHaveCount(1)
  const label = await mainButton(page)
  expect(label).toBe('Save')
  expect(label).toMatch(VERBS)
  // Every button names what it does.
  const buttons = (await box.locator('.acts .btn').allTextContents()).map((t) => t.trim())
  expect(buttons.sort()).toEqual(["Cancel", "Don't save", 'Save'].sort())
  const before = await snapshot(page)
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  expect(await snapshot(page)).toBe(before)
  expect((await docInfo(page))?.dirty).toBe(true)
  await page.keyboard.press('Control+w')
  await expect(box).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(box).toHaveCount(0)
  await expect.poll(() => readFileSync(path, 'utf8')).toContain('Words to keep.')
  await expect.poll(async () => (await docInfo(page)) === null).toBe(true)
})

test('Merge: Esc stops with no change, Enter runs USE THEIRS on a conflict', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await cursorAtEnd(page, '1-1')
  await page.keyboard.type(' Mine.')
  await expect.poll(async () => (await docInfo(page))?.dirty).toBe(true)
  const near = 'Bifrost-Studio-Setup.exe'
  const disk = readFileSync(path, 'utf8').replace(near, `${near} (theirs)`)
  writeFileSync(path, disk)
  await expect(page.locator('[data-banner="changed"]')).toBeVisible({ timeout: 15000 })
  const open = async (): Promise<void> => {
    await page.locator('[data-banner-action="merge"]').click()
    await expect(dialog(page).filter({ hasText: 'conflict' })).toHaveCount(1)
  }
  await open()
  const label = await mainButton(page)
  expect(label).toBe('Use theirs')
  expect(label).toMatch(VERBS)
  const buttons = (await dialog(page).locator('.acts .btn').allTextContents()).map((t) => t.trim())
  expect(buttons.sort()).toEqual(['Use both', 'Use mine', 'Use theirs'])
  const before = await snapshot(page)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  expect(await snapshot(page)).toBe(before)
  await open()
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  expect(await docText(page)).toBe(disk)
})

test('History: Esc closes it with no change; with a snapshot picked, Enter runs RESTORE', async () => {
  launched = await launch()
  const { page } = launched
  const { snapshotText } = await documentWithHistory(page)
  const open = async (): Promise<void> => {
    await page.evaluate(() => (globalThis as any).__press.runCommand('doc.history'))
    await expect(dialog(page).filter({ hasText: 'History' })).toHaveCount(1)
  }
  await open()
  const label = await mainButton(page)
  expect(label).toBe('Restore')
  expect(label).toMatch(VERBS)
  const before = await snapshot(page)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  expect(await snapshot(page)).toBe(before)
  await open()
  await dialog(page).locator('[data-history-entry]').first().click()
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toHaveCount(0)
  expect(await docText(page)).toBe(snapshotText)
})

test('the shared prompt, confirm and choice dialogs: Esc cancels, Enter runs the main action, the main button is a verb', async () => {
  launched = await launch()
  const { page } = launched
  const ask = (kind: 'prompt' | 'confirm' | 'choose'): Promise<void> =>
    page.evaluate((k) => {
      const g = globalThis as any
      const d = g.__press.dialogs
      g.__answer = undefined
      const done = (v: unknown): void => void (g.__answer = v === undefined ? null : v)
      if (k === 'prompt') void d.promptText('Rename the thing', 'Name', ' Old name ', 'Rename').then(done)
      else if (k === 'confirm') void d.confirmDialog({ title: 'Remove the thing', message: 'Remove it?', confirmLabel: 'Remove', danger: true }).then(done)
      else void d.chooseDialog({ title: 'Pick one', message: 'Which?', choices: [{ id: 'a', label: 'Cancel' }, { id: 'b', label: 'Keep both' }, { id: 'c', label: 'Replace', primary: true }] }).then(done)
    }, kind)
  const answer = (): Promise<unknown> => page.evaluate(() => (globalThis as any).__answer)
  const expected = { prompt: ['Rename', 'Old name'], confirm: ['Remove', true], choose: ['Replace', 'c'] } as const

  for (const kind of ['prompt', 'confirm', 'choose'] as const) {
    await ask(kind)
    await expect(dialog(page)).toHaveCount(1)
    const label = await mainButton(page)
    expect(label, `${kind}: the main button`).toBe(expected[kind][0])
    expect(label).toMatch(VERBS)
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    // Esc cancels: null, false, or no choice.
    expect(await answer(), `${kind}: Esc`).toBe(kind === 'confirm' ? false : null)
    await ask(kind)
    await expect(dialog(page)).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(dialog(page)).toHaveCount(0)
    expect(await answer(), `${kind}: Enter`).toBe(expected[kind][1])
  }

  // With no label given, the defaults are verbs too.
  await page.evaluate(() => {
    const d = (globalThis as any).__press.dialogs
    void d.promptText('A name', 'Name')
  })
  expect(await mainButton(page)).toMatch(VERBS)
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const d = (globalThis as any).__press.dialogs
    void d.confirmDialog({ title: 'Sure', message: 'Sure?' })
  })
  expect(await mainButton(page)).toMatch(VERBS)
  await page.keyboard.press('Escape')
})

test('a dialog gives the focus back to where it was when it closes', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await cursorAtEnd(page, '1-1')
  await expect(page.locator('.doc-surface[contenteditable="true"]').first()).toBeFocused()
  await page.keyboard.press('Alt+Q')
  await expect(dialog(page)).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  // The caret is back in the text where it was.
  await expect(page.locator('.doc-surface[contenteditable="true"]').first()).toBeFocused()
})

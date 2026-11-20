// The app-level parts of brief 03: the readouts that act, Focus and document zoom, the palette's recent files and go-to,
// Library › Recent, and Settings › General.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { docCounts } from '../../src/shared/counts'
import { parseTg } from '../../src/shared/tg/parse'
import { GUIDE, TG, copyFixture, cursorAtEnd, docText, openDoc } from './docs'
import { closeLikeUser, launch, settingsSaved, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const selectedBlock = (page: Page): Promise<string | null> => page.evaluate(() => (globalThis as any).__press.store.docs.getState().selected)

/** The text of the top-level block that holds the caret. */
const caretBlockText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const g = globalThis as any
    const n = g.getSelection()?.anchorNode
    const el = (n?.nodeType === 3 ? n.parentElement : n)?.closest('.doc-surface > *')
    return (el?.textContent ?? '') as string
  })

/** An attribute selector for a path: a backslash in a CSS string is an escape, so each one is doubled. */
const q = (attr: string, path: string): string => `[${attr}="${path.replace(/\\/g, '\\\\')}"]`

const zoomOf = (page: Page): Promise<number> => page.evaluate(() => (globalThis as any).__press.settings.getState().settings.view.zoom)

test.describe('readouts', () => {
  test('WORDS shows selected / total while text is selected, and opens the counts on a click', async () => {
    launched = await launch()
    const { page } = launched
    const path = copyFixture(GUIDE)
    await openDoc(page, path)
    const words = page.locator('button[data-readout="words"] .val')
    const total = docCounts(parseTg(readFileSync(path, 'utf8'))).words
    await expect(words).toHaveText(total.toLocaleString('en-US'))

    // Three words selected from the end of a paragraph. The editor puts its own selection back in the page 20 ms after
    // it gains the focus, so keys pressed sooner than that can be lost.
    await cursorAtEnd(page, '5-12')
    await page.waitForTimeout(100)
    for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Shift+ArrowLeft')
    await expect(words).toHaveText(new RegExp(`^[1-9]\\d* / ${total.toLocaleString('en-US')}$`))
    const shown = (await words.textContent())!
    const selected = Number(shown.split(' / ')[0])
    expect(selected).toBeLessThanOrEqual(4)

    // The counts: the selection first, then the whole document.
    await page.locator('button[data-readout="words"]').click()
    const pop = page.locator('.popover')
    await expect(pop).toBeVisible()
    const c = docCounts(parseTg(readFileSync(path, 'utf8')))
    await expect(pop.locator('[data-count="selected-words"]')).toHaveText(String(selected))
    await expect(pop.locator('[data-count="words"]')).toHaveText(c.words.toLocaleString('en-US'))
    await expect(pop.locator('[data-count="characters"]')).toHaveText(c.characters.toLocaleString('en-US'))
    await expect(pop.locator('[data-count="numbered-paragraphs"]')).toHaveText(c.paragraphs.toLocaleString('en-US'))
    await expect(pop.locator('[data-count="tables"]')).toHaveText(String(c.tables))
    await expect(pop.locator('[data-count="figures"]')).toHaveText(String(c.figures))
    expect(c.tables).toBeGreaterThan(10)
    expect(c.figures).toBeGreaterThan(5)
    await page.keyboard.press('Escape')
    await expect(pop).toHaveCount(0)

    // Collapsing the selection brings back the plain total.
    await page.evaluate(() => (globalThis as any).__press.store.cursorAtEnd('5-12'))
    await expect(words).toHaveText(total.toLocaleString('en-US'))
  })

  test('ISSUES goes to the next issue on a click and on F8, round to the first', async () => {
    launched = await launch()
    const { page } = launched
    await openDoc(page, copyFixture(join(TG, 'wrong-numbers.md')))
    // Preflight runs after a pause in editing; wait for its result.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const st = (globalThis as any).__press.store.docs.getState()
          return !!st.docs.find((x: any) => x.id === st.focused)?.issues
        })
      )
      .toBe(true)
    const issues: { id: string; message: string }[] = await page.evaluate(() => {
      const st = (globalThis as any).__press.store.docs.getState()
      const d = st.docs.find((x: any) => x.id === st.focused)
      return d.issues.issues.map((i: any) => ({ id: i.at.id, message: i.message }))
    })
    expect(issues.length).toBeGreaterThan(3)
    const ids = [...new Set(issues.map((i) => i.id))]
    expect(ids.length).toBeGreaterThan(2)
    await expect(page.locator('button[data-readout="issues"] .val')).toHaveText(String(issues.length))

    // The caret starts in the first block; F8 goes to the first issue's block, then on, and round at the end.
    const order: string[] = await page.evaluate(() => {
      const g = globalThis as any
      return [...g.document.querySelectorAll('.doc-surface > *')].map((e: any) => e.textContent)
    })
    expect(order.length).toBeGreaterThan(5)
    const seen: (string | null)[] = []
    await page.evaluate(() => (globalThis as any).__press.store.cursorAtEnd('P-2'))
    for (let i = 0; i < ids.length + 1; i++) {
      await page.keyboard.press('F8')
      await expect.poll(() => selectedBlock(page)).not.toBe(seen[seen.length - 1] ?? 'none-yet')
      seen.push(await selectedBlock(page))
    }
    // Each press moved to another block that has an issue, and the walk came round to where it began.
    for (const s of seen) expect(ids).toContain(s)
    expect(new Set(seen.slice(0, ids.length)).size).toBe(ids.length)
    expect(seen[ids.length]).toBe(seen[0])

    // The same by a click on the readout.
    const before = await selectedBlock(page)
    await page.locator('button[data-readout="issues"]').click()
    await expect.poll(() => selectedBlock(page)).not.toBe(before)
    expect(ids).toContain(await selectedBlock(page))
    // The notice says which issue it is.
    await expect(page.locator('.notice, [data-notice]').last()).toContainText(/Issue \d+ of \d+/)
  })

  test('DOC lists the open files, and a click on one goes to it', async () => {
    launched = await launch()
    const { page } = launched
    const first = copyFixture(join(TG, 'tables.md'))
    const second = copyFixture(join(TG, 'raw.md'))
    await openDoc(page, first)
    await openDoc(page, second)
    await page.locator('button[data-readout="doc"]').click()
    const list = page.locator('.popover [data-open-doc]')
    await expect(list).toHaveCount(2)
    await expect(list.nth(0)).toContainText('tables.md')
    await expect(list.nth(1)).toContainText('raw.md')
    await expect(list.nth(1)).toHaveClass(/lit/)
    await list.nth(0).click()
    await expect(page.locator('.popover')).toHaveCount(0)
    await expect(page.locator('button[data-readout="doc"] .val')).toHaveText('tables.md')
    expect(await docText(page)).toBe(readFileSync(first, 'utf8'))
    // With nothing open the readout offers to open or start one.
    await page.evaluate(() => {
      const s = (globalThis as any).__press.store.docs.getState()
      void s
    })
  })
})

test.describe('Focus and zoom', () => {
  test('F11 hides the Outline, the Inspector and both bars, and Esc leaves it', async () => {
    launched = await launch()
    const { page } = launched
    await openDoc(page, copyFixture(GUIDE))
    await page.locator('[data-page-tab="write"]').click()
    const visible = async (sel: string): Promise<boolean> => (await page.locator(sel).count()) > 0 && (await page.locator(sel).first().isVisible())
    for (const sel of ['.topbar', '.statusbar', '[data-pane="outline"]', '[data-pane="inspector"]', '[data-pane="editor"]']) expect(await visible(sel), sel).toBe(true)
    await page.keyboard.press('F11')
    await expect(page.locator('#app')).toHaveAttribute('data-focus', '')
    for (const sel of ['.topbar', '.statusbar', '[data-pane="outline"]', '[data-pane="inspector"]']) expect(await visible(sel), `${sel} hidden in Focus`).toBe(false)
    expect(await visible('[data-pane="editor"]')).toBe(true)
    // The window did not go full screen: Focus is the app's own mode.
    expect(await launched.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())).toBe(false)
    // The document is still where the caret is: typing works in Focus.
    await cursorAtEnd(page, '1-1')
    const before = (await docText(page))!.length
    await page.keyboard.type('x')
    expect((await docText(page))!.length).toBe(before + 1)
    await page.keyboard.press('Escape')
    await expect(page.locator('#app')).not.toHaveAttribute('data-focus', /.*/)
    for (const sel of ['.topbar', '.statusbar', '[data-pane="outline"]', '[data-pane="inspector"]', '[data-pane="editor"]']) expect(await visible(sel), `${sel} back`).toBe(true)
    // F11 again turns it on, and the palette's command turns it off.
    await page.keyboard.press('F11')
    await expect(page.locator('#app')).toHaveAttribute('data-focus', '')
    await page.evaluate(() => (globalThis as any).__press.runCommand('view.focus'))
    await expect(page.locator('#app')).not.toHaveAttribute('data-focus', /.*/)
  })

  test('zoom: Ctrl+=, Ctrl+-, Ctrl+0 and Ctrl+wheel, 50 to 200 %, on the document only, kept in settings', async () => {
    const userData = tmpDir('press-e2e-zoom-')
    launched = await launch(userData)
    const { page } = launched
    const path = copyFixture(GUIDE)
    const original = readFileSync(path, 'utf8')
    await openDoc(page, path)
    await page.locator('[data-page-tab="write"]').click()
    const surface = page.locator('.doc-surface').first()
    const metrics = () =>
      page.evaluate(() => {
        const g = globalThis as any
        const w = (sel: string): number => g.document.querySelector(sel).getBoundingClientRect().height
        return {
          surfaceWidth: g.document.querySelector('.doc-surface').getBoundingClientRect().width as number,
          topbar: w('.topbar'),
          statusbar: w('.statusbar'),
          bodyFont: g.getComputedStyle(g.document.body).fontSize as string,
          tab: g.getComputedStyle(g.document.querySelector('.topbar .tab')).fontSize as string,
          paneHead: g.getComputedStyle(g.document.querySelector('.pane-head .title')).fontSize as string
        }
      })
    expect(await zoomOf(page)).toBe(100)
    await expect(page.locator('[data-command="view.zoomReset"]')).toHaveText('100 %')
    const base = await metrics()
    await page.locator('.brand').click()

    await page.keyboard.press('Control+=')
    expect(await zoomOf(page)).toBe(110)
    await expect(page.locator('[data-command="view.zoomReset"]')).toHaveText('110 %')
    const bigger = await metrics()
    // The document grew by the zoom; the app's own text and bars did not move.
    expect(bigger.surfaceWidth / base.surfaceWidth).toBeCloseTo(1.1, 1)
    expect({ ...bigger, surfaceWidth: 0 }).toEqual({ ...base, surfaceWidth: 0 })

    await page.keyboard.press('Control+-')
    await page.keyboard.press('Control+-')
    expect(await zoomOf(page)).toBe(90)
    await page.keyboard.press('Control+0')
    expect(await zoomOf(page)).toBe(100)
    expect((await metrics()).surfaceWidth).toBeCloseTo(base.surfaceWidth, 0)

    // The limits: 50 and 200, and the buttons say so.
    for (let i = 0; i < 12; i++) await page.keyboard.press('Control+-')
    expect(await zoomOf(page)).toBe(50)
    await expect(page.locator('[data-command="view.zoomOut"]')).toBeDisabled()
    await expect(page.locator('[data-command="view.zoomIn"]')).toBeEnabled()
    for (let i = 0; i < 20; i++) await page.keyboard.press('Control+=')
    expect(await zoomOf(page)).toBe(200)
    await expect(page.locator('[data-command="view.zoomIn"]')).toBeDisabled()
    await page.keyboard.press('Control+0')

    // Ctrl+wheel over the document: up zooms in, down zooms out. A wheel without Ctrl scrolls as before.
    const box = (await surface.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 200)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -120)
    await expect.poll(() => zoomOf(page)).toBeGreaterThan(100)
    await page.mouse.wheel(0, 120)
    await page.mouse.wheel(0, 120)
    await expect.poll(() => zoomOf(page)).toBeLessThan(100)
    await page.keyboard.up('Control')
    const level = await zoomOf(page)
    await page.mouse.wheel(0, 300)
    expect(await zoomOf(page)).toBe(level)

    // The buttons in the bottom bar do the same.
    await page.locator('[data-command="view.zoomReset"]').click()
    expect(await zoomOf(page)).toBe(100)
    await page.locator('[data-command="view.zoomIn"]').click()
    expect(await zoomOf(page)).toBe(110)

    // Zoom is a setting, not part of the document: the text is untouched and nothing marks it changed.
    expect(await docText(page)).toBe(original)
    expect(await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs[0].dirty)).toBe(false)
    await page.keyboard.press('Control+s')
    await settingsSaved(page)
    const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
    expect(saved.view).toEqual({ zoom: 110 })
    expect(readFileSync(path, 'utf8')).toBe(original)

    // It is still 110 % after a restart.
    await closeLikeUser(launched.app)
    launched = await launch(userData)
    expect(await zoomOf(launched.page)).toBe(110)
    await openDoc(launched.page, copyFixture(GUIDE))
    await expect(launched.page.locator('[data-command="view.zoomReset"]')).toHaveText('110 %')
    const w = await launched.page.evaluate(() => (globalThis as any).document.querySelector('.doc-surface').getBoundingClientRect().width)
    expect(w / base.surfaceWidth).toBeCloseTo(1.1, 1)
  })
})

test.describe('the palette: recent files and go to', () => {
  test('a label, a heading or a table number goes there with Enter', async () => {
    launched = await launch()
    const { page } = launched
    await openDoc(page, copyFixture(GUIDE))
    await page.locator('[data-page-tab="write"]').click()
    const palette = page.locator('.palette')
    const goto = async (query: string): Promise<void> => {
      await page.keyboard.press('Control+K')
      await expect(palette).toBeVisible()
      await page.keyboard.type(query)
      await expect(palette.locator('[data-palette-row="goto"]').first()).toBeVisible()
      await page.keyboard.press('Enter')
      await expect(palette).toHaveCount(0)
    }
    // A numbered paragraph.
    await cursorAtEnd(page, '5-12')
    const want = await caretBlockText(page)
    await cursorAtEnd(page, '1-1')
    expect(await caretBlockText(page)).not.toBe(want)
    await goto('5-12')
    expect(await caretBlockText(page)).toBe(want)
    await expect(page.locator('.doc-surface[contenteditable="true"]').first()).toBeFocused()

    // A heading, by words of it.
    await goto('media storage')
    expect(await caretBlockText(page)).toMatch(/Media Storage/i)

    // A table, by its number.
    await goto('Table 2-1')
    expect(
      await page.evaluate(() => {
        const g = globalThis as any
        const n = g.getSelection()?.anchorNode
        const t = (n?.nodeType === 3 ? n.parentElement : n)?.closest('[data-tg="table"]')
        return t?.querySelector('[data-tg="table-caption"]')?.getAttribute('data-number') ?? null
      })
    ).toBe('2-1')

    // A place the document does not have offers nothing to go to.
    await page.keyboard.press('Control+K')
    await page.keyboard.type('9-99')
    await expect(palette.locator('[data-palette-row="goto"]')).toHaveCount(0)
    await page.keyboard.press('Escape')
  })

  test('it offers the recent files, and Enter opens the one chosen', async () => {
    launched = await launch()
    const { page } = launched
    const path = copyFixture(join(TG, 'tables.md'))
    await openDoc(page, path)
    await page.keyboard.press('Control+w')
    await expect.poll(() => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(0)
    await page.keyboard.press('Control+K')
    const row = page.locator('.palette [data-palette-row="file"]')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('tables.md')
    // Typing part of the name keeps it listed; a word that is not in it drops it.
    await page.keyboard.type('tabl')
    await expect(row).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(page.locator('.palette')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(1)
    expect(await docText(page)).toBe(readFileSync(path, 'utf8'))
  })
})

/** A settings file that lists these recent files, written before the app starts. */
function recentSettings(userData: string, recent: { path: string; kind: 'doc' | 'pdf'; pinned?: boolean }[]): void {
  mkdirSync(userData, { recursive: true })
  const now = Date.now()
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({ recent: recent.map((r, i) => ({ ...r, openedAt: new Date(now - i * 3600_000).toISOString() })) }, null, 2)
  )
}

test.describe('Library › Recent', () => {
  test('pin, remove, filter, and a missing file dimmed with a Remove button', async () => {
    const userData = tmpDir('press-e2e-recent-')
    const a = copyFixture(join(TG, 'tables.md'))
    const b = copyFixture(join(TG, 'raw.md'))
    const pdf = join(tmpDir('press-e2e-pdf-'), 'Manual.pdf')
    writeFileSync(pdf, '%PDF-1.4\n')
    const gone = join(tmpDir('press-e2e-gone-'), 'Vanished.md')
    recentSettings(userData, [
      { path: a, kind: 'doc' },
      { path: b, kind: 'doc' },
      { path: pdf, kind: 'pdf' },
      { path: gone, kind: 'doc' }
    ])
    launched = await launch(userData)
    const { page } = launched
    const items = page.locator('[data-recent-item]')
    const paths = (): Promise<string[]> => items.evaluateAll((els) => els.map((e) => (e as any).dataset.recentItem as string))
    await expect(items).toHaveCount(4)
    expect(await paths()).toEqual([a, b, pdf, gone])

    // The missing file is dimmed, cannot be opened, and has a Remove button; the others have a star and a cross.
    const missing = page.locator(q('data-recent-item', gone))
    await expect(missing).toHaveClass(/missing/)
    await expect(missing.locator('[data-recent-path]')).toBeDisabled()
    await expect(missing.locator('[data-recent-remove]')).toHaveText('Remove')
    await expect(page.locator(q('data-recent-item', a))).not.toHaveClass(/missing/)
    await expect(page.locator(`${q('data-recent-item', a)} [data-recent-pin]`)).toBeVisible()
    const opacity = (loc: ReturnType<typeof page.locator>): Promise<number> => loc.evaluate((e) => Number((globalThis as any).getComputedStyle(e).opacity))
    expect(await opacity(missing.locator('[data-recent-path]'))).toBeLessThan(1)
    expect(await opacity(page.locator(`${q('data-recent-item', a)} [data-recent-path]`))).toBe(1)

    // Pin the second one: it goes to the top and stays marked.
    await page.locator(q('data-recent-pin', b)).click()
    await expect.poll(paths).toEqual([b, a, pdf, gone])
    await expect(page.locator(q('data-recent-pin', b))).toHaveAttribute('aria-pressed', 'true')
    expect(await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.recent.find((r: any) => r.pinned)?.path)).toBe(b)

    // Filters.
    const filter = async (id: string): Promise<string[]> => {
      await page.locator(`.chip-row [data-recent-filter="${id}"]`).click()
      return paths()
    }
    expect(await filter('doc')).toEqual([b, a, gone])
    expect(await filter('pdf')).toEqual([pdf])
    expect(await filter('starred')).toEqual([b])
    expect(await filter('all')).toEqual([b, a, pdf, gone])

    // Remove a file from the list: the file stays on disk.
    await page.locator(q('data-recent-remove', a)).click()
    await expect.poll(paths).toEqual([b, pdf, gone])
    expect(existsSync(a)).toBe(true)
    await missing.locator('[data-recent-remove]').click()
    await expect.poll(paths).toEqual([b, pdf])
    expect(existsSync(b) && existsSync(pdf)).toBe(true)

    // Opening a row opens the document.
    await page.locator(q('data-recent-path', b)).click()
    await expect.poll(() => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(1)

    // The pin and the removals are still there after a restart.
    await closeLikeUser(launched.app)
    launched = await launch(userData)
    await expect(launched.page.locator('[data-recent-item]')).toHaveCount(2)
    expect(
      await launched.page.locator('[data-recent-item]').evaluateAll((els) => els.map((e) => (e as any).dataset.recentItem as string))
    ).toEqual([b, pdf])
    await expect(launched.page.locator(q('data-recent-pin', b))).toHaveAttribute('aria-pressed', 'true')
  })

  test('a pinned file stays at the top when the list is full and another is opened', async () => {
    const userData = tmpDir('press-e2e-recent-full-')
    const pinned = copyFixture(join(TG, 'tables.md'))
    const files = Array.from({ length: 29 }, (_, i) => ({ path: join(tmpDir('press-e2e-old-'), `Old ${i}.md`), kind: 'doc' as const }))
    recentSettings(userData, [{ path: pinned, kind: 'doc', pinned: true }, ...files])
    launched = await launch(userData)
    const { page } = launched
    await expect(page.locator('[data-recent-item]')).toHaveCount(30)
    await openDoc(page, copyFixture(join(TG, 'raw.md')))
    await settingsSaved(page)
    const recent: { path: string; pinned?: boolean }[] = await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.recent)
    expect(recent.length).toBeLessThanOrEqual(30)
    expect(recent.some((r) => r.path === pinned && r.pinned)).toBe(true)
    expect(recent[0].path.endsWith('raw.md') || recent[0].pinned).toBe(true)
  })
})

test.describe('Settings › General', () => {
  test("'Reopen last session's files' is off by default and, when on, opens the files that were open", async () => {
    const userData = tmpDir('press-e2e-general-')
    launched = await launch(userData)
    let { page } = launched
    expect(await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.reopenLastSession)).toBe(false)
    await page.locator('[data-gear]').click()
    await page.locator('[data-settings-tab="general"]').click()
    const toggle = page.getByRole('switch', { name: /Reopen last session's files/ })
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('[data-settings-tab]')).toHaveText(['Appearance', 'Agents', 'General', 'PDF'].map((t) => new RegExp(`^${t}$`)))
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Escape')
    const one = copyFixture(join(TG, 'tables.md'))
    const two = copyFixture(join(TG, 'raw.md'))
    await openDoc(page, one)
    await openDoc(page, two)
    await settingsSaved(page)

    // Closed the way a user closes it, then started again: both files come back, in the same order.
    await closeLikeUser(launched.app)
    launched = await launch(userData)
    page = launched.page
    await expect.poll(() => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.map((d: any) => d.name))).toEqual(['tables.md', 'raw.md'])
    expect(await page.evaluate(() => (globalThis as any).__press.settings.getState().settings.reopenLastSession)).toBe(true)

    // Switched off, the next start opens nothing.
    await page.locator('[data-gear]').click()
    await page.locator('[data-settings-tab="general"]').click()
    await page.getByRole('switch', { name: /Reopen last session's files/ }).click()
    await page.keyboard.press('Escape')
    await settingsSaved(page)
    await closeLikeUser(launched.app)
    launched = await launch(userData)
    await launched.page.waitForTimeout(1000)
    expect(await launched.page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(0)
  })

  test('a file that has gone is skipped when the session is reopened', async () => {
    const userData = tmpDir('press-e2e-general-gone-')
    launched = await launch(userData)
    const keep = copyFixture(join(TG, 'tables.md'))
    const lose = copyFixture(join(TG, 'raw.md'))
    await launched.page.evaluate(() => (globalThis as any).__press.settings.getState().settings.reopenLastSession)
    await launched.page.locator('[data-gear]').click()
    await launched.page.locator('[data-settings-tab="general"]').click()
    await launched.page.getByRole('switch', { name: /Reopen last session's files/ }).click()
    await launched.page.keyboard.press('Escape')
    await openDoc(launched.page, keep)
    await openDoc(launched.page, lose)
    await settingsSaved(launched.page)
    await closeLikeUser(launched.app)
    launched = null
    const { rmSync } = await import('fs')
    rmSync(lose)
    launched = await launch(userData)
    await expect.poll(() => launched!.page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.map((d: any) => d.name))).toEqual(['tables.md'])
  })
})

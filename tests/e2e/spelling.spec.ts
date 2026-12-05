import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, TG, copyFixture, cursorAtEnd, docText, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

interface Probe {
  requests: string[]
  events: string[]
  last: { word: string; suggestions: string[]; items: string[] } | null
  added: string[]
  languages: string[]
}

const probe = (): Promise<Probe> =>
  launched!.app.evaluate(() => (globalThis as unknown as { __pressSpelling: Probe }).__pressSpelling)

/** The middle of a word inside the focused document (a TG surface, or a Word page with `root`), in window coordinates. */
async function wordPoint(page: Page, word: string, root = '.doc-surface'): Promise<{ x: number; y: number }> {
  const p = await page.evaluate(([w, sel]) => {
    const g = globalThis as any
    const walker = g.document.createTreeWalker(g.document.querySelector(sel), 4)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n.textContent as string).indexOf(w)
      if (at < 0) continue
      ;(n.parentElement as any).scrollIntoView({ block: 'center' })
      const r = g.document.createRange()
      r.setStart(n, at)
      r.setEnd(n, at + w.length)
      const b = r.getBoundingClientRect()
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
    }
    return null
  }, [word, root] as const)
  if (!p) throw new Error(`The word ${word} is not in the document`)
  return p
}

test('a misspelt word gets suggestions from the local checker, and nothing goes online', async () => {
  launched = await launch()
  const { page } = launched
  // A short document: the system's checker marks a new paragraph in it within seconds, but in the Studio guide
  // (14,500 words in one editable) it marked nothing within 45 s.
  await openDoc(page, copyFixture(join(TG, 'notes-bullets.md')))
  await cursorAtEnd(page, '1-3')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.type('This sentense has a mispelled wrod in it, but the rest is fine.', { delay: 5 })

  // The system's checker needs a few seconds after start-up before it marks anything, and marks text when it is
  // edited. So edit the paragraph again on each try, then right-click the word: the checker's answer comes from the
  // main process, and the editor's own menu lists its suggestions first.
  const suggestions = page.locator('[role="menu"] [data-command^="spelling.suggestion."]')
  await expect
    .poll(
      async () => {
        if (await page.locator('[role="menu"]').count()) await page.keyboard.press('Escape')
        await cursorAtEnd(page, '1-4')
        await page.keyboard.type(' x')
        await page.keyboard.press('Backspace')
        await page.keyboard.press('Backspace')
        await page.waitForTimeout(700)
        const at = await wordPoint(page, 'mispelled')
        await page.mouse.click(at.x, at.y, { button: 'right' })
        await page.waitForTimeout(300)
        return suggestions.count()
      },
      { timeout: 45_000, intervals: [1000] }
    )
    .toBeGreaterThan(0)

  const offered = (await suggestions.allTextContents()).map((s) => s.trim())
  expect(offered.map((s) => s.toLowerCase())).toContain('misspelled')
  await expect(page.locator('[role="menu"] [data-command="spelling.add"]')).toBeVisible()
  // The block commands follow the spelling items in the same menu.
  await expect(page.locator('[role="menu"] [data-command="write.newParagraph"]')).toBeVisible()

  // Choosing a suggestion replaces the word, and one Ctrl+Z brings it back.
  const pick = offered.find((s) => s.toLowerCase() === 'misspelled')!
  await page.locator('[role="menu"] [data-command^="spelling.suggestion."]', { hasText: pick }).first().click()
  await expect.poll(async () => (await docText(page)) ?? '').toContain(`a ${pick} wrod`)
  await page.keyboard.press('Control+z')
  await expect.poll(async () => (await docText(page)) ?? '').toContain('a mispelled wrod')

  // A correct word has no spelling items.
  if (await page.locator('[role="menu"]').count()) await page.keyboard.press('Escape')
  const ok = await wordPoint(page, 'rest')
  await page.mouse.click(ok.x, ok.y, { button: 'right' })
  await expect(page.locator('[role="menu"]')).toBeVisible()
  await expect(page.locator('[role="menu"] [data-command^="spelling."]')).toHaveCount(0)
  await page.keyboard.press('Escape')

  // Nothing was fetched from anywhere, and no dictionary was asked for.
  const seen = await probe()
  console.log(`spelling: languages ${seen.languages.join(', ') || '(none)'}; dictionary events: ${seen.events.join('; ') || '(none)'}; requests: ${seen.requests.length}`)
  expect(seen.requests.filter((u) => /^(https?|wss?|ftp):/i.test(u))).toEqual([])
  expect(seen.events.filter((e) => e.startsWith('begin'))).toEqual([])
})

test('a misspelt word in a Word document gets suggestions in its right-click menu, recorded while Track changes is on', async () => {
  // Two words wait for the system checker, each up to 45 s on a busy PC.
  test.setTimeout(150_000)
  launched = await launch()
  const { page } = launched
  const wordText = (): Promise<string> => page.evaluate(() => (globalThis as any).__press.word.text() ?? '')
  await page.evaluate(() => (globalThis as any).__press.runCommand('file.newWord'))
  await page.locator('[data-word-bar]').waitFor()
  await page.locator('.lw-word-page').click()
  await page.keyboard.type('This sentense has a mispelled wrod in it, but the rest is fine.', { delay: 5 })
  await page.keyboard.press('Enter')
  await page.keyboard.type('Please recieve the orders before noon.', { delay: 5 })

  const menu = page.locator('[role="menu"]')
  const suggestions = menu.locator('[data-command^="spelling.suggestion."]')
  const rightClick = async (word: string): Promise<void> => {
    const at = await wordPoint(page, word, '.lw-word-page')
    await page.mouse.click(at.x, at.y, { button: 'right' })
  }
  // As in the TG case: the checker marks text when it is edited, so edit the word's paragraph on each try, then
  // right-click. The edits are made with Track changes off: a tracked edit redraws the paragraph, and the marks with it.
  const rightClickMisspelt = async (word: string): Promise<void> => {
    await expect
      .poll(
        async () => {
          if (await menu.count()) await page.keyboard.press('Escape')
          expect(await page.evaluate((w) => (globalThis as any).__press.word.caretAfter(w), word)).toBe(true)
          await page.keyboard.type(' x')
          await page.keyboard.press('Backspace')
          await page.keyboard.press('Backspace')
          await page.waitForTimeout(700)
          await rightClick(word)
          await page.waitForTimeout(300)
          return suggestions.count()
        },
        { timeout: 45_000, intervals: [1000] }
      )
      .toBeGreaterThan(0)
  }

  await rightClickMisspelt('mispelled')
  const offered = (await suggestions.allTextContents()).map((s) => s.trim())
  expect(offered.map((s) => s.toLowerCase())).toContain('misspelled')
  const pick = offered.find((s) => s.toLowerCase() === 'misspelled')!
  // Add to dictionary, then Cut, Copy and Paste, then the table and picture commands at the caret.
  await expect(menu.locator('[data-command="spelling.add"]')).toBeVisible()
  for (const id of ['word.menu.cut', 'word.menu.copy', 'word.menu.paste', 'word.insertTable', 'word.insertPicture']) await expect(menu.locator(`[data-command="${id}"]`)).toBeVisible()

  // Picking a suggestion replaces the word; one Ctrl+Z brings it back.
  await suggestions.filter({ hasText: pick }).first().click()
  await expect.poll(wordText).toContain(`a ${pick} wrod`)
  await page.keyboard.press('Control+z')
  await expect.poll(wordText).toContain('a mispelled wrod')
  await expect.poll(wordText).not.toContain(pick)

  // With Track changes on, the replacement is a tracked deletion and insertion. The second paragraph's word is marked
  // first; turning Track changes on changes nothing on the page, so its mark stays.
  await rightClickMisspelt('recieve')
  const other = (await suggestions.allTextContents()).map((s) => s.trim()).find((s) => s.toLowerCase() === 'receive')!
  expect(other).toBeTruthy()
  await page.keyboard.press('Escape')
  await page.evaluate(() => (globalThis as any).__press.runCommand('word.trackChanges'))
  await expect(page.locator('[data-word-bar] [data-command="word.trackChanges"]')).toHaveAttribute('aria-pressed', 'true')
  await rightClick('recieve')
  await suggestions.filter({ hasText: other }).first().click()
  await expect(page.locator('.lw-word-page del.lw-wdel')).toHaveText(['recieve'])
  await expect(page.locator('.lw-word-page ins.lw-wins')).toHaveText([other])
  // One Ctrl+Z takes back both.
  await page.keyboard.press('Control+z')
  await expect(page.locator('.lw-word-page del.lw-wdel, .lw-word-page ins.lw-wins')).toHaveCount(0)
  await expect.poll(wordText).toContain('Please recieve the orders')

  // Paste hands the page a paste event, as Ctrl+V does. The event is cancelled here, so the clipboard is only read.
  await page.evaluate(() => {
    const g = globalThis as any
    g.__pasted = 0
    g.document.addEventListener('paste', (e: any) => {
      if (!g.document.querySelector('.lw-word-page').contains(e.target)) return
      g.__pasted++
      e.preventDefault()
      e.stopImmediatePropagation()
    }, true)
  })
  const ok = await wordPoint(page, 'rest', '.lw-word-page')
  await page.mouse.click(ok.x, ok.y, { button: 'right' })
  await expect(menu).toBeVisible()
  // A correctly spelt word has no spelling items.
  await expect(menu.locator('[data-command^="spelling."]')).toHaveCount(0)
  await menu.locator('[data-command="word.menu.paste"]').click()
  await expect.poll(() => page.evaluate(() => (globalThis as any).__pasted)).toBe(1)

  const seen = await probe()
  expect(seen.requests.filter((u) => /^(https?|wss?|ftp):/i.test(u))).toEqual([])
  expect(seen.events.filter((e) => e.startsWith('begin'))).toEqual([])
})

test('labels are drawn by the style, so they are not text the checker can mark', async () => {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  const r = await page.evaluate(() => {
    const g = globalThis as any
    const p = g.document.querySelector('.doc-surface [data-label]')
    return { label: p.getAttribute('data-label') as string, text: p.textContent as string, shown: g.getComputedStyle(p, '::before').content as string }
  })
  expect(r.shown).toContain(r.label)
  expect(r.text.startsWith(r.label)).toBe(false)
})

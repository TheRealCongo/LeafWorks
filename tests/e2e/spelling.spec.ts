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

/** The middle of a word inside the focused document, in window coordinates. */
async function wordPoint(page: Page, word: string): Promise<{ x: number; y: number }> {
  const p = await page.evaluate((w) => {
    const g = globalThis as any
    const walker = g.document.createTreeWalker(g.document.querySelector('.doc-surface'), 4)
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
  }, word)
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

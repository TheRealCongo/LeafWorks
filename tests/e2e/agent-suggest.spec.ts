// Suggestions: the agent-suggest scenario driven over MCP. With Agents on Suggest an agent's
// replace_text becomes a suggestion; the writer accepts one and rejects one, and only the accepted one reaches the file.
// Also the marks in the editor, the markup switch, Alt+F8, Accept all shown with a filter, and Review › Activity's
// Undo run and Reject all from this run. And Review › Compare's Turn into suggestions.
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { agentEndpoint, callTool } from './agent'
import { cursorAtEnd, docText, openDoc, selectWords } from './docs'
import { launch, settingsSaved, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const SRC = [
  '---',
  'title: Orders',
  '---',
  '',
  '# Chapter 1 - Orders',
  '<!-- header: Orders -->',
  '',
  '1-1. **Timing.** The unit moves at dawn.',
  '',
  '1-2. **Route.** The route is north along the river.',
  '',
  '1-3. **Reports.** Report by radio every hour.',
  ''
].join('\n')

/** A saved document in its own folder, open in Press, with the agent endpoint. */
async function start(): Promise<{ page: Page; path: string; src: string; sidecar: () => any; e: Awaited<ReturnType<typeof agentEndpoint>> }> {
  launched = await launch()
  const { page, userData } = launched
  const path = join(tmpDir('press-e2e-suggest-'), 'Orders.md')
  writeFileSync(path, SRC)
  await openDoc(page, path)
  const src = (await docText(page))!
  const e = await agentEndpoint(userData)
  const sidecar = (): any => {
    try {
      return JSON.parse(readFileSync(path.replace(/\.md$/, '.press.json'), 'utf8'))
    } catch {
      return null
    }
  }
  return { page, path, src, sidecar, e }
}

async function setAgents(page: Page, mode: 'off' | 'suggest' | 'edit'): Promise<void> {
  await page.locator(`[data-agents="${mode}"]`).click()
  await settingsSaved(page)
}

const toPage = (page: Page, name: string) => page.evaluate((n) => (globalThis as any).__press.page(n), name)
const statuses = (sc: any): string[] => (sc?.suggestions ?? []).map((s: any) => s.status)

test('Suggest: replace_text becomes suggestions; the writer accepts one and rejects one, and only the accepted one reaches the file', async () => {
  const { page, path, src, sidecar, e } = await start()
  await setAgents(page, 'suggest')
  const run = { 'X-Press-Run': 'r_suggest' }
  const a = await callTool(e, 'replace_text', { find: 'moves at dawn', replace: 'moves at dusk' }, run)
  const b = await callTool(e, 'replace_text', { find: 'by radio', replace: 'by runner' }, run)
  expect(a.isError, a.text).toBe(false)
  expect(b.isError, b.text).toBe(false)
  expect(a.data.suggested).toBe(true)
  expect(await docText(page)).toBe(src)
  expect(readFileSync(path, 'utf8')).toBe(SRC)
  // The sidecar is written at once, without a save.
  expect(sidecar().suggestions).toHaveLength(2)
  expect(sidecar().suggestions.map((s: any) => s.kind)).toEqual(['text', 'text'])

  // In the editor: the old words struck through and the new ones underlined, in the author's color.
  await toPage(page, 'write')
  const del = page.locator('.doc-surface .sugg-del')
  const ins = page.locator('.doc-surface .sugg-ins')
  await expect(del).toHaveCount(2)
  await expect(ins).toHaveCount(2)
  await expect(del.first()).toContainText('dawn')
  await expect(ins.first()).toContainText('dusk')
  expect(await del.first().evaluate((el) => (globalThis as any).getComputedStyle(el).textDecorationLine)).toContain('line-through')
  expect(await ins.first().evaluate((el) => (globalThis as any).getComputedStyle(el).textDecorationLine)).toContain('underline')
  const color = sidecar().suggestions[0].author.color as string
  expect(await del.first().evaluate((el) => (el as any).style.getPropertyValue('--sugg-color').trim())).toBe(color)

  // The markup switch changes what the editor shows, never the text or the file.
  const markup = async (m: string): Promise<string> => {
    await toPage(page, 'review')
    await page.locator(`[data-pane="suggestions"] [data-markup="${m}"]`).click()
    await toPage(page, 'write')
    return page.locator('.doc-surface').first().evaluate((el) => (el as any).innerText)
  }
  const original = await markup('original')
  await expect(page.locator('.doc-surface [data-sugg]')).toHaveCount(0)
  expect(original).toContain('moves at dawn')
  expect(original).not.toContain('dusk')
  const none = await markup('none')
  expect(none).toContain('dusk')
  expect(none).not.toContain('dawn')
  await expect(page.locator('.doc-surface .sugg-bar')).toHaveCount(0)
  const simple = await markup('simple')
  expect(simple).toContain('runner')
  expect(simple).not.toContain('by radio')
  await expect(page.locator('.doc-surface .sugg-bar')).toHaveCount(2)
  await markup('all')
  await expect(del).toHaveCount(2)
  expect(await docText(page)).toBe(src)
  expect(readFileSync(path, 'utf8')).toBe(SRC)

  // Alt+F8 and Alt+Shift+F8 step through them and show the popover.
  await cursorAtEnd(page, '1-1')
  await page.keyboard.press('Alt+F8')
  await expect(page.locator('.sugg-pop')).toBeVisible()
  await expect(page.locator('.doc-surface .sugg-del.current')).toContainText('dawn')
  await page.keyboard.press('Alt+F8')
  await expect(page.locator('.doc-surface .sugg-del.current')).toContainText('radio')
  await page.keyboard.press('Alt+Shift+F8')
  await expect(page.locator('.doc-surface .sugg-del.current')).toContainText('dawn')

  // Hover, Accept: applied through the ops, and the popover moves on to the next one; Reject there.
  await del.first().hover()
  await expect(page.locator('.sugg-pop')).toBeVisible()
  await expect(page.locator('.sugg-pop .who')).toContainText('Change words')
  await page.locator('.sugg-pop [data-sugg-accept]').click()
  await expect.poll(() => docText(page)).toContain('moves at dusk.')
  await expect.poll(() => statuses(sidecar())).toEqual(['accepted', 'open'])
  await expect(page.locator('.doc-surface .sugg-del.current')).toContainText('radio')
  await expect(page.locator('.sugg-pop')).toBeVisible()
  await page.locator('.sugg-pop [data-sugg-reject]').click()
  await expect.poll(() => statuses(sidecar())).toEqual(['accepted', 'rejected'])
  await expect(page.locator('.doc-surface [data-sugg]')).toHaveCount(0)
  const decided = sidecar().suggestions
  expect(decided[0].decided.by.kind).toBe('person')
  expect(decided[1].decided.by.kind).toBe('person')
  expect(Date.parse(decided[0].decided.at)).toBeGreaterThan(0)

  // Accepting was one undo step: Ctrl+Z takes the words back and opens the suggestion again; Ctrl+Y accepts it again.
  await cursorAtEnd(page, '1-2')
  await page.waitForTimeout(100)
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(src)
  await expect.poll(() => statuses(sidecar())).toEqual(['open', 'rejected'])
  await expect(del).toHaveCount(1)
  await page.keyboard.press('Control+y')
  await expect.poll(() => docText(page)).toContain('moves at dusk.')
  await expect.poll(() => statuses(sidecar())).toEqual(['accepted', 'rejected'])

  // Only the accepted one reaches the file.
  await page.keyboard.press('Control+s')
  await expect.poll(() => readFileSync(path, 'utf8')).toContain('The unit moves at dusk.')
  const saved = readFileSync(path, 'utf8')
  expect(saved).toContain('Report by radio every hour.')
  expect(saved).not.toContain('runner')
})

test('Accept all shown follows the filter (one agent run) as one undo step; Reject all shown rejects the rest', async () => {
  const { page, src, sidecar, e } = await start()
  await setAgents(page, 'suggest')
  for (const [find, replace, runId] of [
    ['moves at dawn', 'moves at dusk', 'r_a'],
    ['by radio', 'by runner', 'r_b'],
    ['is north', 'is south', 'r_a']
  ]) {
    const r = await callTool(e, 'replace_text', { find, replace }, { 'X-Press-Run': runId })
    expect(r.isError, r.text).toBe(false)
  }
  await toPage(page, 'review')
  const pane = page.locator('[data-pane="suggestions"]')
  await expect(pane.locator('[data-suggestion][data-status="open"]')).toHaveCount(3)
  await pane.locator('[data-suggestion-filter]').selectOption('run:r_a')
  await expect(pane.locator('[data-suggestion][data-status="open"]')).toHaveCount(2)
  await pane.locator('[data-accept-shown]').click()
  await expect.poll(() => statuses(sidecar())).toEqual(['accepted', 'open', 'accepted'])
  const text = (await docText(page))!
  expect(text).toContain('moves at dusk.')
  expect(text).toContain('route is south along')
  expect(text).toContain('by radio')

  // Both came in as one undo step.
  await toPage(page, 'write')
  await cursorAtEnd(page, '1-3')
  await page.waitForTimeout(100)
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(src)
  await expect.poll(() => statuses(sidecar())).toEqual(['open', 'open', 'open'])

  await toPage(page, 'review')
  await pane.locator('[data-suggestion-filter]').selectOption('all')
  await pane.locator('[data-reject-shown]').click()
  await expect.poll(() => statuses(sidecar())).toEqual(['rejected', 'rejected', 'rejected'])
  expect(await docText(page)).toBe(src)
})

test('Activity: a Suggest run offers Reject all from this run, an Edit run offers Undo run', async () => {
  const { page, src, sidecar, e } = await start()
  await setAgents(page, 'suggest')
  const sug = { 'X-Press-Run': 'r_sugg' }
  expect((await callTool(e, 'replace_text', { find: 'moves at dawn', replace: 'moves at dusk' }, sug)).isError).toBe(false)
  expect((await callTool(e, 'replace_text', { find: 'is north', replace: 'is south' }, sug)).isError).toBe(false)

  await toPage(page, 'review')
  const run = page.locator('[data-pane="activity"] [data-run="r_sugg"]')
  await expect(run.locator('[data-activity="replace_text"]')).toHaveCount(2)
  await expect(run.locator('[data-run-suggestion]')).toHaveCount(2)
  // The arguments are folded until the call is opened.
  const args = run.locator('[data-activity="replace_text"] .args').first()
  await expect(args).toBeHidden()
  await run.locator('[data-activity="replace_text"] summary').first().click()
  await expect(args).toBeVisible()
  await expect(args).toContainText('moves at dawn')
  await expect(run.locator('[data-activity-undo]')).toHaveCount(0)
  await run.locator('[data-activity-reject]').click()
  await expect.poll(() => statuses(sidecar())).toEqual(['rejected', 'rejected'])
  await expect(run.locator('[data-activity-reject]')).toHaveCount(0)
  expect(await docText(page)).toBe(src)

  await setAgents(page, 'edit')
  await cursorAtEnd(page, '1-1')
  const edit = { 'X-Press-Run': 'r_edit' }
  expect((await callTool(e, 'replace_text', { find: 'by radio', replace: 'by runner' }, edit)).isError).toBe(false)
  expect((await callTool(e, 'replace_text', { find: 'every hour', replace: 'every two hours' }, edit)).isError).toBe(false)
  expect(await docText(page)).toContain('Report by runner every two hours.')
  const editRun = page.locator('[data-pane="activity"] [data-run="r_edit"]')
  await expect(editRun.locator('[data-activity="replace_text"]')).toHaveCount(2)
  await expect(editRun.locator('[data-activity-reject]')).toHaveCount(0)
  await editRun.locator('[data-activity-undo]').click()
  await expect.poll(() => docText(page)).toBe(src)
})

test('Compare: Turn into suggestions makes each difference a suggestion in the name typed, and the text changes only as they are accepted', async () => {
  const { page, path, src, sidecar } = await start()
  const other = path.replace('Orders.md', 'Other.md')
  writeFileSync(
    other,
    SRC.replace('moves at dawn', 'moves at dusk').replace('1-2. **Route.** The route is north along the river.\n\n', '').replace('1-3. **Reports.**', '1-2. **Reports.**') + '\n1-3. **Fires.** No fires after dark.\n'
  )
  await toPage(page, 'review')
  const compare = page.locator('[data-compare]')
  await expect(compare).toBeVisible()
  // With the current text on both sides there is nothing to turn into suggestions.
  await expect(compare.locator('[data-compare-suggest]')).toBeDisabled()
  await queuePick(page, 'doc', other)
  await compare.locator('[data-compare-side="left"]').selectOption('file')
  await expect(compare.locator('[data-compare-summary]')).toContainText('1 changed, 1 added, 1 removed')
  const button = compare.locator('[data-compare-suggest]')
  await expect(button).toBeEnabled()
  await button.click()

  // The dialog asks for a name, the other file's name by default.
  const dialog = page.locator('.popup[role="dialog"]')
  await expect(dialog.locator('input.field')).toHaveValue('Other.md')
  await dialog.locator('input.field').fill('Ana Reyes')
  await dialog.locator('.btn.primary').click()

  // One suggestion for each difference, by that name, written at once; the document and the file are untouched.
  await expect.poll(() => (sidecar()?.suggestions ?? []).length).toBe(3)
  const made = sidecar().suggestions
  expect(made.map((x: any) => x.kind).sort()).toEqual(['delete', 'insert', 'text'])
  expect(made.every((x: any) => x.author.name === 'Ana Reyes' && x.author.kind === 'person' && x.status === 'open')).toBe(true)
  expect(await docText(page)).toBe(src)
  expect(readFileSync(path, 'utf8')).toBe(SRC)
  const pane = page.locator('[data-pane="suggestions"]')
  await expect(pane.locator('[data-suggestion][data-status="open"]')).toHaveCount(3)
  await expect(pane.locator('[data-suggestion]').first()).toContainText('Ana Reyes')

  // Accepting them all (one undo step) makes the text what the other file says, and Compare then shows no difference.
  await pane.locator('[data-accept-shown]').click()
  await expect.poll(() => statuses(sidecar())).toEqual(['accepted', 'accepted', 'accepted'])
  const text = (await docText(page))!
  expect(text).toContain('The unit moves at dusk.')
  expect(text).toContain('No fires after dark.')
  expect(text).not.toContain('The route is north')
  await page.locator('button[aria-label="Compare again"]').click()
  await expect(compare.locator('[data-compare-summary]')).toContainText('The two versions are the same.')
  expect(readFileSync(path, 'utf8')).toBe(SRC)
  await toPage(page, 'write')
  await cursorAtEnd(page, '1-1')
  await page.waitForTimeout(100)
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(src)
  await expect.poll(() => statuses(sidecar())).toEqual(['open', 'open', 'open'])
})

test('Attach to selection: a suggestion whose words were rewritten is detached, and attaches to the words selected in Write', async () => {
  const { page, src, sidecar, e } = await start()
  await setAgents(page, 'suggest')
  expect((await callTool(e, 'replace_text', { find: 'moves at dawn', replace: 'moves at dusk' }, { 'X-Press-Run': 'r_att' })).isError).toBe(false)
  await expect.poll(() => statuses(sidecar())).toEqual(['open'])

  // Someone rewrites the sentence, so the suggestion's words are gone: it is detached and can't be accepted.
  await setAgents(page, 'edit')
  expect((await callTool(e, 'replace_text', { find: 'moves at dawn', replace: 'leaves at first light' }, { 'X-Press-Run': 'r_rewrite' })).isError).toBe(false)
  expect(await docText(page)).toContain('The unit leaves at first light.')
  await expect.poll(() => statuses(sidecar())).toEqual(['detached'])
  await toPage(page, 'review')
  const row = page.locator('[data-pane="suggestions"] [data-suggestion]')
  await expect(row).toHaveAttribute('data-status', 'detached')
  await expect(row.locator('[data-suggestion-accept]')).toBeDisabled()

  // Select the words it belongs to now, and attach it: it is open again, on those words.
  await toPage(page, 'write')
  await selectWords(page, '1-1', 'first light')
  await toPage(page, 'review')
  await row.locator('[data-suggestion-attach]').click()
  await expect.poll(() => statuses(sidecar())).toEqual(['open'])
  expect(sidecar().suggestions[0].anchor.quote).toBe('first light')
  await expect(row).toHaveAttribute('data-status', 'open')
  await toPage(page, 'write')
  await expect(page.locator('.doc-surface .sugg-del')).toContainText('first light')

  // Accepting it now changes those words.
  await toPage(page, 'review')
  await row.locator('[data-suggestion-accept]').click()
  await expect.poll(() => docText(page)).toContain('The unit leaves at dusk.')
  expect(await docText(page)).not.toBe(src)
})

// Brief 08, Review part 1: comments. A comment is a draft until Post (#39), the sidecar Press writes is clean, threads
// follow their words when the file is changed on disk and are detached when the words are gone, and Review › Compare
// shows two versions, copies a block across and restores a snapshot as one undo step.
import { execFileSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { createServer, type Server } from 'http'
import { dirname, join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { validateSidecar, sidecarPathFor } from '../../src/shared/review/sidecar'
import { agentEndpoint } from './agent'
import { launch, settingsSaved, tmpDir, type Launched } from './helpers'
import { GUIDE, copyFixture, cursorAtEnd, docText, openDoc, selectWords } from './docs'
import { lastCopied, queuePick } from './pdfs'

let launched: Launched | null = null
let server: Server | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
  server?.close()
  server = null
})

/**
 * The page on screen. Pages that are not shown stay mounted but hidden, and the Comments panel sits on two of them (the
 * drawer beside the editor on Write, the Threads pane on Review) over one set of drafts in the store. Only the one on
 * screen can be typed in or clicked, so the panel's parts are looked up there.
 */
const shown = (page: Page) => page.locator('section.page:not([hidden])')

const WORDS = 'install Bifrost Studio'
const NOTE = 'Say which version of Windows.'

/** The sidecar as written on disk, read when it appears. */
async function sidecarOf(path: string, ok: (s: ReturnType<typeof validateSidecar>['sidecar']) => boolean = () => true): Promise<ReturnType<typeof validateSidecar>['sidecar']> {
  const file = sidecarPathFor(path)
  await expect
    .poll(
      () => {
        try {
          return ok(validateSidecar(JSON.parse(readFileSync(file, 'utf8'))).sidecar)
        } catch {
          return false
        }
      },
      { timeout: 10_000 }
    )
    .toBe(true)
  const { sidecar, warnings } = validateSidecar(JSON.parse(readFileSync(file, 'utf8')))
  expect(warnings).toEqual([])
  return sidecar
}

/** Selects words in a block and starts a comment on them with the keyboard. Returns the draft's text box. */
async function startComment(page: Page, label: string, words: string) {
  await selectWords(page, label, words)
  await page.keyboard.press('Control+Alt+m')
  const box = shown(page).locator('[data-draft="thread"] textarea')
  await expect(box).toBeFocused()
  return box
}

async function postFirst(page: Page, label = 'P-1', words = WORDS, text = NOTE): Promise<void> {
  const box = await startComment(page, label, words)
  await box.fill(text)
  await shown(page).locator('[data-draft="thread"] [data-post]').click()
  await expect(shown(page).locator('[data-thread-card]').filter({ hasText: text })).toBeVisible()
}

/** Changes the file the way another program would. */
function rewrite(path: string, change: (src: string) => string): string {
  const src = readFileSync(path, 'utf8')
  const next = change(src)
  if (next === src) throw new Error('the change left the file as it was')
  writeFileSync(path, next)
  return next
}

test('a comment is a draft until it is posted; the sidecar then holds it, cleanly, and the .md is untouched', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  const original = readFileSync(path, 'utf8')
  const file = sidecarPathFor(path)
  await openDoc(page, path)

  // Ctrl+Alt+M with nothing selected says what to do and starts nothing.
  await cursorAtEnd(page, 'P-1')
  await page.keyboard.press('Control+Alt+m')
  await expect(shown(page).locator('[data-draft]')).toHaveCount(0)

  const box = await startComment(page, 'P-1', WORDS)
  await box.fill(NOTE)
  await expect(page.locator('.thread-hl.draft')).toHaveText(WORDS)
  // A draft is not a comment: nothing is written however long it sits, and the document is not marked changed.
  await page.waitForTimeout(1800)
  expect(existsSync(file)).toBe(false)
  await page.evaluate(() => (globalThis as any).__press.review.flush())
  expect(existsSync(file)).toBe(false)

  // Discard keeps nothing.
  await shown(page).locator('[data-draft="thread"] [data-discard]').click()
  await expect(shown(page).locator('[data-draft]')).toHaveCount(0)
  await expect(page.locator('.thread-hl')).toHaveCount(0)

  await postFirst(page)
  const card = shown(page).locator('[data-thread-card]').first()
  await expect(card.locator('.quote .q')).toHaveText(WORDS)
  // A thread just posted is the selected one, so its words carry the stronger mark until another is picked.
  await expect(page.locator('.thread-hl.open, .thread-hl.selected')).toHaveText(WORDS)
  await expect(page.locator('[data-pin]')).toHaveText('1')

  const sc = await sidecarOf(path, (s) => s.threads.length === 1)
  expect(sc.threads[0].anchor).toMatchObject({ quote: WORDS })
  expect(sc.threads[0].comments).toHaveLength(1)
  expect(sc.threads[0].comments[0].text).toBe(NOTE)
  // Stable: two-space indent, a final newline, the same bytes when it is written again.
  const raw = readFileSync(file, 'utf8')
  expect(raw.endsWith('}\n')).toBe(true)
  expect(raw).toBe(JSON.stringify(JSON.parse(raw), null, 2) + '\n')
  expect(Object.keys(JSON.parse(raw))).toEqual(['format', 'version', 'threads', 'suggestions', 'figures'])
  // The comment is not in the document.
  expect(readFileSync(path, 'utf8')).toBe(original)
  expect(await docText(page)).toBe(original)

  // A reply is also a draft until posted.
  await shown(page).locator('[data-thread-card] [data-reply]').click()
  const reply = shown(page).locator('[data-draft="reply"] textarea')
  await expect(reply).toBeFocused()
  await reply.fill('Windows 11, please.')
  await page.waitForTimeout(1800)
  expect((await sidecarOf(path)).threads[0].comments).toHaveLength(1)
  await page.keyboard.press('Control+Enter')
  await expect(shown(page).locator('[data-comment]')).toHaveCount(2)
  await sidecarOf(path, (s) => s.threads[0]?.comments.length === 2)
  await expect(page.locator('[data-pin]')).toHaveText('2')
})

test('@mentions offer the profile and the agents; resolve, reopen, edit and delete work; the filters count', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)

  // With Agents off a mention starts no run (the reply would be refused), and says why. (No run may start in this test.)
  await page.locator('[data-agents="off"]').click()
  await settingsSaved(page)

  const box = await startComment(page, 'P-1', WORDS)
  await box.type('Please check this @cl')
  const offered = shown(page).locator('.mentions [data-mention]')
  await expect(offered).toHaveText(['@claudeagent'])
  await page.keyboard.press('Enter')
  await expect(box).toHaveValue('Please check this @claude ')
  await shown(page).locator('[data-draft="thread"] [data-post]').click()
  await expect(shown(page).locator('.mention')).toHaveText('@claude')
  await expect(page.locator('[data-notice="info"]')).toContainText('Agents are off')
  await expect(page.locator('[data-agent-panel]')).toHaveCount(0)
  await expect(shown(page).locator('[data-filter="agents"] .n')).toHaveText('1')
  await expect(shown(page).locator('[data-filter="open"] .n')).toHaveText('1')
  await expect(shown(page).locator('[data-filter="mine"] .n')).toHaveText('1')

  // Edit is a draft too: the old text stays until Save.
  await shown(page).locator('[data-comment] [data-edit]').click()
  const edit = shown(page).locator('[data-draft="edit"] textarea')
  await edit.fill('Please check this @claude and reply here.')
  await page.waitForTimeout(1500)
  expect((await sidecarOf(path)).threads[0].comments[0].text).toBe('Please check this @claude')
  await shown(page).locator('[data-draft="edit"] [data-post]').click()
  await expect(shown(page).locator('[data-comment] .text')).toHaveText('Please check this @claude and reply here.')
  await expect(shown(page).locator('[data-comment] .when')).toContainText('edited')
  await sidecarOf(path, (s) => !!s.threads[0]?.comments[0].editedAt)

  // Resolve takes it out of the open list and off the page; Resolved lists it; Reopen brings it back.
  await shown(page).locator('[data-resolve="resolve"]').click()
  await expect(shown(page).locator('[data-thread-card]')).toHaveCount(0)
  await expect(page.locator('.thread-hl')).toHaveCount(0)
  await expect(page.locator('[data-pin]')).toHaveCount(0)
  await shown(page).locator('[data-filter="resolved"]').click()
  await expect(shown(page).locator('[data-thread-card]')).toHaveCount(1)
  await expect(shown(page).locator('.resolved-by')).toContainText('Resolved by')
  await sidecarOf(path, (s) => !!s.threads[0]?.resolved)
  await shown(page).locator('[data-resolve="reopen"]').click()
  await shown(page).locator('[data-filter="open"]').click()
  await expect(shown(page).locator('[data-thread-card]')).toHaveCount(1)
  await expect(page.locator('.thread-hl.open, .thread-hl.selected')).toHaveText(WORDS)
  await sidecarOf(path, (s) => s.threads[0] !== undefined && !s.threads[0].resolved)

  // Delete is the author's, and a thread with nothing left is removed; with nothing to keep the sidecar is deleted.
  await shown(page).locator('[data-comment] [data-delete]').click()
  await expect(shown(page).locator('[data-thread-card]')).toHaveCount(0)
  await expect.poll(() => existsSync(sidecarPathFor(path)), { timeout: 10_000 }).toBe(false)
})

test('Copy link puts a leafworks:// link to the thread on the clipboard', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await postFirst(page)
  const sc = await sidecarOf(path, (s) => s.threads.length === 1)
  await shown(page).locator('[data-copy-link]').click()
  await expect.poll(() => lastCopied(page)).toContain('leafworks://open?path=')
  const link = (await lastCopied(page))!
  expect(link).toContain(`thread=${sc.threads[0].id}`)
  // The path is the file's own, encoded as a query value.
  expect(new URL(link).searchParams.get('path')).toBe(path)
})

test('the comment stays on the same words when the file gets a paragraph above it on disk, and is detached when the words are deleted', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await postFirst(page)
  await sidecarOf(path, (s) => s.threads.length === 1)

  // Another program puts a paragraph above the comment's block, and the document reloads.
  const above = 'Q-1. **Added above.** This paragraph was written by a script while the guide was open.\n\n'
  const next = rewrite(path, (s) => s.replace('P-1. **Purpose.**', above + 'P-1. **Purpose.**'))
  await expect.poll(() => docText(page), { timeout: 15_000 }).toBe(next)
  await expect(page.locator('[data-banner]')).toHaveCount(0)
  await expect(page.locator('.thread-hl')).toHaveText(WORDS)
  await expect(shown(page).locator('[data-detached-head]')).toHaveCount(0)
  await expect(shown(page).locator('[data-thread-card] .quote .q')).toHaveText(WORDS)
  // It is highlighted in the paragraph that holds the words, which is now the second.
  await expect(page.locator('[data-tg="para"]', { has: page.locator('.thread-hl') })).toContainText('Purpose.')
  await expect(page.locator('[data-pin]')).toHaveCount(1)

  // The same words move to another paragraph: still found.
  const moved = rewrite(path, (s) => {
    const para = s.match(/P-1\. \*\*Purpose\.\*\*[^\n]*\n\n/)![0]
    return s.replace(para, '').replace('I-1. ', para + 'I-1. ')
  })
  await expect.poll(() => docText(page), { timeout: 15_000 }).toBe(moved)
  await expect(page.locator('.thread-hl')).toHaveText(WORDS)
  await expect(shown(page).locator('[data-detached-head]')).toHaveCount(0)

  // The words are deleted on disk: the thread is kept and listed as detached.
  const gone = rewrite(path, (s) => s.replace('how to install Bifrost Studio and use it, from', 'how to begin, from'))
  await expect.poll(() => docText(page), { timeout: 15_000 }).toBe(gone)
  await expect(shown(page).locator('[data-detached-head]')).toBeVisible()
  await expect(shown(page).locator('[data-thread-card][data-detached]')).toHaveCount(1)
  await expect(shown(page).locator('[data-thread-card][data-detached] .quote .q')).toHaveText(WORDS)
  await expect(page.locator('.thread-hl')).toHaveCount(0)
  await expect(page.locator('[data-pin]')).toHaveCount(0)
  const kept = await sidecarOf(path, (s) => s.threads.length === 1)
  expect(kept.threads[0].comments[0].text).toBe(NOTE)

  // Attach to the words now selected.
  await selectWords(page, 'P-1', 'how to begin')
  await shown(page).locator('[data-reattach]').click()
  await expect(shown(page).locator('[data-detached-head]')).toHaveCount(0)
  await expect(page.locator('.thread-hl')).toHaveText('how to begin')
  await sidecarOf(path, (s) => s.threads[0]?.anchor && 'quote' in s.threads[0].anchor && s.threads[0].anchor.quote === 'how to begin')
})

test('threads written by a save are found again after reopening, and a save keeps the figure sources in the sidecar', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  const file = sidecarPathFor(path)
  // The sidecar already holds a figure source; Press must keep it when it adds the threads.
  writeFileSync(
    file,
    JSON.stringify({ format: 'press-sidecar', version: 1, threads: [], suggestions: [], figures: { 'figures/a.png': { app: 'planner', board: 'b1', frame: 'f1' } } }, null, 2) + '\n'
  )
  await openDoc(page, path)
  await postFirst(page)
  await cursorAtEnd(page, 'P-1')
  await page.keyboard.type(' More.')
  await page.keyboard.press('Control+s')
  const sc = await sidecarOf(path, (s) => s.threads.length === 1)
  expect(Object.keys(sc.figures)).toEqual(['figures/a.png'])
  expect(sc.threads[0].anchor).toMatchObject({ quote: WORDS })

  // Close the document, open it again: the thread is on the same words.
  await page.evaluate(() => (globalThis as any).__press.review.flush())
  const reopened = await launch()
  try {
    await openDoc(reopened.page, path)
    await expect(reopened.page.locator('[data-comments-drawer]')).toHaveCount(0)
    await reopened.page.keyboard.press('Control+Shift+m')
    await expect(shown(reopened.page).locator('[data-thread-card] .quote .q')).toHaveText(WORDS)
    await expect(reopened.page.locator('.thread-hl')).toHaveText(WORDS)
  } finally {
    await reopened.app.close().catch(() => {})
  }
})

test('Compare: moved blocks are linked, changed blocks show the words that changed, Copy to the right brings a block over', async () => {
  launched = await launch()
  const { page } = launched
  const dir = tmpDir('press-e2e-cmp-')
  const mine = join(dir, 'Mine.md')
  const other = join(dir, 'Other.md')
  const head = '---\ntitle: Compare\n---\n\n'
  writeFileSync(mine, head + '# One\n\nThe red fox runs over the hill.\n\nA paragraph that moves.\n\nThe last paragraph stays.\n')
  writeFileSync(other, head + '# One\n\nA paragraph that moves.\n\nThe blue fox runs over the hill.\n\nThe last paragraph stays.\n\nA new closing paragraph.\n')
  await openDoc(page, mine)
  await page.evaluate(() => (globalThis as any).__press.page('review'))
  await expect(page.locator('[data-compare]')).toBeVisible()
  await queuePick(page, 'doc', other)
  await page.locator('[data-compare-side="left"]').selectOption('file')
  await expect(page.locator('[data-compare-summary]')).toContainText('1 changed, 0 added, 1 removed, 1 moved')
  await expect(page.locator('[data-row="moved"]')).toHaveCount(1)
  await expect(page.locator('[data-row="changed"] mark.removed')).toHaveText('blue')
  await expect(page.locator('[data-row="changed"] mark.added')).toHaveText('red')
  await expect(page.locator('[data-row="removed"]')).toContainText('A new closing paragraph.')

  // Copy the left block into the current text: one change, and one undo step takes it back.
  const before = (await docText(page))!
  await page.locator('[data-row="removed"] [data-copy-right]').click()
  await expect.poll(() => docText(page)).toContain('A new closing paragraph.')
  await page.locator('[data-row="changed"] [data-copy-right]').click()
  await expect.poll(() => docText(page)).toContain('The blue fox runs over the hill.')
  // Only the move is left: the blocks are the same, in another order.
  await expect(page.locator('[data-compare-summary]')).toContainText('0 changed, 0 added, 0 removed, 1 moved')
  expect((await docText(page))!.includes('red fox')).toBe(false)
  await page.evaluate(() => (globalThis as any).__press.page('write'))
  await page.evaluate(() => (globalThis as any).document.querySelector('.doc-surface').focus())
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(before)
})

test('Compare lists the History snapshots and git HEAD; Restore snapshots the current text first and is one undo step', async () => {
  launched = await launch()
  const { page } = launched
  const path = copyFixture(GUIDE)
  const dir = dirname(path)
  const git = (...args: string[]): void => void execFileSync('git', ['-c', 'user.name=LeafWorks', '-c', 'user.email=press@example.invalid', ...args], { cwd: dir, stdio: 'ignore' })
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  const first = readFileSync(path, 'utf8')

  await openDoc(page, path)
  await page.keyboard.press('Control+s')
  await expect.poll(() => page.evaluate(async () => (await (globalThis as any).__press.store.history()).length)).toBe(1)
  await cursorAtEnd(page, 'P-1')
  await page.keyboard.type(' Second version.')
  await page.keyboard.press('Control+s')
  await expect.poll(() => page.evaluate(async () => (await (globalThis as any).__press.store.history()).length)).toBe(2)
  const second = readFileSync(path, 'utf8')
  await cursorAtEnd(page, 'P-1')
  await page.keyboard.type(' Third, not saved.')
  const third = (await docText(page))!
  expect(third).not.toBe(second)

  await page.evaluate(() => (globalThis as any).__press.page('review'))
  const left = page.locator('[data-compare-side="left"]')
  await expect(left.locator('option[value="git"]')).toHaveCount(1)
  await expect(left.locator('option[value^="snap:"]')).toHaveCount(2)

  // The last commit is the original: the summary names a change in the paragraph, with the typed words marked.
  await left.selectOption('git')
  await expect(page.locator('[data-row="changed"]')).toHaveCount(1)
  await expect(page.locator('[data-row="changed"] mark.added')).toContainText('Second version. Third, not saved.')

  // Newest first: option 1 is the save of the second version, option 2 the first save.
  const oldest = await left.locator('option[value^="snap:"]').nth(1).getAttribute('value')
  await left.selectOption(oldest!)
  await expect(page.locator('[data-compare-restore]')).toBeVisible()
  await page.locator('[data-compare-restore]').click()
  await expect.poll(() => docText(page)).toBe(first)
  // The text from before the restore is in History now (a snapshot of the current text was taken first).
  await expect.poll(() => page.evaluate(async () => (await (globalThis as any).__press.store.history()).length)).toBe(3)
  const kept = await page.evaluate(async (p) => {
    const g = globalThis as any
    const list = await g.__press.store.history()
    return Promise.all(list.map((e: any) => g.press.history.read(p, e.file)))
  }, path)
  expect(kept).toContain(third)

  // One undo step puts the unsaved text back.
  await page.evaluate(() => (globalThis as any).__press.page('write'))
  await page.evaluate(() => (globalThis as any).document.querySelector('.doc-surface').focus())
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(third)
  expect(readFileSync(path, 'utf8')).toBe(second)
})

test('@claude in a new comment starts a panel run; its reply() posts in the thread as the agent, and Off starts nothing', async () => {
  test.setTimeout(120_000)
  const path = copyFixture(GUIDE)
  const original = readFileSync(path, 'utf8')
  const file = sidecarPathFor(path)
  const seen: { prompt: string; sidecarHadComment: boolean }[] = []
  let n = 0
  // A stand-in for an OpenAI-compatible endpoint (as in agents-ui.spec): it reads the thread out of the prompt, answers
  // with reply(), then says it is done.
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: { role: string; content: string | null }[] }
      const prompt = String(body.messages.find((m) => m.role === 'user')?.content ?? '')
      if (n === 0) seen.push({ prompt, sidecarHadComment: existsSync(file) && readFileSync(file, 'utf8').includes('is this still right') })
      const doc = /doc "([^"]+)"/.exec(prompt)?.[1]
      const thread = /thread "([^"]+)"/.exec(prompt)?.[1]
      const message =
        n++ === 0
          ? { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'reply', arguments: JSON.stringify({ doc, thread, text: 'Yes, the steps are still right. Checked against 2-4.' }) } }] }
          : { role: 'assistant', content: 'Replied in the thread.' }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message }] }))
    })
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port

  launched = await launch()
  const { page, userData } = launched
  await openDoc(page, path)
  await agentEndpoint(userData)

  // The runner is the one chosen in the Agent panel.
  await page.keyboard.press('Control+j')
  await page.locator('select[aria-label="Agent"]').selectOption('endpoint')
  await page.locator('select[aria-label="API"]').selectOption('openai')
  await page.locator('input[aria-label="Address"]').fill(`http://127.0.0.1:${port}`)
  await page.locator('input[aria-label="Model"]').fill('stand-in')
  await page.locator('input[aria-label="Name"]').fill('Stand-in')
  await settingsSaved(page)
  await page.keyboard.press('Control+j')
  await expect(page.locator('[data-agent-panel]')).toHaveCount(0)

  // A comment without a mention starts nothing.
  await postFirst(page, 'P-1', WORDS, 'A plain note.')
  await page.waitForTimeout(500)
  await expect(page.locator('.agent-run')).toHaveCount(0)
  expect(n).toBe(0)

  // A mention in a new thread starts a run in the panel, which opens to show it.
  await shown(page).locator('[data-thread-card] [data-reply]').click()
  const reply = shown(page).locator('[data-draft="reply"] textarea')
  await reply.fill('@claude is this still right?')
  await page.keyboard.press('Control+Enter')
  await expect(page.locator('[data-agent-panel]')).toBeVisible()
  await expect(page.locator('.agent-run.ok')).toHaveCount(1, { timeout: 60_000 })
  await expect(page.locator('[data-run-tools]')).toContainText('reply')
  await expect(page.locator('.agent-run-text')).toContainText('Replied in the thread.')

  // What the run was told: the comment, the words with their label, how to answer. The comment was in the file already.
  expect(seen).toHaveLength(1)
  expect(seen[0].sidecarHadComment).toBe(true)
  expect(seen[0].prompt).toContain('is this still right')
  expect(seen[0].prompt).toContain(`"${WORDS}"`)
  expect(seen[0].prompt).toContain('Reply in this thread with reply()')

  // The agent's reply is a comment in the thread, by the agent author; nothing else in the file or the document changed.
  const comments = shown(page).locator('[data-comment]')
  await expect(comments).toHaveCount(3)
  await expect(comments.nth(2)).toContainText('Yes, the steps are still right.')
  await expect(comments.nth(2)).toHaveAttribute('data-author', /^Stand-in/)
  const sc = await sidecarOf(path, (s) => s.threads[0]?.comments.length === 3)
  expect(sc.threads).toHaveLength(1)
  expect(sc.threads[0].comments.map((c) => c.author.kind)).toEqual(['person', 'person', 'agent'])
  expect(sc.threads[0].comments[2].author.name).toMatch(/^Stand-in/)
  expect(readFileSync(path, 'utf8')).toBe(original)

  // Agents off: the next mention starts no second run.
  await page.locator('[data-agents="off"]').click()
  await settingsSaved(page)
  await shown(page).locator('[data-thread-card] [data-reply]').click()
  await reply.fill('@claude and again?')
  await page.keyboard.press('Control+Enter')
  await expect(page.locator('[data-notice="info"]')).toContainText('Agents are off')
  await page.waitForTimeout(500)
  expect(n).toBe(2)
})

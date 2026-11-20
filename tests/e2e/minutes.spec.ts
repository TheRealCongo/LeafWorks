// Scribe's Send to Press, standalone: a transcript payload dropped into the inbox opens a Minutes document
//. The inbox is the app's own userData folder.
import { expect, test, type Page } from '@playwright/test'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { docInfo, docText } from './docs'
import { closeLikeUser, launch, tmpDir } from './helpers'

const payload = {
  kind: 'transcript',
  from: 'scribe',
  title: 'Platoon sync',
  recorded: '2026-10-18T19:30:00Z',
  lines: [
    { t: 3, speaker: 'system', text: 'Recording started.' },
    { t: 5, speaker: 'Alex', text: 'Welcome, everyone.' },
    { t: 12.8, speaker: 'Hawk', text: 'Ready on my side.' },
    { t: 61, speaker: 'Alex', text: 'First topic: the convoy route.' },
    { t: 75, speaker: 'Hawk', text: 'Route Blue is clear.' },
    { t: 130, speaker: 'Raven', text: 'Second topic: the radio plan.' }
  ],
  marks: [
    { t: 60, label: 'Convoy route' },
    { t: 125, label: 'Radio plan' }
  ]
}

/** Writes a payload file the way a sender should: complete or not there (a temp name, then a rename). */
function drop(inbox: string, name: string, body: unknown): void {
  mkdirSync(inbox, { recursive: true })
  writeFileSync(join(inbox, `${name}.tmp`), typeof body === 'string' ? body : JSON.stringify(body))
  renameSync(join(inbox, `${name}.tmp`), join(inbox, name))
}

const issues = (page: Page): Promise<{ errors: number; warnings: number } | null> =>
  page.evaluate(() => {
    const st = (globalThis as any).__press.store.docs.getState()
    return st.docs.find((d: any) => d.id === st.focused)?.issues ?? null
  })

test('a transcript payload in the inbox opens the Minutes document', async () => {
  test.setTimeout(90_000)
  const ud = tmpDir('press-e2e-ud-')
  const inbox = join(ud, 'inbox')
  const { app, page } = await launch(ud)
  try {
    drop(inbox, 'sync.json', payload)
    await expect.poll(() => docText(page), { timeout: 20_000 }).toContain('**Attendees:** Alex, Hawk, Raven')

    // It opens as an unsaved Minutes document, on the Write page, with its own name and the Paper style.
    const text = (await docText(page))!
    const lines = text.split(/\r?\n/)
    expect(lines.slice(0, 7)).toEqual(['---', 'title: Platoon sync', 'date: 18 October 2026', expect.stringMatching(/^author: ./), 'style: paper', '---', ''])
    expect(text).not.toContain('template:')
    expect(lines.filter((l) => /^#{1,2} /.test(l))).toEqual([
      '## Platoon sync',
      '## Decisions',
      '## Action items',
      '## Before the first mark',
      '## Convoy route',
      '## Radio plan',
      '# Appendix A - Transcript'
    ])
    expect(text).toContain('**Alex** (01:01) First topic: the convoy route.')
    expect(text).toContain('**Raven** (02:10) Second topic: the radio plan.')
    expect(text).toContain('The full transcript, as sent from VoxWorks.')
    const appendix = text.slice(text.indexOf('# Appendix A'))
    for (const l of payload.lines) expect(appendix).toContain(`(${String(Math.floor(l.t / 60)).padStart(2, '0')}:${String(Math.floor(l.t % 60)).padStart(2, '0')}) ${l.text}`)

    const info = await docInfo(page)
    expect(info).toMatchObject({ name: 'Untitled.md', dirty: true })
    expect(await page.evaluate(() => (globalThis as any).__press.pages.getState().page)).toBe('write')
    await expect(page.locator('.readout[data-readout="style"] .val')).toHaveText('Paper')
    await expect(page.locator('.doc-surface[data-style="paper"]')).toBeVisible()

    // The document is the writer's; the preflight finds nothing wrong with it.
    await expect.poll(() => issues(page)).not.toBeNull()
    expect((await issues(page))!.errors).toBe(0)

    // The payload was processed once: its file moved to done, and the inbox is empty.
    expect(readdirSync(inbox).filter((n) => n !== 'done')).toEqual([])
    expect(readdirSync(join(inbox, 'done'))).toEqual(['sync.json'])
    await page.waitForTimeout(2500) // the inbox is read every second and a half: it must not open again
    expect(await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(1)

    // Nothing was shown on the desktop: the notification was recorded and not sent.
    const notified = await page.evaluate(() => (globalThis as any).press.suite.notified())
    expect(notified).toEqual([{ title: 'Minutes from VoxWorks', body: 'Platoon sync' }])

    // Saving it writes the same text, and the file is a document Press opens again without changes.
    const target = join(tmpDir('press-e2e-doc-'), 'Platoon sync.md')
    expect(await page.evaluate((p) => (globalThis as any).__press.store.saveTo(p), target)).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(text)
    expect((await docInfo(page))!.dirty).toBe(false)
  } finally {
    await closeLikeUser(app)
  }
})

test('a transcript with no marks keeps the Notes section; a broken payload is set aside with a message', async () => {
  test.setTimeout(90_000)
  const ud = tmpDir('press-e2e-ud-')
  const inbox = join(ud, 'inbox')
  const { app, page } = await launch(ud)
  try {
    drop(inbox, 'nomarks.json', { ...payload, title: 'Short call', marks: [] })
    await expect.poll(() => docText(page), { timeout: 20_000 }).toContain('title: Short call')
    const text = (await docText(page))!
    expect(text.split(/\r?\n/).filter((l) => /^#{1,2} /.test(l))).toEqual(['## Short call', '## Decisions', '## Action items', '## Notes', '# Appendix A - Transcript'])

    drop(inbox, 'broken.json', { kind: 'transcript', from: 'scribe', title: 'No lines' })
    await expect(page.locator('[data-notice="warn"]').filter({ hasText: 'broken.json' }).first()).toBeVisible({ timeout: 20_000 })
    expect(existsSync(join(inbox, 'done', 'broken.rejected.json'))).toBe(true)
    expect(await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(1)
  } finally {
    await closeLikeUser(app)
  }
})

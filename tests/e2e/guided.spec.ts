// Guided documents (milestone 10, docs/spec/kits.md): Library › Templates lists the kit's document types under Guided,
// the form asks the questions with the examples beside them, a live preview follows the answers, Create opens the
// numbered document in Write, Discard throws the answers away and Start from opens a copy of a finished example.
// The kit is tests/fixtures/kits/test, handed over with PRESS_KITS_DIR (honoured only under PRESS_TEST=1).
import { expect, test, type Page } from '@playwright/test'
import { cpSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { longDate } from '../../src/shared/templates'
import { parseTg } from '../../src/shared/tg/parse'
import { preflightSource } from '../../src/shared/preflight/source'
import { docInfo, docText } from './docs'
import { closeLikeUser, launch, tmpDir } from './helpers'

const KIT = join(__dirname, '../fixtures/kits/test')
const env = { PRESS_KITS_DIR: KIT }
const lf = (s: string | null): string => (s ?? '').replace(/\r\n/g, '\n')

const showLibrary = (page: Page) => page.evaluate(() => (globalThis as any).__press.page('library'))
const guidedState = (page: Page) =>
  page.evaluate(() => {
    const s = (globalThis as any).__press.guided.getState()
    return { open: s.open as { kitId: string; typeId: string } | null, answers: s.answers as Record<string, Record<string, unknown>> }
  })
const preview = (page: Page) => page.locator('[data-guided-preview]')
const input = (page: Page, part: string) => page.locator(`[data-part="${part}"] [data-part-input]`)
const items = (page: Page, part: string) => page.locator(`[data-part-item="${part}"] textarea`)
const label = (page: Page, text: string) => page.locator('[data-guided-preview] .gp-para', { hasText: text })

async function openForm(page: Page, type = 'test/guide'): Promise<void> {
  await showLibrary(page)
  await page.locator(`[data-guided-type="${type}"]`).click()
  await expect(page.locator(`[data-guided="${type}"]`)).toBeVisible()
}

test('Library › Templates lists the kit under Guided by group, and the form asks the questions in order with the examples beside them', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch(undefined, { env })
  try {
    await showLibrary(page)
    await expect(page.locator('[data-guided-list] h3')).toHaveText('Guided')
    // The example kit that ships with LeafWorks is listed too; these checks read the fixture kit's types and groups.
    expect(await page.locator('[data-guided-group]').evaluateAll((els) => els.map((e) => e.getAttribute('data-guided-group')))).toEqual(expect.arrayContaining(['Doctrine', 'Memo']))
    expect(await page.locator('[data-guided-type^="test/"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-guided-type')))).toEqual(['test/guide', 'test/memo'])
    await expect(page.locator('[data-guided-type="test/guide"] .name')).toHaveText('Test guide')
    await expect(page.locator('[data-guided-type="test/guide"] .what')).toHaveText('TU · 5 questions')
    // The built-in templates are still there.
    await expect(page.locator('[data-template-kind="builtin"]')).toHaveCount(6)
    await expect(page.locator('[data-guided-problem]')).toHaveCount(0)

    await page.locator('[data-guided-type="test/guide"]').click()
    const form = page.locator('[data-guided="test/guide"]')
    await expect(form).toBeVisible()
    await expect(form.locator('.guided-title')).toHaveText('Test guide')
    // The form has the Library to itself.
    await expect(page.locator('[data-pane-slot="recent"]')).toBeHidden()

    // The questions, in the kit's order, each with its help and an input of its kind.
    expect(await form.locator('[data-part]').evaluateAll((els) => els.map((e) => [e.getAttribute('data-part'), e.getAttribute('data-kind')]))).toEqual([
      ['title', 'line'],
      ['purpose', 'text'],
      ['steps', 'paragraphs'],
      ['lead', 'pick'],
      ['remark', 'line']
    ])
    expect(await form.locator('.gpart-q').allTextContents()).toEqual([
      'What is the guide called?',
      'What does this guide teach, and to whom?',
      'List the steps, one per paragraph.',
      'Who leads it?',
      'Anything else to add? (optional)'
    ])
    await expect(form.locator('[data-part="title"] .gpart-help')).toHaveText('One line. This becomes the title of the document.')
    await expect(form.locator('[data-part="title"] input[type="text"]')).toHaveCount(1)
    await expect(form.locator('[data-part="purpose"] textarea')).toHaveCount(1)
    await expect(form.locator('[data-part="steps"] [data-part-item]')).toHaveCount(1)
    expect(await form.locator('[data-part="lead"] option').allTextContents()).toEqual(['Pick from the list', 'Squad Leader', 'Team Leader', 'Rifleman'])
    await expect(form.locator('[data-part="lead"] input[type="text"]')).toHaveAttribute('placeholder', 'Or type your own')

    // The example sits beside its question and is read only.
    const purpose = form.locator('[data-part-example="purpose"]')
    await expect(purpose).toContainText('This guide teaches a squad to hold a checkpoint.')
    await expect(purpose).toContainText('How Finished guide wrote it')
    await expect(form.locator('[data-part-example="steps"]')).toContainText('Stop the vehicle.')
    await expect(form.locator('[data-part-example="title"]')).toHaveCount(0)
    await expect(purpose.locator('input, textarea, [contenteditable]')).toHaveCount(0)
    const [ask, ex] = await Promise.all([
      form.locator('[data-part="purpose"] .gpart-ask').boundingBox(),
      purpose.boundingBox()
    ])
    expect(ask && ex && ex.x > ask.x + ask.width - 1).toBe(true) // beside, not below, in a window this wide
    expect(Math.abs(ask!.y - ex!.y)).toBeLessThan(40)

    // Start from lists the type's examples.
    expect(await form.locator('[data-start-from]').allTextContents()).toEqual(['Finished guide', 'Another guide'])

    // The preview starts with every unanswered question marked.
    await expect(preview(page)).toContainText('[What is the guide called?]')
    await expect(preview(page).locator('mark.gp-todo')).toHaveCount(4) // title, purpose, steps, lead
    await expect(preview(page)).not.toContainText('Anything else to add?') // optional: no line

    // The memo form has no examples, so no Start from.
    await form.locator('[data-guided-back]').click()
    await page.locator('[data-guided-type="test/memo"]').click()
    await expect(page.locator('[data-guided="test/memo"]')).toBeVisible()
    await expect(page.locator('[data-start-from]')).toHaveCount(0)
  } finally {
    await closeLikeUser(app)
  }
})

test('filling the form: the preview follows each answer, and Create opens the numbered document in Write', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch(undefined, { env })
  try {
    await openForm(page)
    await input(page, 'title').fill('Hold a checkpoint')
    await expect(preview(page).locator('.gp-title')).toHaveText('Hold a checkpoint')
    await input(page, 'purpose').fill('Teach squads to hold a checkpoint.')
    await expect(label(page, 'Teach squads to hold a checkpoint.')).toContainText('1-1.')
    await expect(preview(page).locator('mark.gp-todo')).toHaveCount(2) // steps and lead are still waiting

    // Steps: a list with add, remove and move up and down; each paragraph is numbered in its chapter as you go.
    await items(page, 'steps').nth(0).fill('Stop the vehicle.')
    await expect(label(page, 'Stop the vehicle.')).toContainText('2-1.')
    await page.locator('[data-part-add="steps"]').click()
    await expect(items(page, 'steps')).toHaveCount(2)
    await expect(items(page, 'steps').nth(1)).toBeFocused()
    await items(page, 'steps').nth(1).fill('Check the crew.')
    await page.locator('[data-part-add="steps"]').click()
    await items(page, 'steps').nth(2).fill('Release the vehicle.')
    await expect(label(page, 'Release the vehicle.')).toContainText('2-3.')

    // Move the last step up, then remove the middle one.
    await page.locator('[data-part-item="steps"][data-index="2"] [data-part-up]').click()
    await expect(label(page, 'Release the vehicle.')).toContainText('2-2.')
    await expect(label(page, 'Check the crew.')).toContainText('2-3.')
    await page.locator('[data-part-item="steps"][data-index="2"] [data-part-down]').isDisabled().then((d) => expect(d).toBe(true))
    await page.locator('[data-part-item="steps"][data-index="1"] [data-part-remove]').click()
    await expect(items(page, 'steps')).toHaveCount(2)
    await expect(label(page, 'Release the vehicle.')).toHaveCount(0)
    await expect(label(page, 'Check the crew.')).toContainText('2-2.')
    await page.locator('[data-part-add="steps"]').click()
    await items(page, 'steps').nth(2).fill('Release the vehicle.')
    await expect(label(page, 'Release the vehicle.')).toContainText('2-3.')

    // Pick: a value from the list, or the member's own text.
    await page.locator('[data-part="lead"] select').selectOption('Squad Leader')
    await expect(page.locator('[data-part="lead"] input[type="text"]')).toHaveValue('Squad Leader')
    await expect(preview(page)).toContainText('The Squad Leader leads it.')
    await input(page, 'lead').fill('Gunner')
    await expect(preview(page)).toContainText('The Gunner leads it.')
    await expect(page.locator('[data-part="lead"] select')).toHaveValue('')
    await page.locator('[data-part="lead"] select').selectOption('Rifleman')
    await expect(preview(page)).toContainText('The Rifleman leads it.')

    // The optional line appears when it is answered, and goes when it is emptied.
    await input(page, 'remark').fill('Bring a pen.')
    await expect(preview(page)).toContainText('Bring a pen.')
    await input(page, 'remark').fill('')
    await expect(preview(page)).not.toContainText('Bring a pen.')
    await expect(preview(page).locator('mark.gp-todo')).toHaveCount(0)

    // Create: the document opens in Write, new and unsaved, with the kit key and the numbers set. {{author}} is the
    // member's name, which depends on the machine, so the test reads the name the form used.
    const author = await page.evaluate(() => (globalThis as any).__press.guided.getState().author as string)
    await page.locator('[data-guided-create]').click()
    expect(await page.evaluate(() => (globalThis as any).__press.pages.getState().page)).toBe('write')
    const info = (await docInfo(page))!
    expect(info).toMatchObject({ name: 'Untitled.md', dirty: true })
    const text = lf(await docText(page))
    expect(text).toBe(
      [
        '---',
        'title: Hold a checkpoint',
        `date: ${longDate(new Date())}`,
        `author:${author ? ` ${author}` : ''}`,
        'style: paper',
        'kit: test/guide',
        '---',
        '',
        '# Chapter 1 - Purpose',
        '<!-- header: Purpose -->',
        '',
        'Written for TU, the Test Unit.',
        '',
        '1-1. **Purpose.** Teach squads to hold a checkpoint.',
        '',
        '# Chapter 2 - Steps',
        '<!-- header: Steps -->',
        '',
        '2-1. Stop the vehicle.',
        '',
        '2-2. Check the crew.',
        '',
        '2-3. Release the vehicle.',
        '',
        '# Chapter 3 - Lead',
        '<!-- header: Lead -->',
        '',
        '3-1. **Lead.** The Rifleman leads it.',
        ''
      ].join('\n')
    )
    const doc = page.locator('.doc-surface')
    // (The editor shows the paragraph numbers as part of its own look, so the text above is what proves them.)
    await expect(doc).toContainText('Release the vehicle.')

    // The answers went with Create, and the form is closed.
    expect(await guidedState(page)).toEqual({ open: null, answers: {} })
    await showLibrary(page)
    await expect(page.locator('[data-guided]')).toHaveCount(0)
    await expect(page.locator('[data-guided-type="test/guide"]')).toBeVisible()
    await page.locator('[data-guided-type="test/guide"]').click()
    await expect(input(page, 'title')).toHaveValue('')
  } finally {
    await closeLikeUser(app)
  }
})

test('a memo numbers its points as a list, leaves out an optional line, and an unanswered question stays in the document', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch(undefined, { env })
  try {
    await openForm(page, 'test/memo')
    await input(page, 'subject').fill('Range day')
    await items(page, 'points').nth(0).fill('Bring water.')
    await items(page, 'points').nth(0).press('Enter') // Enter starts the next paragraph, as in a list
    await expect(items(page, 'points').nth(1)).toBeFocused()
    await page.keyboard.type('Bring ammo.')
    await expect(preview(page)).toContainText('1. Bring water.')
    await expect(preview(page)).toContainText('2. Bring ammo.')
    await expect(preview(page)).not.toContainText('Reply by')
    await page.locator('[data-part="reply"] input').fill('Friday')
    await expect(preview(page)).toContainText('Reply by: Friday')
    await page.locator('[data-part="reply"] input').fill('')
    await page.locator('[data-guided-create]').click()
    const text = lf(await docText(page))
    expect(text).toContain('**Subject:** Range day\n\n1. Bring water.\n\n2. Bring ammo.\n\nTest Unit\n')
    expect(text).toContain('kit: test/memo')
    expect(text).not.toContain('Reply by')

    // Create with nothing answered: the questions stay in the document as [question].
    await openForm(page, 'test/memo')
    await page.locator('[data-guided-create]').click()
    const blank = lf(await docText(page))
    expect(blank).toContain('**Subject:** [What is the memo about?]')
    expect(blank).toContain('[What are the points, one per line?]')
  } finally {
    await closeLikeUser(app)
  }
})

test('the answers stay while LeafWorks runs; Back keeps them and Discard throws them away', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch(undefined, { env })
  try {
    await openForm(page)
    // Discard with nothing typed asks nothing.
    await page.locator('[data-guided-discard]').click()
    await expect(page.locator('[data-guided]')).toHaveCount(0)
    expect((await guidedState(page)).answers).toEqual({})

    await openForm(page)
    await input(page, 'title').fill('Kept title')
    await items(page, 'steps').nth(0).fill('Kept step')
    await expect(label(page, 'Kept step')).toContainText('2-1.')
    // Back to the templates: the answers are still there.
    await page.locator('[data-guided-back]').click()
    await expect(page.locator('[data-guided]')).toHaveCount(0)
    expect((await guidedState(page)).open).toBeNull()
    await page.locator('[data-guided-type="test/guide"]').click()
    await expect(input(page, 'title')).toHaveValue('Kept title')
    await expect(items(page, 'steps').nth(0)).toHaveValue('Kept step')
    // Another page and back: still there.
    await page.evaluate(() => (globalThis as any).__press.page('write'))
    await showLibrary(page)
    await expect(input(page, 'title')).toHaveValue('Kept title')
    // Another form has its own answers.
    await page.locator('[data-guided-back]').click()
    await page.locator('[data-guided-type="test/memo"]').click()
    await expect(input(page, 'subject')).toHaveValue('')
    await page.locator('[data-guided-back]').click()
    await page.locator('[data-guided-type="test/guide"]').click()
    await expect(input(page, 'title')).toHaveValue('Kept title')

    // Discard asks first; No keeps the answers.
    await page.locator('[data-guided-discard]').click()
    const ask = page.locator('.popup, [role="dialog"]').filter({ hasText: "Throw away what you've typed" })
    await expect(ask).toBeVisible()
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await expect(ask).toHaveCount(0)
    await expect(input(page, 'title')).toHaveValue('Kept title')

    // Yes throws them away and closes the form; opening it again is empty, and no document was made.
    await page.locator('[data-guided-discard]').click()
    await page.locator('.popup, [role="dialog"]').getByRole('button', { name: 'Discard' }).click()
    await expect(page.locator('[data-guided]')).toHaveCount(0)
    expect(await guidedState(page)).toEqual({ open: null, answers: {} })
    expect(await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(0)
    await page.locator('[data-guided-type="test/guide"]').click()
    await expect(input(page, 'title')).toHaveValue('')
    await expect(items(page, 'steps').nth(0)).toHaveValue('')
  } finally {
    await closeLikeUser(app)
  }
})

test('Start from opens a copy of a finished example as a new, unsaved document with the kit key', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch(undefined, { env })
  try {
    await openForm(page)
    await input(page, 'title').fill('Typed before')
    await page.locator('[data-start-from="examples/Finished guide.md"]').click()
    expect(await page.evaluate(() => (globalThis as any).__press.pages.getState().page)).toBe('write')
    expect(await docInfo(page)).toMatchObject({ name: 'Untitled.md', dirty: true })
    const text = lf(await docText(page))
    // The front matter comes first (the source note above it is not copied), with the kit key set.
    expect(text.startsWith('---\ntitle: Finished guide\ndate: 1 October 2026\nauthor: Test Author\nstyle: paper\nkit: test/guide\nrelease: unit\n---\n')).toBe(true)
    expect(text).not.toContain('Source:')
    expect(text).toContain('1-1. **Purpose.** This guide teaches a squad to hold a checkpoint.')
    expect(text).toContain('2-3. **Release.** Wave the vehicle through.')
    await expect(page.locator('.doc-surface')).toContainText('Stop the vehicle.')

    // A second copy is a second document. The form and its answers are still there.
    await showLibrary(page)
    await expect(input(page, 'title')).toHaveValue('Typed before')
    await page.locator('[data-start-from="examples/Another guide.md"]').click()
    expect(lf(await docText(page))).toContain('title: Another guide\ndate: 2 October 2026\nauthor: Test Author\nstyle: paper\nkit: test/guide\n')
    expect(await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.length)).toBe(2)
  } finally {
    await closeLikeUser(app)
  }
})

test('the form can be filled and created with the keyboard alone', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch(undefined, { env })
  try {
    await showLibrary(page)
    const card = page.locator('[data-guided-type="test/guide"]')
    await card.focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-guided="test/guide"]')).toBeVisible()
    await input(page, 'title').focus()
    await page.keyboard.type('Keys only')
    await page.keyboard.press('Tab')
    await expect(input(page, 'purpose')).toBeFocused()
    await page.keyboard.type('From the keyboard.')
    // The example is read only but can be focused, so a long one can be scrolled with the arrow keys.
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-part-example="purpose"] .gpart-example-text')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(items(page, 'steps').nth(0)).toBeFocused()
    await page.keyboard.type('First step.')
    // Tab reaches the item's buttons (Move up is off for the first item, Move down is off with one item, Remove is next).
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-part-remove="steps"]')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-part-add="steps"]')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(items(page, 'steps').nth(1)).toBeFocused()
    await page.keyboard.type('Second step.')
    await expect(preview(page)).toContainText('2-2.')
    await page.keyboard.press('Tab') // Move up of item 2
    await expect(page.locator('[data-part-item="steps"][data-index="1"] [data-part-up]')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(label(page, 'Second step.')).toContainText('2-1.')
    // The pick takes the list's values from the keyboard, too.
    await page.locator('[data-part="lead"] select').focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.locator('[data-part="lead"] input[type="text"]')).toHaveValue('Squad Leader')
    await page.locator('[data-guided-create]').focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.doc-surface')).toContainText('Second step.')
    const text = lf(await docText(page))
    expect(text).toContain('title: Keys only')
    expect(text).toContain('2-1. Second step.\n\n2-2. First step.\n')
    expect(text).toContain('The Squad Leader leads it.')
  } finally {
    await closeLikeUser(app)
  }
})

test('a kit that breaks the rules is named in the Library, and the other kits still load', async () => {
  test.setTimeout(120_000)
  const kits = tmpDir('press-e2e-kits-')
  cpSync(KIT, join(kits, 'test'), { recursive: true })
  mkdirSync(join(kits, 'broken', 'templates'), { recursive: true })
  writeFileSync(
    join(kits, 'broken', 'kit.json'),
    JSON.stringify({ id: 'broken', unit: { name: 'B', short: 'B' }, types: [{ id: 't', label: 'T', group: 'Doctrine', template: 'templates/t.md', parts: [{ id: 'a', question: 'A?', kind: 'lines' }] }] })
  )
  writeFileSync(join(kits, 'broken', 'templates', 't.md'), '---\ntitle: {{title}}\n---\n\n{{a}}\n')
  const { app, page } = await launch(undefined, { env: { PRESS_KITS_DIR: kits } })
  try {
    await showLibrary(page)
    const problem = page.locator('[data-guided-problem="broken"]')
    await expect(problem).toBeVisible()
    await expect(problem).toContainText('kit.json, types[0].parts[0].kind')
    await expect(problem).toContainText('"lines"')
    await expect(problem).toContainText('open the Library again')
    expect(await page.locator('[data-guided-type^="test/"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-guided-type')))).toEqual(['test/guide', 'test/memo'])
  } finally {
    await closeLikeUser(app)
  }
})

test('without PRESS_KITS_DIR a test run shows no Guided group when no kit ships', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch()
  try {
    await showLibrary(page)
    await expect(page.locator('[data-template-kind="builtin"]').first()).toBeVisible()
    // The fixture kit is not found by itself; only resources/kits (builder-b's) could add a group.
    await expect(page.locator('[data-guided-type="test/guide"]')).toHaveCount(0)
  } finally {
    await closeLikeUser(app)
  }
})

test('the example kit ships with LeafWorks: its eight types are listed, and Start from on a finished TG passes the kit checks', async () => {
  test.setTimeout(120_000)
  const { app, page } = await launch()
  try {
    await showLibrary(page)
    await page.evaluate(() => (globalThis as any).__press.page('library'))
    const types = await page.locator('[data-guided-type]').evaluateAll((els) => els.map((e) => e.getAttribute('data-guided-type')))
    expect([...types].sort()).toEqual(['example/drill', 'example/mfr', 'example/opord', 'example/qg', 'example/sop', 'example/storyboard', 'example/tg', 'example/warno'])
    await expect(page.locator('[data-guided-problem]')).toHaveCount(0)
    await openForm(page, 'example/tg')
    await page.locator('[data-start-from="examples/EXCO TG 1 Reporting Contact.md"]').click()
    const text = lf(await docText(page))
    expect(text).toContain('kit: example/tg\nrelease: unit\n')
    const errors = preflightSource(parseTg(text)).issues.filter((i) => i.severity === 'error' && (i.code.startsWith('kit-') || i.code === 'prohibited-word'))
    expect(errors.map((i) => `${i.code}: ${i.message}`)).toEqual([])
  } finally {
    await closeLikeUser(app)
  }
})

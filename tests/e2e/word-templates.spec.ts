// Word templates in Library › Templates: four cards (letter, memo, report, essay) beside the six TG templates, each
// opening a new, unsaved Word document with its styles; Save as and opening it again keep the text, the styles and
// the header or footer; the template.word.* palette commands do the same.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test, type Page } from '@playwright/test'
import { launch, tmpDir, type Launched } from './helpers'
import { queuePick } from './pdfs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const TEMPLATES: [id: string, name: string, styles: string[], story: string | null][] = [
  ['letter', 'Letter', ['NoSpacing', 'Date', 'Salutation', 'Closing', 'Signature'], null],
  ['memo', 'Memo', ['Title', 'MessageHeader'], null],
  ['report', 'Report', ['Title', 'Subtitle', 'Heading1', 'Heading2', 'Heading3', 'Caption'], 'word/footer1.xml'],
  ['essay', 'Essay', ['Title', 'Bibliography'], 'word/header1.xml']
]

const bar = (page: Page) => page.locator('[data-word-bar]')
const hook = <T>(page: Page, fn: string): Promise<T> => page.evaluate((f) => (globalThis as any).__press.word[f](), fn)
const focused = (page: Page) =>
  page.evaluate(() => {
    const st = (globalThis as any).__press.word.store.getState()
    const d = st.docs.find((x: any) => x.id === st.focused)
    return d ? { path: d.path, name: d.name, dirty: d.dirty, count: st.docs.length } : null
  })
const stylesUsed = async (page: Page): Promise<string[]> => [...new Set((await hook<any>(page, 'json')).content.map((p: any) => p.attrs.style).filter(Boolean) as string[])]

test('Library › Templates has four Word cards; each opens a new, unsaved Word document with its styles', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await page.evaluate(() => (globalThis as any).__press.page('library'))
  const cards = page.locator('[data-word-template]')
  await expect(cards).toHaveCount(4)
  expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-word-template')))).toEqual(TEMPLATES.map((t) => t[0]))
  expect(await cards.locator('.name').allTextContents()).toEqual(TEMPLATES.map((t) => t[1]))
  // The TG templates are still the six built-in cards.
  await expect(page.locator('[data-template-kind="builtin"]')).toHaveCount(6)

  let count = 0
  for (const [id, name, styles] of TEMPLATES) {
    await page.evaluate(() => (globalThis as any).__press.page('library'))
    await page.locator(`[data-word-template="${id}"]`).click()
    count++
    await bar(page).waitFor()
    expect(await page.evaluate(() => (globalThis as any).__press.pages.getState().page)).toBe('write')
    expect(await focused(page)).toEqual({ path: null, name: `Untitled ${name}.docx`, dirty: false, count })
    await expect(page.locator('.readout[data-readout="doc"] .val')).toHaveText(`Untitled ${name}.docx`)
    expect((await stylesUsed(page)).sort()).toEqual([...styles].sort())
    // The template's styles are in the Word bar's style list.
    const options = await page.locator('[data-word-field="style"] option').evaluateAll((os) => os.map((o: any) => o.value))
    for (const s of styles) expect(options, `${id}: ${s}`).toContain(s)
    expect(await hook<string>(page, 'text')).toContain('[')
  }
})

test('Save as and opening again keep the text, the styles and the header or footer of each Word template', async () => {
  test.setTimeout(150_000)
  launched = await launch()
  const { page } = launched
  const dir = tmpDir('press-e2e-word-templates-')
  for (const [id, name, styles, story] of TEMPLATES) {
    expect(await page.evaluate((c) => (globalThis as any).__press.runCommand(c), `template.word.${id}`)).toBe(true)
    await expect.poll(async () => (await focused(page))?.name).toBe(`Untitled ${name}.docx`)
    await page.locator('.lw-word-page').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.type(`Added to the ${id}.`)
    const text = await hook<string>(page, 'text')
    const json = await hook<any>(page, 'json')

    const out = join(dir, `${name}.docx`)
    await queuePick(page, 'docsave', out)
    await page.keyboard.press('Control+Shift+S')
    await expect.poll(() => existsSync(out)).toBe(true)
    await expect(page.locator('.readout[data-readout="doc"] .val')).toHaveText(`${name}.docx`)
    await page.keyboard.press('Control+w')
    await expect(bar(page)).toHaveCount(0)

    await page.evaluate((p) => (globalThis as any).__press.open(p), out)
    await bar(page).waitFor()
    expect(await hook<string>(page, 'text')).toBe(text)
    const again = await hook<any>(page, 'json')
    expect(again.content.map((p: any) => p.attrs.style)).toEqual(json.content.map((p: any) => p.attrs.style))
    expect((await stylesUsed(page)).sort()).toEqual([...styles].sort())

    const parts = unzipSync(new Uint8Array(readFileSync(out)))
    const stylesXml = strFromU8(parts['word/styles.xml'])
    for (const s of styles) expect(stylesXml, `${id}: ${s}`).toContain(`w:styleId="${s}"`)
    if (story) expect(strFromU8(parts[story])).toContain('<w:fldSimple w:instr=" PAGE ">')
    if (id === 'essay') expect(stylesXml).toContain('w:ascii="Times New Roman"')
    await page.keyboard.press('Control+w')
    await expect(bar(page)).toHaveCount(0)
  }
})

test('the template.word.* palette commands are in the File group and open their template', async () => {
  launched = await launch()
  const { page } = launched
  const commands = await page.evaluate(() => {
    const all = (globalThis as any).__press.registry.getState().commands
    return Object.keys(all)
      .filter((c) => c.startsWith('template.word.'))
      .map((c) => ({ id: c, label: all[c].label, group: all[c].group }))
  })
  expect(commands).toEqual(TEMPLATES.map(([id, name]) => ({ id: `template.word.${id}`, label: `New Word document: ${name}`, group: 'File' })))
  expect(await page.evaluate(() => (globalThis as any).__press.runCommand('template.word.memo'))).toBe(true)
  await bar(page).waitFor()
  expect(await focused(page)).toMatchObject({ path: null, name: 'Untitled Memo.docx' })
  expect(await hook<string>(page, 'text')).toMatch(/^Memo\nTo:\s\[Names\]/)
})

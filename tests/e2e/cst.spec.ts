// Milestone 10, the CST tools: the four CST colours on the PDF highlighter and their legend, Convert to document keeping
// them (yellow left out, red commented, green moved to a draft of its own), and "Swap Reforger terms" offering the
// kit's term swaps as suggestions.
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { docText, openDoc } from './docs'
import { launch, tmpDir, type Launched } from './helpers'
import { showPdfPage, writeBytes } from './pdfs'
// The functions given to page.evaluate run in the window; these names are its globals.
declare const document: any
declare const window: any
declare const MouseEvent: any

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

/** One page: two headings and six one-line paragraphs, so a highlight over a line is a highlight over a block. */
async function scopePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const page = doc.addPage([612, 792])
  const rows: [string, number, number, boolean][] = [
    ['Scope', 700, 18, true],
    ['Alpha paragraph keeps the full treatment.', 660, 12, false],
    ['Bravo paragraph is something the unit can skip.', 630, 12, false],
    ['Charlie paragraph needs to be much shorter.', 600, 12, false],
    ['Breaching', 560, 18, true],
    ['Delta paragraph tells how a squad breaches.', 520, 12, false],
    ['Echo paragraph names the breach team.', 490, 12, false],
    ['Foxtrot paragraph has no highlight at all.', 450, 12, false]
  ]
  for (const [str, y, size, strong] of rows) page.drawText(str, { x: 72, y, size, font: strong ? bold : font })
  return doc.save()
}

async function openAndWait(page: Page, path: string): Promise<string> {
  const id = (await page.evaluate((p) => (globalThis as any).__press.pdf.actions.openPdf(p), path)) as string
  await page.waitForFunction((want) => (globalThis as any).__press.pdf.bridge.getState().current?.id === want, id)
  await page.waitForFunction(() => (globalThis as any).__press.pdf.bridge.getState().current.viewer.getPageView(0)?.renderingState === 3)
  return id
}

const pendingCount = (page: Page): Promise<number> => page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.length)

/** Picks the colour in the toolbar, then selects the text of the line with these words and releases the mouse, as dragging over it would. */
async function highlight(page: Page, color: string, words: string): Promise<void> {
  const before = await pendingCount(page)
  await page.locator(`.swatches [data-color="${color}"]`).click()
  await page.evaluate((w) => {
    const span = [...document.querySelectorAll('.textLayer span')].find((s: any) => s.textContent?.includes(w))!
    const sel = window.getSelection()!
    sel.removeAllRanges()
    const r = document.createRange()
    r.selectNodeContents(span)
    sel.addRange(r)
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  }, words)
  await page.waitForFunction((n) => (globalThis as any).__press.pdf.store.getState().docs[0].pending.length > n, before)
}

const lines = (text: string): string[] => text.split(/\r?\n/).filter((l) => l !== '')

test('the highlighter names the four CST colours with a legend, and keeps the colours it had', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  await openAndWait(page, writeBytes('Scope.pdf', await scopePdf()))

  // The legend is part of the highlighter's tools, and only there.
  await expect(page.locator('[data-cst-legend]')).toHaveCount(0)
  await page.locator('[data-tool="highlight"]').click()
  const legend = page.locator('[data-cst-legend]')
  await expect(legend).toBeVisible()
  await expect(legend.locator('[data-cst-key]')).toHaveText(['Cut', 'Full', 'Tighter', 'Own guide'])
  expect(await legend.locator('[data-cst-key]').evaluateAll((els) => els.map((e) => (e as any).dataset.cstKey))).toEqual(['yellow', 'blue', 'red', 'green'])

  // The swatches of the four carry their meaning; pink and orange are still offered, as plain colours.
  const swatches = page.locator('.swatches.sm [data-color]')
  expect(await swatches.evaluateAll((els) => els.map((e) => (e as any).dataset.color))).toEqual(['yellow', 'green', 'blue', 'red', 'pink', 'orange'])
  await expect(page.locator('.swatches.sm [data-color="red"]')).toHaveAttribute('title', /tighter.*condense harder/i)
  await expect(page.locator('.swatches.sm [data-color="yellow"]')).toHaveAttribute('title', /cut/i)
  await expect(page.locator('.swatches.sm [data-color="pink"]')).toHaveAttribute('title', 'pink')

  // A highlight in a colour that is not CST is still made.
  await highlight(page, 'pink', 'Foxtrot')
  expect(await page.evaluate(() => (globalThis as any).__press.pdf.store.getState().docs[0].pending.map((m: any) => [m.kind, m.color]))).toEqual([['highlight', 'pink']])

  // The legend goes away with the highlighter.
  await page.locator('[data-tool="select"]').click()
  await expect(page.locator('[data-cst-legend]')).toHaveCount(0)
})

test('Convert to document keeps the CST colours: yellow left out, red commented, green in a draft of its own', async () => {
  launched = await launch()
  const { page } = launched
  await showPdfPage(page)
  await openAndWait(page, writeBytes('Scope.pdf', await scopePdf()))
  await page.locator('[data-tool="highlight"]').click()
  await highlight(page, 'blue', 'Alpha paragraph')
  await highlight(page, 'yellow', 'Bravo paragraph')
  await highlight(page, 'red', 'Charlie paragraph')
  await highlight(page, 'green', 'Breaching')
  await highlight(page, 'green', 'Delta paragraph')
  await highlight(page, 'green', 'Echo paragraph')

  await page.evaluate(() => (globalThis as any).__press.runCommand('pdf.convert'))
  await page.waitForFunction(() => (globalThis as any).__press.pages.getState().page === 'write')
  await expect(page.locator('.notices .toast').last()).toContainText('Left out 1 yellow block', { timeout: 15_000 })
  await expect(page.locator('.notices .toast').last()).toContainText('Moved 1 green part to a draft of its own: Breaching')

  // Two documents: the green draft, then the main draft in front.
  const docs: { id: string; text: string }[] = await page.evaluate(() => {
    const s = (globalThis as any).__press.store
    return s.docs.getState().docs.map((d: any) => ({ id: d.id, text: s.text(d.id) }))
  })
  expect(docs).toHaveLength(2)
  const main = docs.find((d) => lines(d.text).includes('See Breaching.'))!
  const green = docs.find((d) => d !== main)!
  expect(await page.evaluate(() => (globalThis as any).__press.store.focusedId())).toBe(main.id)

  const body = lines(main.text).filter((l) => !l.startsWith('<!--'))
  expect(body).toContain('# Chapter 1 - Scope')
  expect(body).toContain('Alpha paragraph keeps the full treatment.')
  expect(body).toContain('Charlie paragraph needs to be much shorter.')
  expect(body).toContain('See Breaching.')
  expect(body).toContain('Foxtrot paragraph has no highlight at all.')
  expect(main.text).not.toContain('Bravo paragraph')
  expect(main.text).not.toContain('Delta paragraph')
  expect(main.text).not.toContain('Echo paragraph')

  expect(green.text).toContain('title: Breaching')
  expect(green.text).toContain('# Chapter 2 - Breaching')
  expect(green.text).toContain('Delta paragraph tells how a squad breaches.')
  expect(green.text).toContain('Echo paragraph names the breach team.')
  expect(green.text).not.toContain('Alpha paragraph')

  // The red block carries one comment, from the profile, on its words; the other documents have none.
  const threads = await page.evaluate((id) => {
    const r = (globalThis as any).__press.review.store.getState().docs[id]
    return (r?.threads ?? []).map((t: any) => ({ quote: t.anchor.quote, comments: t.comments.map((c: any) => c.text) }))
  }, main.id)
  expect(threads).toEqual([{ quote: 'Charlie paragraph needs to be much shorter.', comments: ['CST: condense harder'] }])
  expect(await page.evaluate((id) => ((globalThis as any).__press.review.store.getState().docs[id]?.threads ?? []).length, green.id)).toBe(0)
})

const KIT_DOC = [
  '---',
  'title: Drill',
  'release: unit',
  'kit: example/tg',
  '---',
  '',
  '# Chapter 1 - Drill',
  '<!-- header: Drill -->',
  '',
  '1-1. **Net.** Call it on the radio net before the soldiers move.',
  '',
  '1-2. **Move.** Soldiers move to the road.',
  ''
].join('\n')

test('Swap Reforger terms offers each match as a suggestion with its note, for a document made from a kit only', async () => {
  launched = await launch()
  const { page } = launched
  const dir = tmpDir('press-e2e-terms-')
  const kitPath = join(dir, 'Drill.md')
  const plainPath = join(dir, 'Plain.md')
  writeFileSync(kitPath, KIT_DOC)
  writeFileSync(plainPath, KIT_DOC.replace('kit: example/tg\n', '').replace('release: unit\n', ''))

  // A document with no kit line: the command is off, and says why.
  await openDoc(page, plainPath)
  expect(await page.evaluate(() => (globalThis as any).__press.available('cst.swapTerms'))).toBe(false)

  await openDoc(page, kitPath)
  expect(await page.evaluate(() => (globalThis as any).__press.available('cst.swapTerms'))).toBe(true)
  const before = await docText(page)
  await page.evaluate(() => (globalThis as any).__press.runCommand('cst.swapTerms'))
  const sidecar = (): any => {
    try {
      return JSON.parse(readFileSync(join(dir, 'Drill.press.json'), 'utf8'))
    } catch {
      return null
    }
  }
  await expect.poll(() => sidecar()?.suggestions?.length ?? 0, { timeout: 10_000 }).toBe(3)

  const made = sidecar().suggestions as { kind: string; status: string; markdown: string; note?: string; anchor: { quote: string } }[]
  expect(made.map((s) => s.status)).toEqual(['open', 'open', 'open'])
  // Whole words with the capital kept: "soldiers" and "Soldiers" both become members.
  expect(made.map((s) => [s.kind, s.anchor.quote, s.markdown]).sort()).toEqual([
    ['text', 'Soldiers', 'Members'],
    ['text', 'radio net', 'voice channel'],
    ['text', 'soldiers', 'members']
  ])
  expect(made.some((s) => s.markdown === 'voice channel' && /no radio nets/.test(s.note ?? ''))).toBe(true)
  expect(made.filter((s) => /members/i.test(s.markdown)).every((s) => /member/.test(s.note ?? ''))).toBe(true)
  // Nothing changes until a suggestion is accepted.
  expect(await docText(page)).toBe(before)

  // Run again: what is already waiting is not offered twice.
  await page.evaluate(() => (globalThis as any).__press.runCommand('cst.swapTerms'))
  await expect(page.locator('.notices .toast').last()).toContainText('already waiting', { timeout: 10_000 })
  expect(sidecar().suggestions).toHaveLength(3)
})

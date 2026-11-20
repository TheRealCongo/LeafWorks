// Pagination rules that the page layout has to keep whatever the style: a section that opens a page must not leave an
// empty page behind when the blocks that follow it do not all fit on one page.
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { GUIDE, copyFixture, openDoc } from './docs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

// A 400 x 400 px page with a 360 px text block. Heights come from the sheet, so the layout is the same on every machine.
const SHEET = `
@page { size: 400px 400px; margin: 20px; }
.doc { margin: 0; }
.doc p, .doc h1, .doc h2, .doc figure { margin: 0; padding: 0; display: block; }
.doc p.filler { height: 100px; }
.doc section.appendix { break-before: page; }
.doc h1.band, .doc h2.band { height: 40px; break-after: avoid; break-inside: avoid; }
.doc p.deck { height: 40px; break-after: avoid; }
.doc figure.figure { height: 180px; break-inside: avoid; }
.doc figure.table { height: 120px; break-inside: avoid; }
.doc .keep { break-inside: avoid; }
`

// The appendix: title band, deck and a figure (260 px), then a band and a table (160 px). Each group fits a page, both
// together do not. The figure carries its width as an inline style, as the figures of a Press document do.
const HTML = `<article class="doc">
<section class="front"><p class="filler">one</p><p class="filler">two</p></section>
<section class="appendix">
<h1 class="band band-part">Appendix A</h1>
<p class="deck">What follows.</p>
<figure class="figure" style="--w:100%"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="></figure>
<h2 class="band">Quick reference</h2>
<figure class="table"><table><tr><td>row</td></tr></table></figure>
</section>
</article>`

test('a section that opens a page leaves no empty page when its blocks do not fit together', async () => {
  test.setTimeout(120_000)
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await page.keyboard.press('Shift+4')
  await expect(page.locator('.readout[data-readout="pages"] .val')).toHaveText(/^\d+$/, { timeout: 60_000 })
  const frame = page.frames().find((f) => f.url().includes('render.html'))!
  const pages = await frame.evaluate(async ([html, css]) => {
    const g = globalThis as any
    await g.__pressRender(html, [{ url: 'press-test://pagination.css', text: css }])
    return Array.from(g.document.querySelectorAll('.pagedjs_page') as any[]).map((p) => String(p.querySelector('.pagedjs_page_content')?.textContent ?? '').replace(/\s+/g, ' ').trim())
  }, [HTML, SHEET] as const)
  // The filler page, the appendix opening (band, deck, figure), the table.
  expect(pages.map((t) => t.length > 0)).toEqual([true, true, true])
  expect(pages[1]).toContain('Appendix A')
  expect(pages[2]).toContain('Quick reference')
})

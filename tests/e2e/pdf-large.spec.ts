// Brief 07, large files: a 300-page PDF made here (not committed) opens fast, draws thumbnails lazily, scrolls
// smoothly while they draw, and Find answers quickly. The numbers are written to the test output.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { launch, type Launched } from './helpers'
import { ROOT, showPdfPage, writeBytes } from './pdfs'
// The functions given to page.evaluate run in the window; these names are its globals.
declare const document: any
type HTMLElement = any
declare function requestAnimationFrame(cb: (t: number) => void): number


let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

// The limits from brief 07.
const LIMITS = { firstPageMs: 3000, thumbsMs: 1000, frameMs: 50, findFirstMs: 1000, findAllMs: 3000 }

/**
 * The shared launch() forces Chromium's software renderer (SwiftShader), which composites a scrolling page far more
 * slowly than the graphics card the app really uses. The frame-time limit is checked with the card (Chromium's own
 * choice); both launches are timed and written to test-results/pdf-large-feel.json.
 */
const launchWith = (mode: 'gpu' | 'software'): Promise<Launched> => launch(undefined, { gpu: mode === 'gpu' })

for (const mode of ['gpu', 'software'] as const) {
  test(`big.pdf (${mode} rendering): opens in under 3 s, thumbnails follow within 1 s, scrolls without long frames, Find is quick`, async () => {
    test.setTimeout(120_000)
    const { buildBigPdf } = await import('../../scripts/make-pdf-fixtures.mjs')
    const path = writeBytes('big.pdf', new Uint8Array(await buildBigPdf(300)))
    launched = await launchWith(mode)
    const { page } = launched
    await showPdfPage(page)

    // Open: from the call to the first page drawn.
    const open = await page.evaluate(async (p) => {
      const g = globalThis as any
      const t0 = performance.now()
      const id = await g.__press.pdf.actions.openPdf(p)
      while (true) {
        const b = g.__press.pdf.bridge.getState().current
        if (b && b.id === id && b.viewer.getPageView(0)?.renderingState === 3) break
        await new Promise((r) => setTimeout(r, 5))
      }
      return { id, firstPageMs: performance.now() - t0, firstAt: performance.now() }
    }, path)

    // Thumbnails for the part of the Pages pane in view: every thumbnail that touches the list's box is drawn.
    const thumbs = await page.evaluate(async (firstAt) => {
      const list = document.querySelector('[data-thumb-list]') as HTMLElement
      const visible = (): HTMLElement[] => {
        const box = list.getBoundingClientRect()
        return [...list.querySelectorAll('[data-thumb]')].filter((t: HTMLElement) => {
          const r = t.getBoundingClientRect()
          return r.bottom > box.top && r.top < box.bottom
        })
      }
      while (true) {
        const v = visible()
        if (v.length > 0 && v.every((t) => t.dataset.thumbDrawn === '1')) return { ms: performance.now() - firstAt, count: v.length }
        await new Promise((r) => setTimeout(r, 5))
      }
    }, open.firstAt)

    // Scroll frames while the rest of the thumbnails draw, and again later.
    const probe = (): Promise<number> =>
      page.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const el = (globalThis as any).__press.pdf.bridge.getState().current.container as HTMLElement
            const frames: number[] = []
            let last = performance.now()
            let n = 0
            const tick = (t: number): void => {
              frames.push(t - last)
              last = t
              el.scrollTop += 120
              if (++n < 120) requestAnimationFrame(tick)
              else resolve(Math.max(...frames.slice(1)))
            }
            requestAnimationFrame(tick)
          })
      )
    const frameEarly = await probe()
    await page.waitForTimeout(3500)
    const frameLate = await probe()

    // Find: type into the box; the first match and the full count are timed from the keystrokes.
    await page.evaluate(() => (globalThis as any).__press.runCommand('edit.find'))
    const input = page.locator('[data-findbar] input').first()
    await input.waitFor()
    await page.evaluate(() => {
      const g = globalThis as any
      const b = g.__press.pdf.bridge.getState().current
      const out: any = { t0: 0, first: -1, all: -1, total: 0 }
      g.__find = out
      b.bus.on('updatefindmatchescount', (e: any) => {
        const t = e.matchesCount.total
        if (t > 0 && out.first < 0) out.first = performance.now() - out.t0
        out.total = t
        if (t === 9000 && out.all < 0) out.all = performance.now() - out.t0
      })
      out.t0 = performance.now()
    })
    await input.fill('fox')
    await page.waitForFunction(() => (globalThis as any).__find.all >= 0, undefined, { timeout: 20_000 }).catch(() => undefined)
    const find = await page.evaluate(() => (globalThis as any).__find as { first: number; all: number; total: number })

    const numbers = {
      firstPageMs: Math.round(open.firstPageMs),
      thumbsMs: Math.round(thumbs.ms),
      thumbsInView: thumbs.count,
      worstFrameEarlyMs: Math.round(frameEarly),
      worstFrameLateMs: Math.round(frameLate),
      findFirstMs: Math.round(find.first),
      findAllMs: Math.round(find.all),
      findTotal: find.total
    }
    console.log('FEEL', mode, JSON.stringify(numbers))
    mkdirSync(join(ROOT, 'test-results'), { recursive: true })
    const file = join(ROOT, 'test-results', 'pdf-large-feel.json')
    const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    writeFileSync(file, JSON.stringify({ ...all, [mode]: numbers }, null, 2))
    test.info().annotations.push({ type: `feel-${mode}`, description: JSON.stringify(numbers) })

    expect(find.total).toBe(9000)
    expect(numbers.firstPageMs).toBeLessThan(LIMITS.firstPageMs)
    expect(numbers.thumbsMs).toBeLessThan(LIMITS.thumbsMs)
    if (mode === 'gpu') {
      expect(numbers.worstFrameEarlyMs).toBeLessThanOrEqual(LIMITS.frameMs)
      expect(numbers.worstFrameLateMs).toBeLessThanOrEqual(LIMITS.frameMs)
    }
    expect(numbers.findFirstMs).toBeLessThan(LIMITS.findFirstMs)
    expect(numbers.findAllMs).toBeLessThan(LIMITS.findAllMs)
  })
}

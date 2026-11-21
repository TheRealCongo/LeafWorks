import { mkdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { expect, test, type Page } from '@playwright/test'
import { GUIDE, copyFixture, openDoc } from './docs'
import { closeLikeUser, contrast, launch, settingsSaved, shellState, textColors, tmpDir, type Launched, type Rgb } from './helpers'

/** The version the status bar shows: the one in package.json, which Electron reads as the app's version. */
const APP_VERSION = (JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version: string }).version

/** The five pages and their panes, as the app names them. */
const PAGES = [
  { id: 'library', label: 'Library', panes: ['Recent', 'Templates', 'Styles', 'Details'] },
  { id: 'write', label: 'Write', panes: ['Outline', 'Editor', 'Inspector'] },
  { id: 'review', label: 'Review', panes: ['Threads', 'Suggestions', 'Compare', 'Activity'] },
  { id: 'proof', label: 'Proof', panes: ['Pages', 'Preflight', 'Export'] },
  { id: 'pdf', label: 'PDF', panes: ['Pages', 'Viewer', 'Tools'] }
]
const PRESETS = ['light', 'dark', 'high-contrast']

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function start(userData?: string): Promise<Page> {
  launched = await launch(userData)
  return launched.page
}

const visiblePage = (page: Page) => page.locator('#page-root > .page:not([hidden])')

test('test runs stay off the desktop: off screen, no focus, no taskbar button', async () => {
  await start()
  const read = () =>
    launched!.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return { bounds: win.getBounds(), focusable: win.isFocusable(), focused: win.isFocused(), visible: win.isVisible() }
    })
  // Shown inactive once it has painted, so it keeps rendering for the tests.
  await expect.poll(async () => (await read()).visible).toBe(true)
  const w = await read()
  expect(w.bounds.x).toBeLessThan(-5000)
  expect(w.bounds.y).toBeLessThan(-5000)
  expect(w.focusable).toBe(false)
  expect(w.focused).toBe(false)
})

test('launches in the Spine look', async () => {
  const page = await start()
  await expect(page).toHaveTitle('LeafWorks')
  await expect(page.locator('.brand-name')).toHaveText('LeafWorks')
  // Typed in sentence case and shown that way: no CAPS through CSS.
  await expect(page.locator('.brand-name')).toHaveCSS('text-transform', 'none')
  await expect(page.locator('.pagetabs .tab').first()).toHaveCSS('text-transform', 'none')
  await expect(page.locator('.pagetabs .tab')).toHaveText(PAGES.map((p) => p.label))
  await expect(page.locator('.spine')).toHaveCSS('width', '64px')
  await expect(page.locator('.topbar')).toHaveCSS('height', '42px')
  await expect(page.locator('.toolbar')).toHaveCSS('height', '38px')
  await expect(page.locator('.statusbar')).toHaveCSS('height', '26px')
  await expect(page.locator('.switcher .sw')).toHaveText(['Ba', 'Cl', 'Ro', 'Vo', 'Ca', 'Le'])
  await expect(page.locator('.switcher .sw.current')).toHaveAttribute('data-app', 'leafworks')
  await expect(page.locator('.search-cmd')).toContainText('Search commands')
  await expect(page.locator('.readout .cap')).toHaveText(['Doc', 'Style', 'Release', 'Pages', 'Words', 'Issues'])
  await expect(page.locator('.readout[data-readout="words"] .val')).toHaveCSS('font-family', /Spline Sans Mono/)
  await expect(page.locator('body')).toHaveCSS('font-family', /Schibsted Grotesk/)
  expect(await page.evaluate(() => (globalThis as any).document.fonts.check('700 13px "Schibsted Grotesk"'))).toBe(true)
  // Toolbar, left: New and Open (Export shows once a document is open); status bar: the Agents switch and the version; spine: Settings and Help.
  await expect(page.locator('.toolbar .tb-file .btn')).toHaveText(['New', 'Open'])
  for (const b of await page.locator('.toolbar .tb-file .btn').all()) await expect(b).toBeEnabled()
  await expect(page.locator('.spine [data-gear]')).toBeVisible()
  await expect(page.locator('.spine [data-help]')).toBeVisible()
  await expect(page.locator('[data-agents]')).toHaveText(['Off', 'Suggest', 'Edit'])
  await expect(page.locator('[data-agents="suggest"]')).toHaveClass(/lit/)
  await expect(page.locator('.ver')).toHaveText(APP_VERSION)
  const s = await shellState(page)
  expect(s.theme).toBe('light')
  expect(s.page).toBe('library')
})

test('each page opens by its tab and by Shift+n', async () => {
  const page = await start()
  for (const p of PAGES) {
    await page.locator(`[data-page-tab="${p.id}"]`).click()
    await expect(visiblePage(page)).toHaveAttribute('data-page', p.id)
    await expect(page.locator(`[data-page-tab="${p.id}"]`)).toHaveClass(/lit/)
    expect((await shellState(page)).page).toBe(p.id)
  }
  await page.locator('body').click({ position: { x: 700, y: 300 } })
  for (const [i, p] of [...PAGES.entries()].reverse()) {
    await page.keyboard.press(`Shift+Digit${i + 1}`)
    await expect(visiblePage(page)).toHaveAttribute('data-page', p.id)
  }
})

test('each pane hides and shows from its Panels toggle', async () => {
  const page = await start()
  for (const p of PAGES) {
    await page.locator(`[data-page-tab="${p.id}"]`).click()
    await expect(page.locator('.toolbar .panels .tab')).toHaveText(p.panes)
    const ids = await page.locator('.toolbar .panels .tab').evaluateAll((els) => els.map((e) => (e as any).dataset.paneTab as string))
    for (const id of ids) {
      const tab = page.locator(`.toolbar [data-pane-tab="${id}"]`)
      const slot = visiblePage(page).locator(`[data-pane-slot="${id}"]`)
      await expect(slot).toBeVisible()
      await tab.click()
      await expect(slot).toBeHidden()
      await expect(tab).not.toHaveClass(/lit/)
      await tab.click()
      await expect(slot).toBeVisible()
      await expect(tab).toHaveClass(/lit/)
    }
  }
})

test('the last pane shown on a page stays', async () => {
  const page = await start()
  await page.locator('[data-page-tab="write"]').click()
  await page.locator('.toolbar [data-pane-tab="outline"]').click()
  await page.locator('.toolbar [data-pane-tab="inspector"]').click()
  await page.locator('.toolbar [data-pane-tab="editor"]').click()
  await expect(visiblePage(page).locator('[data-pane-slot="editor"]')).toBeVisible()
  await expect(visiblePage(page).locator('.pane-slot:not([hidden])')).toHaveCount(1)
})

test('every preset keeps text readable (contrast of at least 4.5:1) on every page', async () => {
  const page = await start()
  await page.locator('[data-gear]').click()
  await page.locator('[data-settings-tab="appearance"]').click()
  for (const id of PRESETS) {
    await page.locator(`[data-theme-id="${id}"]`).click()
    await expect.poll(async () => (await shellState(page)).theme).toBe(id)
    // In the open Settings popup: secondary text over the popup, and the chosen theme's name over its field.
    for (const sel of ['.popup .hue', '.popup .theme-btn.sel > span:last-child']) {
      const c = await textColors(page, sel)
      expect(c, `${id}: ${sel}`).not.toBeNull()
      expect(contrast(c!.fg, c!.bg), `${id}: ${sel}`).toBeGreaterThanOrEqual(4.5)
    }
    await page.keyboard.press('Escape')
    await expect(page.locator('.popup')).toHaveCount(0)
    for (const p of PAGES) {
      await page.locator(`[data-page-tab="${p.id}"]`).click()
      const checks = [
        'body',
        '.readout[data-readout="doc"] .val',
        // The PDF page has no Words readout (that one is the Write document's); its own Page readout stands in.
        `.readout[data-readout="${p.id === 'pdf' ? 'pdf-page' : 'words'}"] .val`,
        '#page-root > .page:not([hidden]) .placeholder p',
        '.pagetabs .tab.lit'
      ]
      for (const sel of checks) {
        const c = await textColors(page, sel)
        expect(c, `${id} on ${p.id}: ${sel}`).not.toBeNull()
        expect(contrast(c!.fg, c!.bg), `${id} on ${p.id}: ${sel}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    await page.locator('[data-gear]').click()
  }
})

test('the app colour follows the swatches, the hue slider and the default', async () => {
  const page = await start()
  await page.locator('[data-gear]').click()
  // LeafWorks green until a swatch or hue is picked, in every theme.
  expect((await shellState(page)).vars.accentRgb).toBe('35, 165, 90')
  await page.locator('[data-accent="190"]').click()
  await expect.poll(async () => (await shellState(page)).vars.accentRgb).toBe('28, 158, 184')
  await page.locator('[data-accent="white"]').click()
  await expect.poll(async () => (await shellState(page)).vars.accentRgb).toBe('220, 226, 232')
  await page.locator('input[aria-label="App colour hue"]').fill('120')
  await expect.poll(async () => (await shellState(page)).vars.accentRgb).toBe('28, 184, 28')
  await page.locator('[data-accent="theme"]').click()
  await page.locator('[data-theme-id="dark"]').click()
  await expect.poll(async () => (await shellState(page)).vars.accentRgb).toBe('35, 165, 90')
  const s = (await shellState(page)).settings.theme
  expect(s.accentHue).toBeNull()
  expect(s.accentSwatch).toBeUndefined()
})

test('a duplicated theme survives a restart, with the last page and the Agents switch', async () => {
  const userData = tmpDir('press-e2e-restart-')
  let page = await start(userData)
  await page.locator('[data-gear]').click()
  await page.locator('[data-action="duplicate"]').click()
  await expect(page.locator('[data-theme-editor]')).toBeVisible()
  await page.locator('input[aria-label="Theme name"]').fill('Night shift')
  await page.locator('input[data-token="bg"]').fill('#203040')
  await expect.poll(async () => (await shellState(page)).vars.bg).toBe('#203040')
  await page.keyboard.press('Escape')
  await page.locator('[data-page-tab="proof"]').click()
  await page.locator('[data-agents="edit"]').click()
  const before = (await shellState(page)).settings.theme
  expect(before.custom).toHaveLength(1)
  expect(before.id).toBe(before.custom[0].id)
  await settingsSaved(page)
  await closeLikeUser(launched!.app)
  launched = null

  page = await start(userData)
  const after = await shellState(page)
  expect(after.settings.theme.id).toBe(before.id)
  expect(after.settings.theme.custom).toEqual(before.custom)
  expect(after.settings.theme.custom[0].name).toBe('Night shift')
  expect(after.theme).toBe(before.id)
  expect(after.vars.bg).toBe('#203040')
  expect(after.page).toBe('proof')
  expect(after.settings.agents.mode).toBe('edit')
  await page.locator('[data-gear]').click()
  await expect(page.locator(`[data-theme-id="${before.id}"]`)).toHaveText('Night shift')
})

test('a theme exports to a .presstheme.json file, imports back, and can be deleted', async () => {
  const page = await start()
  const file = join(tmpDir('press-e2e-theme-'), 'Dark.presstheme.json')
  await launched!.app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as typeof dialog.showSaveDialog
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, file)
  await page.locator('[data-gear]').click()
  await page.locator('[data-theme-id="dark"]').click()
  await page.locator('[data-action="export"]').click()
  await expect(page.locator('[data-notice="ok"]')).toContainText('Saved “Dark”')
  await page.locator('[data-action="import"]').click()
  await expect(page.locator('[data-notice="ok"]').last()).toContainText('Imported “Dark 2”')
  const s = (await shellState(page)).settings.theme
  const imported = s.custom.find((t) => t.name === 'Dark 2')!
  expect(s.id).toBe(imported.id)
  expect(imported.tokens.bg).toBe('#16181B')
  expect(imported.hue).toBe(145)

  await page.locator('[data-action="delete"]').click()
  const confirm = page.locator('.popup[role="dialog"]').filter({ hasText: 'Delete “Dark 2”?' })
  await expect(confirm.locator('.pane-head .title')).toHaveText('Delete theme')
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page.locator(`[data-theme-id="${imported.id}"]`)).toHaveCount(0)
  const after = (await shellState(page)).settings.theme
  expect(after.custom).toEqual([])
  expect(after.id).toBe('light')
})

test('Ctrl+K opens the palette, which runs commands', async () => {
  const page = await start()
  await page.keyboard.press('Control+K')
  await expect(page.locator('.palette')).toBeVisible()
  await expect(page.locator('.palette input')).toBeFocused()
  await page.keyboard.type('go to proof')
  await expect(page.locator('.palette .item')).toHaveText([/Go to Proof\s*Shift\+4/])
  await page.keyboard.press('Enter')
  await expect(page.locator('.palette')).toHaveCount(0)
  await expect(visiblePage(page)).toHaveAttribute('data-page', 'proof')
  await page.keyboard.press('Control+K')
  await page.keyboard.press('Escape')
  await expect(page.locator('.palette')).toHaveCount(0)
  await page.keyboard.press('?')
  await expect(page.locator('.popup .shortcuts')).toContainText('Command palette')
})

test('the window keeps its size across a restart', async () => {
  const userData = tmpDir('press-e2e-window-')
  await start(userData)
  await launched!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1234, 777))
  await expect
    .poll(() => launched!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize()))
    .toEqual([1234, 777])
  await closeLikeUser(launched!.app)
  launched = null
  await start(userData)
  const size = await launched!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  expect(size).toEqual([1234, 777])
  const min = await launched!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMinimumSize())
  expect(min).toEqual([1100, 700])
})

// The scaling sweep: the Write page with the guide open,
// every preset, the smallest window, and the display scales Windows offers. Nothing scrolls sideways, every piece of
// shell text keeps 4.5:1, and the document's page looks the same in every theme. The pictures go to
// test-results/scaling/ for a person to look at; nothing is compared pixel by pixel.
const SCALES = [1, 1.25, 1.5, 2]
const SCALING_DIR = join(__dirname, '../../test-results/scaling')

interface TextCheck {
  where: string
  text: string
  fg: Rgb
  bg: Rgb
}

/** Every piece of visible text outside the document, with its colour and the solid colour behind it. */
function shellText(page: Page): Promise<TextCheck[]> {
  return page.evaluate(() => {
    const g = globalThis as any
    const parse = (c: string): number[] | null => {
      const m = c.match(/rgba?\(([^)]+)\)/)
      if (!m) return null
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number)
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
    }
    const colors = (el: any): { fg: number[]; bg: number[] } => {
      const layers: number[][] = []
      for (let e = el; e; e = e.parentElement) {
        const c = parse(g.getComputedStyle(e).backgroundColor)
        if (c && c[3] > 0) layers.push(c)
        if (c && c[3] >= 1) break
      }
      let bg = [255, 255, 255]
      for (const l of layers.reverse()) bg = bg.map((v, i) => l[i] * l[3] + v * (1 - l[3]))
      const f = parse(g.getComputedStyle(el).color) ?? [0, 0, 0, 1]
      return { fg: bg.map((v, i) => f[i] * f[3] + v * (1 - f[3])), bg }
    }
    const out: TextCheck[] = []
    const seen = new Set<any>()
    const walker = g.document.createTreeWalker(g.document.body, 4)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement
      const text = (n.textContent ?? '').trim()
      if (!el || !text || seen.has(el)) continue
      if (el.closest('.doc-surface, script, style, [aria-hidden="true"]') || el.closest('[hidden]')) continue
      if (el.matches(':disabled') || el.closest(':disabled')) continue
      const r = el.getBoundingClientRect()
      const cs = g.getComputedStyle(el)
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue
      seen.add(el)
      const { fg, bg } = colors(el)
      out.push({ where: `${[el.parentElement?.parentElement, el.parentElement, el].map((e: any) => (e ? `${e.tagName.toLowerCase()}.${String(e.className).split(' ').filter(Boolean).slice(0, 2).join('.')}` : '')).join(' > ')}`, text: text.slice(0, 30), fg: fg as Rgb, bg: bg as Rgb })
    }
    return out
  })
}

/** The elements of the shell that scroll sideways, and the page itself if it does. */
function sidewaysScrollers(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const g = globalThis as any
    const out: string[] = []
    const root = g.document.scrollingElement
    if (root.scrollWidth > g.innerWidth) out.push(`the page: ${root.scrollWidth} wide in a ${g.innerWidth} window`)
    for (const el of g.document.querySelectorAll('#app *')) {
      if (el.closest('.doc-surface')) continue
      const cs = g.getComputedStyle(el)
      if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
        out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').join('.')}: ${el.scrollWidth} wide in ${el.clientWidth}`)
      }
    }
    return out
  })
}

/** Pieces of the two bars that sit on top of each other or run off the window. */
function crowded(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const g = globalThis as any
    const out: string[] = []
    const items = [...g.document.querySelectorAll('.topbar button, .topbar .readout, .toolbar button, .statusbar button, .statusbar .ver')].filter(
      (e: any) => e.getClientRects().length && !e.closest('[hidden]')
    ) as any[]
    const name = (e: any): string => `${e.tagName.toLowerCase()}.${String(e.className).split(' ').filter(Boolean).slice(0, 2).join('.')} "${(e.textContent ?? '').trim().slice(0, 12)}"`
    for (const e of items) {
      const r = e.getBoundingClientRect()
      if (r.left < -0.5 || r.right > g.innerWidth + 0.5) out.push(`${name(e)} runs off the window (${Math.round(r.left)} to ${Math.round(r.right)} of ${g.innerWidth})`)
    }
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]
        const b = items[j]
        if (a.contains(b) || b.contains(a)) continue
        const ra = a.getBoundingClientRect()
        const rb = b.getBoundingClientRect()
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left)
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top)
        if (w > 1 && h > 1) out.push(`${name(a)} overlaps ${name(b)} by ${Math.round(w)} px`)
      }
    }
    return out
  })
}

/** The colours of the document's page: its background, a paragraph and a heading. */
function pageColours(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const g = globalThis as any
    const surface = g.document.querySelector('.doc-surface')
    const read = (el: any): string => {
      if (!el) return 'none'
      const cs = g.getComputedStyle(el)
      return `${cs.color} on ${cs.backgroundColor}`
    }
    return {
      surface: read(surface),
      paragraph: read(surface.querySelector('[data-tg="para"], p')),
      heading: read(surface.querySelector('h1, [data-tg="chapter"]'))
    }
  })
}

for (const scale of SCALES) {
  test(`display scale ${scale}: the Write page in every preset has no sideways scroll, readable text and the same document page`, async () => {
    test.setTimeout(180_000)
    mkdirSync(SCALING_DIR, { recursive: true })
    launched = await launch(undefined, { args: [`--force-device-scale-factor=${scale}`] })
    const { page, app } = launched
    // The smallest window the app allows (its minimum size is 1100 by 700). The system rounds to whole screen pixels, so
    // at 1.25 or 1.5 the window may come out a point larger.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 700))
    await expect
      .poll(async () => {
        const [w, h] = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
        return w >= 1100 && w <= 1101 && h >= 700 && h <= 701
      })
      .toBe(true)
    expect(await page.evaluate(() => (globalThis as any).devicePixelRatio)).toBe(scale)
    await openDoc(page, copyFixture(GUIDE))
    await page.locator('[data-page-tab="write"]').click()
    await expect(visiblePage(page)).toHaveAttribute('data-page', 'write')

    let first: Record<string, string> | null = null
    for (const id of PRESETS) {
      await page.locator('[data-gear]').click()
      await page.locator('[data-settings-tab="appearance"]').click()
      await page.locator(`[data-theme-id="${id}"]`).click()
      await expect.poll(async () => (await shellState(page)).theme).toBe(id)
      await page.keyboard.press('Escape')
      await expect(page.locator('.popup')).toHaveCount(0)
      await page.locator('.doc-surface').first().waitFor()

      expect(await sidewaysScrollers(page), `${id} at ${scale}: sideways scrolling`).toEqual([])
      expect(await crowded(page), `${id} at ${scale}: the bars`).toEqual([])
      const texts = await shellText(page)
      expect(texts.length, `${id} at ${scale}: pieces of shell text checked`).toBeGreaterThan(40)
      const low = texts.filter((t) => contrast(t.fg, t.bg) < 4.5)
      expect(
        [...new Set(low.map((t) => `${t.where} ${contrast(t.fg, t.bg).toFixed(2)}:1 fg=${t.fg.map(Math.round)} bg=${t.bg.map(Math.round)}`))],
        `${id} at ${scale}: shell text under 4.5:1`
      ).toEqual([])

      // The document's page does not take the theme: its colours are the style's, whatever the shell wears.
      const colours = await pageColours(page)
      if (!first) first = colours
      else expect(colours, `${id} at ${scale}: the document page colours`).toEqual(first)

      await page.screenshot({ path: join(SCALING_DIR, `write-${id}-${scale}x.png`) })
    }
    expect(Object.values(first!).filter((v) => v === 'none')).toEqual([])
  })
}

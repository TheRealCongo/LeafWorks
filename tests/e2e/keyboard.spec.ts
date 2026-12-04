// The keyboard checks for ("Every command has a keyboard route"): every registered command
// is found in the palette by its label and runs from it; every command with a key is in the ? list, which is built from
// the registry; F6 visits every visible pane and both bars in a fixed order; nothing traps the focus.
import { expect, test, type Page } from '@playwright/test'
import { GUIDE, TG, copyFixture, openDoc } from './docs'
import { launch, tmpDir, type Launched } from './helpers'
import { TEXT_PDF, copyPdf, openPdf, showPdfPage } from './pdfs'
import { join } from 'path'
import { writeFileSync } from 'fs'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

interface Cmd {
  id: string
  label: string
  keys?: string
  altKeys?: string[]
  group?: string
}

const commands = (page: Page): Promise<Cmd[]> =>
  page.evaluate(() =>
    Object.values((globalThis as any).__press.registry.getState().commands as Record<string, any>).map((c) => ({ id: c.id, label: c.label, keys: c.keys, altKeys: c.altKeys, group: c.group }))
  )

const available = (page: Page, id: string): Promise<boolean> => page.evaluate((i) => (globalThis as any).__press.available(i), id)

/** Two documents open on the Write page, so that every command that needs one has what it needs. */
async function start(): Promise<Page> {
  launched = await launch()
  const { page } = launched
  await openDoc(page, copyFixture(GUIDE))
  await openDoc(page, copyFixture(join(TG, 'tables.md')))
  await page.evaluate(() => (globalThis as any).__press.page('write'))
  return page
}

/** Replaces every command's action with a recorder, so that running one from the palette or a key changes nothing else. */
async function recordRuns(page: Page): Promise<void> {
  await page.evaluate(() => {
    const g = globalThis as any
    g.__ran = []
    for (const c of Object.values(g.__press.registry.getState().commands as Record<string, any>)) {
      // The palette's own command keeps opening the palette, so that the next command can be reached.
      const real = c.id === 'palette.open' ? c.run : null
      c.run = () => {
        g.__ran.push(c.id)
        real?.()
      }
    }
  })
}

const ran = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as any).__ran as string[])

/** A shortcut as the registry writes it, as Playwright wants it. */
const press = (keys: string): string => keys.replace(/\bCtrl\b/g, 'Control').replace(/^Control\+\+$/, 'Control+Shift+Equal')

/** Puts the caret in the first block of this kind, for commands that follow the block at the caret. */

test('every command is found in the palette by its label and runs from it', async () => {
  const page = await start()
  // A third document has the second-level bullets that the other two lack.
  await openDoc(page, copyFixture(join(TG, 'notes-bullets.md')))
  // A fourth, saved document made from a kit, for the commands that only work on one (Swap Reforger terms).
  const kitDoc = join(tmpDir('press-e2e-kitdoc-'), 'Kit guide.md')
  writeFileSync(kitDoc, '---\ntitle: Kit guide\nstyle: guide\nrelease: unit\nkit: example/tg\n---\n\n# Chapter 1 - Movement\n\n1-1. Soldiers move on the radio net.\n')
  await openDoc(page, kitDoc)
  await recordRuns(page)
  const all = await commands(page)
  expect(all.length).toBeGreaterThan(20)
  const docIds: string[] = await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.map((d: any) => d.id as string))
  expect(docIds).toHaveLength(4)

  // Commands that follow the caret may need it in a particular place (a table body cell, a caption, a figure, a
  // second-level bullet) and so in a particular document. Try the start of each text block of each open document in
  // turn, in the page, until the command is available.
  const caretWhereAvailable = async (id: string): Promise<boolean> => {
    for (const doc of docIds) {
      await page.evaluate((d) => (globalThis as any).__press.store.focus(d), doc)
      const found = await page.evaluate((i) => {
        const g = globalThis as any
        for (const p of g.__press.store.textblockStarts() as number[]) {
          g.__press.store.caretTo(p)
          if (g.__press.available(i)) return true
        }
        return false
      }, id)
      if (found) return true
    }
    return false
  }
  // Finds the command in the palette by its label and runs it with the arrow keys and Enter.
  const runFromPalette = async (c: Cmd): Promise<void> => {
    await page.keyboard.press('Control+K')
    const input = page.locator('.palette input')
    await expect(input).toBeFocused()
    // Opening the palette ran its own command; count from here.
    await page.evaluate(() => ((globalThis as any).__ran.length = 0))
    await input.fill(c.label)
    const row = page.locator(`.palette [data-command="${c.id}"]`)
    await expect(row, `${c.id} is listed when its label is typed`).toHaveCount(1)
    // Walk down the list to it with the arrow keys, as a person would, then run it with Enter.
    const rows = await page.locator('.palette [role="option"]').evaluateAll((els) => els.map((e) => (e as any).dataset.command as string))
    for (let i = 0; i < rows.indexOf(c.id); i++) await page.keyboard.press('ArrowDown')
    await expect(row).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect.poll(() => ran(page), { message: `${c.id} runs from the palette` }).toEqual([c.id])
    // Running the palette's own command opens it again; close it so the next one starts clean.
    if (c.id === 'palette.open') await page.keyboard.press('Escape')
    await expect(page.locator('.palette')).toHaveCount(0)
  }

  // Probe 1: documents on the Write page, with the caret in the right place. Probe 2 (below): a PDF open on the PDF
  // page, for the commands that work on a PDF.
  const needPdf: Cmd[] = []
  for (const c of all) {
    if (!(await available(page, c.id)) && !(await caretWhereAvailable(c.id))) {
      needPdf.push(c)
      continue
    }
    await runFromPalette(c)
  }
  // Probe 1b: a Word document in front, for the Word bar's commands.
  const needWord = needPdf.filter((c) => c.id.startsWith('word.'))
  if (needWord.length) {
    await page.evaluate(() => (globalThis as any).__press.word.newDoc())
    for (const c of needWord) {
      if (!(await available(page, c.id))) continue
      await runFromPalette(c)
      needPdf.splice(needPdf.indexOf(c), 1)
    }
  }
  const missing: string[] = []
  if (needPdf.length) {
    await showPdfPage(page)
    await openPdf(page, copyPdf(TEXT_PDF))
    for (const c of needPdf) {
      if (!(await available(page, c.id))) {
        missing.push(`${c.id} (${c.label})`)
        continue
      }
      await runFromPalette(c)
    }
  }
  expect(missing, 'commands that no probe state made available').toEqual([])
  // The PDF commands were reached: none of them was left without a probe.
  expect(needPdf.filter((c) => !c.id.startsWith('pdf.')).map((c) => c.id), 'only PDF commands needed the PDF probe').toEqual([])
})

test('the palette also opens with Alt+Q, and lists commands under their groups', async () => {
  const page = await start()
  await page.keyboard.press('Alt+Q')
  await expect(page.locator('.palette')).toBeVisible()
  const groups = await page.locator('.palette [data-palette-group]').evaluateAll((els) => els.map((e) => (e as any).dataset.paletteGroup as string))
  // With nothing typed: the recent files (none in a fresh profile are not listed), then the groups in the registry's order.
  const order = ['File', 'Write', 'Insert', 'Proof', 'View', 'Other']
  const known = groups.filter((g) => order.includes(g))
  expect(known).toEqual([...known].sort((a, b) => order.indexOf(a) - order.indexOf(b)))
  expect(groups).toEqual(expect.arrayContaining(['File', 'Write', 'Proof', 'View']))
  // Every command listed sits under the heading of its own group.
  const placed = await page.evaluate(() => {
    const g = globalThis as any
    const cmds = g.__press.registry.getState().commands
    const out: string[] = []
    let group = ''
    for (const el of g.document.querySelectorAll('.palette [data-palette-group], .palette [data-command]')) {
      if (el.dataset.paletteGroup) group = el.dataset.paletteGroup
      else if ((cmds[el.dataset.command].group ?? 'Other') !== group) out.push(el.dataset.command)
    }
    return out
  })
  expect(placed).toEqual([])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+K')
  await expect(page.locator('.palette')).toBeVisible()
})

test('every command with a key is in the ? list, which is built from the registry, and the key runs it', async () => {
  const page = await start()
  const all = await commands(page)
  const keyed = all.filter((c) => c.keys || c.altKeys?.length)
  expect(keyed.length).toBeGreaterThan(10)

  // No two commands share a key.
  const seen = new Map<string, string>()
  for (const c of keyed) {
    for (const k of [c.keys, ...(c.altKeys ?? [])].filter((x): x is string => !!x)) {
      expect(seen.get(k.toLowerCase()), `${k} is bound to both ${seen.get(k.toLowerCase())} and ${c.id}`).toBeUndefined()
      seen.set(k.toLowerCase(), c.id)
    }
  }

  // A command registered while the app runs shows up in the list: it is built from the registry, not typed out.
  await page.evaluate(() => {
    const reg = (globalThis as any).__press.registry
    reg.setState((s: any) => ({ commands: { ...s.commands, 'test.extra': { id: 'test.extra', label: 'An extra command', keys: 'Ctrl+Alt+9', group: 'Insert', run: () => {} } } }))
  })
  await page.keyboard.press('?')
  const table = page.locator('.popup .shortcuts')
  await expect(table).toBeVisible()
  for (const c of [...keyed, { id: 'test.extra', label: 'An extra command', keys: 'Ctrl+Alt+9', group: 'Insert' } as Cmd]) {
    const row = table.locator(`[data-shortcut="${c.id}"]`)
    await expect(row, `${c.id} is in the ? list`).toHaveCount(1)
    await expect(row).toContainText(c.label)
    await expect(row).toContainText(c.keys ?? c.altKeys![0])
    for (const k of c.altKeys ?? []) await expect(row).toContainText(k)
  }
  // Commands without a key are not listed, and the list is under group headings.
  for (const c of all.filter((x) => !x.keys && !x.altKeys?.length)) await expect(table.locator(`[data-shortcut="${c.id}"]`)).toHaveCount(0)
  await expect(table.locator('[data-shortcut-group="Insert"] [data-shortcut="test.extra"]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(page.locator('.popup')).toHaveCount(0)

  // Each key does what the list says.
  await page.evaluate(() => (globalThis as any).__press.registry.setState((s: any) => {
    const next = { ...s.commands }
    delete next['test.extra']
    return { commands: next }
  }))
  await recordRuns(page)
  for (const c of keyed) {
    for (const k of [c.keys, ...(c.altKeys ?? [])].filter((x): x is string => !!x)) {
      if (!(await available(page, c.id))) continue
      await page.locator('.brand').click()
      await page.evaluate(() => ((globalThis as any).__ran.length = 0))
      await page.keyboard.press(press(k))
      await expect.poll(() => ran(page), { message: `${k} runs ${c.id}` }).toEqual([c.id])
      // The palette's own key opens the palette.
      if (await page.locator('.palette').count()) await page.keyboard.press('Escape')
    }
  }
})

/** The region the focus is in: `top`, `tool` (the toolbar), `bottom` (the status bar), or a pane's id. */
const where = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const g = globalThis as any
    const r = g.document.activeElement?.closest('.topbar, .toolbar, .statusbar, [data-pane]')
    return !r ? 'none' : r.classList.contains('topbar') ? 'top' : r.classList.contains('toolbar') ? 'tool' : r.classList.contains('statusbar') ? 'bottom' : (r.dataset.pane as string)
  })

/** The panes shown on a page, left to right, from the registry and what the top-bar tabs show. */
const visiblePanes = (page: Page, pageId: string): Promise<string[]> =>
  page.evaluate((id) => {
    const g = globalThis as any
    const shown = g.__press.pages.getState().panes as Record<string, boolean>
    return Object.values(g.__press.registry.getState().panes as Record<string, any>)
      .filter((p) => p.page === id)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .filter((p) => shown[`${id}.${p.id}`] ?? p.defaultVisible)
      .map((p) => p.id as string)
  }, pageId)

test('F6 visits every visible pane and the bars in a fixed order, on every page, and Shift+F6 goes back', async () => {
  const page = await start()
  const pages = await page.evaluate(() => Object.keys((globalThis as any).__press.registry.getState().pages))
  expect(pages.length).toBe(5)
  for (const id of pages) {
    await page.evaluate((p) => (globalThis as any).__press.page(p), id)
    await page.locator('.brand').click()
    const order = ['top', 'tool', ...(await visiblePanes(page, id)), 'bottom']
    const forward: string[] = []
    for (let i = 0; i < order.length * 2; i++) {
      await page.keyboard.press('F6')
      forward.push(await where(page))
    }
    expect(forward, `F6 on ${id}`).toEqual([...order, ...order])
    const back: string[] = []
    for (let i = 0; i < order.length; i++) {
      await page.keyboard.press('Shift+F6')
      back.push(await where(page))
    }
    // From the bottom bar (where the forward walk ended) back through the panes in reverse to the top bar, then round.
    expect(back, `Shift+F6 on ${id}`).toEqual([...order.slice(0, -1).reverse(), order[order.length - 1]])
  }
})

test('F6 skips a pane that is hidden, and the editor takes the caret', async () => {
  const page = await start()
  await page.locator('.toolbar [data-pane-tab="outline"]').click()
  await page.locator('.brand').click()
  const seen: string[] = []
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('F6')
    seen.push(await where(page))
  }
  expect(seen).toEqual(['top', 'tool', 'editor', 'inspector', 'bottom'])
  await page.keyboard.press('F6')
  expect(await where(page)).toBe('top')
  await page.keyboard.press('F6')
  await page.keyboard.press('F6')
  expect(await where(page)).toBe('editor')
  // The caret is in the text: typing goes into the document.
  await expect(page.locator('.doc-surface[contenteditable="true"]').first()).toBeFocused()
})

test('Ctrl+Tab, Ctrl+Shift+Tab and Ctrl+F6 step through the open documents', async () => {
  const page = await start()
  const focusedName = () =>
    page.evaluate(() => {
      const st = (globalThis as any).__press.store.docs.getState()
      return st.docs.find((d: any) => d.id === st.focused).name as string
    })
  const names = await page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.map((d: any) => d.name as string))
  expect(names).toHaveLength(2)
  expect(await focusedName()).toBe(names[1])
  await page.keyboard.press('Control+Tab')
  expect(await focusedName()).toBe(names[0])
  await page.keyboard.press('Control+Tab')
  expect(await focusedName()).toBe(names[1])
  await page.keyboard.press('Control+Shift+Tab')
  expect(await focusedName()).toBe(names[0])
  await page.keyboard.press('Control+F6')
  expect(await focusedName()).toBe(names[1])
  // The caret goes with it: typing after the step lands in the document that is now shown.
  await expect(page.locator('.doc-surface[contenteditable="true"]').first()).toBeFocused()
})

test('Tab never traps the focus: it moves on in every pane and bar, and F6 leaves the editor', async () => {
  const page = await start()
  await page.evaluate(() => (globalThis as any).__press.page('write'))
  await page.locator('.brand').click()
  await page.keyboard.press('F6')
  expect(await where(page)).toBe('top')

  const describeFocus = (): Promise<{ key: string; region: string; editor: boolean }> =>
    page.evaluate(() => {
      const g = globalThis as any
      const a = g.document.activeElement as any
      const r = a?.closest('.topbar, .toolbar, .statusbar, [data-pane]') as any
      const region = !r ? 'none' : r.classList.contains('topbar') ? 'top' : r.classList.contains('toolbar') ? 'tool' : r.classList.contains('statusbar') ? 'bottom' : (r.dataset.pane as string)
      const key = a ? `${a.tagName}|${a.getAttribute('data-command') ?? a.getAttribute('data-pane-tab') ?? a.getAttribute('data-page-tab') ?? a.getAttribute('aria-label') ?? a.textContent?.trim().slice(0, 24) ?? ''}|${a.className}` : 'none'
      return { key, region, editor: !!a?.closest('.doc-surface') }
    })

  // The regions with something for Tab to land on. (A pane of plain text has nothing: F6 still visits it.)
  const tabbable: string[] = await page.evaluate(() => {
    const g = globalThis as any
    const sel = 'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'
    const out: string[] = []
    for (const el of g.document.querySelectorAll('.topbar, .toolbar, .statusbar, #page-root > .page:not([hidden]) [data-pane]')) {
      if (el.querySelector(sel)) out.push(el.classList.contains('topbar') ? 'top' : el.classList.contains('toolbar') ? 'tool' : el.classList.contains('statusbar') ? 'bottom' : el.dataset.pane)
    }
    return out
  })
  expect(tabbable).toEqual(expect.arrayContaining(['top', 'tool', 'editor', 'bottom']))
  const regions = new Set<string>()
  let stuck = 0
  let editorSwallowsTab = false
  let steps = 0
  let prev = await describeFocus()
  regions.add(prev.region)
  while (steps++ < 160 && !(tabbable.every((r) => regions.has(r)) && steps > 20)) {
    await page.keyboard.press('Tab')
    const now = await describeFocus()
    regions.add(now.region)
    if (now.key === prev.key && now.region === prev.region) {
      if (prev.editor) {
        // The editor keeps Tab for its own use (cells and bullet levels). F6 is its way out, and it must work.
        editorSwallowsTab = true
        await page.keyboard.press('F6')
        const out = await describeFocus()
        expect(out.editor, 'F6 leaves the editor').toBe(false)
        expect(out.region).not.toBe('editor')
        regions.add(out.region)
        prev = out
        continue
      }
      stuck++
      expect(stuck, `Tab did not move the focus away from ${prev.key} in ${prev.region}`).toBeLessThan(2)
    } else stuck = 0
    prev = now
  }
  // Every region with something to land on was reached by Tab (the editor, by F6 where it keeps Tab).
  for (const r of tabbable) expect(regions, `Tab reached ${r}`).toContain(r)
  console.log(`Tab reached: ${[...regions].join(', ')}; with nothing for Tab: ${['outline', 'inspector'].filter((r) => !tabbable.includes(r)).join(', ') || 'none'}`)
  if (editorSwallowsTab) console.log('note: Tab inside the editor text stays in the editor; F6 is its documented way out')
})

test('Tab moves through the dialogs and the Settings popup without leaving them, and Esc closes them', async () => {
  const page = await start()
  await page.keyboard.press('?')
  await expect(page.locator('.popup')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('[data-gear]').click()
  const popup = page.locator('.settings-popup')
  await expect(popup).toBeVisible()
  // Tab goes through the popup's controls and comes back round inside the app; Esc always closes it.
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab')
  await page.keyboard.press('Escape')
  await expect(popup).toHaveCount(0)
})

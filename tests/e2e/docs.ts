// Documents for end-to-end tests: copy a fixture to a fresh folder, open it in Press, read the editor's state.
import { cpSync, mkdirSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { Page } from '@playwright/test'
import { tmpDir } from './helpers'

export const ROOT = join(__dirname, '../..')
export const GUIDE = join(ROOT, 'tests/fixtures/studio-guide/ClipWorks User Guide.md')
export const TG = join(ROOT, 'tests/fixtures/tg')

/** Copies a fixture (and its figures folder, when it has one) into a new temp folder. Returns the copy's path. */
export function copyFixture(src: string): string {
  const dir = tmpDir('press-e2e-doc-')
  const to = join(dir, basename(src))
  cpSync(src, to)
  const figures = join(dirname(src), 'figures')
  try {
    mkdirSync(join(dir, 'figures'))
    cpSync(figures, join(dir, 'figures'), { recursive: true })
  } catch {
    // No figures folder.
  }
  return to
}

const store = (page: Page) => page.evaluate.bind(page)

/** Opens a document through window.__press.open and waits until its editor is drawn. */
export async function openDoc(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => (globalThis as any).__press.open(p), path)
  await page.locator('.doc-surface').first().waitFor()
}

/** The focused document's current text (what Save would write). */
export function docText(page: Page): Promise<string | null> {
  return store(page)(() => (globalThis as any).__press.store.text())
}

export function docInfo(page: Page): Promise<{ name: string; dirty: boolean; banner: unknown } | null> {
  return page.evaluate(() => {
    const s = (globalThis as any).__press.store
    const st = s.docs.getState()
    const d = st.docs.find((x: any) => x.id === st.focused)
    return d ? { name: d.name, dirty: d.dirty, banner: d.banner } : null
  })
}

/** Puts the cursor at the end of the block with this label and focuses the editor. */
export async function cursorAtEnd(page: Page, label: string): Promise<void> {
  const ok = await page.evaluate((l) => (globalThis as any).__press.store.cursorAtEnd(l), label)
  if (!ok) throw new Error(`No block labelled ${label}`)
}

/** Selects the first `words` inside the block with this label, as dragging over them would. */
export async function selectWords(page: Page, label: string, words: string): Promise<void> {
  const ok = await page.evaluate(([l, w]) => (globalThis as any).__press.store.selectWords(l, w), [label, words] as const)
  if (!ok) throw new Error(`"${words}" is not in block ${label}`)
}

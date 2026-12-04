// @vitest-environment jsdom
// What the shared tooltip says for a command button (tipFor): the registered label and shortcut, the editor's own
// shortcut when the command has none registered (data-keys), what it does (data-what), and why it is disabled (data-why).
import { afterEach, describe, expect, it } from 'vitest'
import { tipFor } from '@renderer/ui/Tooltips'
import { registerCommand } from '@renderer/ui/registry'

const removers: (() => void)[] = []
afterEach(() => {
  while (removers.length) removers.pop()!()
})

function button(attrs: Record<string, string>): HTMLElement {
  const el = document.createElement('button')
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}

describe('tipFor', () => {
  it('names the command and its registered shortcut; data-keys does not replace a registered one', () => {
    removers.push(registerCommand({ id: 'test.pagebreak', label: 'Insert page break', keys: 'Ctrl+Shift+Enter', run: () => {} }))
    const tip = tipFor(button({ 'data-command': 'test.pagebreak', 'data-keys': 'Other' }))
    expect(tip).toEqual({ label: 'Insert page break', keys: 'Ctrl+Shift+Enter', what: '', why: '' })
  })

  it("shows the editor's own shortcut and what the command does", () => {
    removers.push(registerCommand({ id: 'test.bold', label: 'Bold', run: () => {} }))
    const tip = tipFor(button({ 'data-command': 'test.bold', 'data-keys': 'Ctrl+B', 'data-what': 'Makes the selected words bold.' }))
    expect(tip).toEqual({ label: 'Bold', keys: 'Ctrl+B', what: 'Makes the selected words bold.', why: '' })
  })

  it('says why a disabled button can not run, from the button first', () => {
    removers.push(registerCommand({ id: 'test.numbered', label: 'Numbered paragraph', why: 'Open a document first.', run: () => {} }))
    const el = button({ 'data-command': 'test.numbered', 'aria-disabled': 'true', 'data-why': 'Numbered paragraphs go inside a chapter or appendix.' })
    expect(tipFor(el).why).toBe('Numbered paragraphs go inside a chapter or appendix.')
    el.removeAttribute('data-why')
    expect(tipFor(el).why).toBe('Open a document first.')
  })
})

import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, sep } from 'path'
import { describe, expect, it } from 'vitest'

/**
 * Every dialog comes from ui/dialogs.tsx (Modal, promptText, confirmDialog, chooseDialog), so that Esc cancels, Enter
 * runs the main action and the buttons read the same everywhere.
 * This scans the renderer's source for the browser's own dialogs and for modals built anywhere else.
 */
const RENDERER = join(__dirname, '../../../src/renderer')
const DIALOGS = join('ui', 'dialogs.tsx')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.(ts|tsx)$/.test(name) ? [p] : []
  })
}

/** The code without comments, so that a sentence about window.alert is not read as a call. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1')
}

const FORBIDDEN: [string, RegExp][] = [
  ['window.alert', /\bwindow\s*\.\s*alert\s*\(/],
  ['window.confirm', /\bwindow\s*\.\s*confirm\s*\(/],
  ['window.prompt', /\bwindow\s*\.\s*prompt\s*\(/],
  ['alert()', /(^|[^\w.$])alert\s*\(/],
  ['confirm()', /(^|[^\w.$])confirm\s*\(/],
  ['prompt()', /(^|[^\w.$])prompt\s*\(/],
  ['an aria-modal element', /aria-modal/],
  ['a role="dialog" element', /role\s*=\s*["']dialog["']/],
  ['a role="alertdialog" element', /role\s*=\s*["']alertdialog["']/],
  ['a popup scrim', /popup-scrim/],
  ['a <dialog> element', /<dialog[\s>]/],
  ['showModal()', /\.showModal\s*\(/]
]

describe('dialogs', () => {
  const files = sources(RENDERER)

  it('finds the renderer source', () => {
    expect(files.length).toBeGreaterThan(20)
    expect(files.some((f) => f.endsWith(DIALOGS))).toBe(true)
  })

  it('uses no window.alert, confirm or prompt, and makes no modal outside ui/dialogs.tsx', () => {
    const found: string[] = []
    for (const f of files) {
      if (f.endsWith(DIALOGS)) continue
      const c = code(readFileSync(f, 'utf8'))
      for (const [what, re] of FORBIDDEN) if (re.test(c)) found.push(`${relative(RENDERER, f).split(sep).join('/')}: ${what}`)
    }
    expect(found, 'Use Modal, promptText, confirmDialog or chooseDialog from ui/dialogs.tsx').toEqual([])
  })

  it('catches what it is meant to catch', () => {
    const bad = ['window.alert("x")', 'if (confirm("x")) go()', 'const n = prompt("x")', '<div role="dialog" aria-modal="true">', '<div className="popup-scrim">']
    for (const src of bad) expect(FORBIDDEN.some(([, re]) => re.test(code(src))), src).toBe(true)
    const fine = ['// window.alert is not used', 'await confirmDialog({ title })', 'promptText("a", "b")', 'const m = new Modal()']
    for (const src of fine) expect(FORBIDDEN.some(([, re]) => re.test(code(src))), src).toBe(false)
  })
})

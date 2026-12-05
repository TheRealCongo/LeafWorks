// The welcome tour (WELCOME.md) names only controls that exist where it says they are (B47): the Word bar has no
// comment control; Add a comment is a button in the Editor pane's header, and Ctrl+Alt+M.
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../..')
const welcome = readFileSync(join(ROOT, 'WELCOME.md'), 'utf8')
const wordPage = /## Word documents too\s+([\s\S]*?)(?=\n## |$)/.exec(welcome)?.[1] ?? ''

describe('the welcome tour on Word documents', () => {
  it('lists only what the Word bar has, and says where Add a comment is', () => {
    expect(wordPage.length).toBeGreaterThan(40)
    expect(wordPage.replace(/\s+/g, ' ')).not.toMatch(/Word bar[^.]*comments/)
    expect(wordPage).toMatch(/Add a comment/)
    expect(wordPage).toMatch(/Ctrl\+Alt\+M/)
    const pane = readFileSync(join(ROOT, 'src/renderer/pages/write/EditorPane.tsx'), 'utf8')
    expect(pane).toContain('aria-label="Add a comment"')
    expect(pane).toContain('Ctrl+Alt+M')
  })
})

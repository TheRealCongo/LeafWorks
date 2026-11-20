import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { boldParts, compareVersions, noteBlocks, notesSince, openingScreen, parseChangelog, parseWelcome } from '../../src/shared/changelog'
import { version } from '../../package.json'

const ROOT = join(__dirname, '../..')

const TEXT = `# Changelog

## 0.10.0

Ten.

## 0.9.1

- Fix one
  wrapped
- Fix two

## [0.9.0] - 2026-01-01

### Added

Nine.
`

describe('the changelog reader', () => {
  it('compares versions as numbers', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1)
    expect(compareVersions('1.0', '1.0.0')).toBe(0)
    expect(compareVersions('0.2.0', '0.3.0')).toBe(-1)
  })

  it('reads sections, newest first, with CRLF too', () => {
    expect(parseChangelog(TEXT).map((e) => e.version)).toEqual(['0.10.0', '0.9.1', '0.9.0'])
    expect(parseChangelog(TEXT.replace(/\n/g, '\r\n'))[1].body).toBe('- Fix one\n  wrapped\n- Fix two')
  })

  it('never shows the note for whoever writes the changelog', () => {
    const e = parseChangelog(`<!--\nWrite plain words.\n## 9.9.9 is not a section\n-->\n${TEXT.replace('Ten.', 'Ten. <!-- not for members -->')}`)
    expect(e.map((x) => x.version)).toEqual(['0.10.0', '0.9.1', '0.9.0'])
    expect(e[0].body).toBe('Ten.')
  })

  it('shows every version since the last one seen, up to this one', () => {
    const e = parseChangelog(TEXT)
    expect(notesSince(e, '0.9.0', '0.10.0').map((x) => x.version)).toEqual(['0.10.0', '0.9.1'])
    expect(notesSince(e, null, '0.10.0').map((x) => x.version)).toEqual(['0.10.0'])
    // Running a build older than the newest notes does not show notes from the future.
    expect(notesSince(e, '0.9.0', '0.9.1').map((x) => x.version)).toEqual(['0.9.1'])
    // Seen already: this version's notes, for the palette.
    expect(notesSince(e, '0.10.0', '0.10.0').map((x) => x.version)).toEqual(['0.10.0'])
  })

  it('leaves out a section with no text', () => {
    const e = parseChangelog('# Changelog\n\n## 0.2.0\n\n## 0.1.0\n\n- First.\n')
    expect(notesSince(e, null, '0.2.0').map((x) => x.version)).toEqual(['0.1.0'])
    expect(notesSince(parseChangelog('# Changelog\n\n## 0.1.0\n'), null, '0.1.0')).toEqual([])
  })
})

describe('what the window opens with', () => {
  it('a new profile gets the first run, which starts with the tour, never the changelog', () => {
    expect(openingScreen('', '0.1.0')).toBe('first-run')
  })

  it("an update shows What's new once; the same version, or an older build, shows nothing", () => {
    expect(openingScreen('0.1.0', '0.2.0')).toBe('notes')
    expect(openingScreen('0.9.0', '0.10.0')).toBe('notes')
    expect(openingScreen('0.2.0', '0.2.0')).toBeNull()
    expect(openingScreen('0.3.0', '0.2.0')).toBeNull()
  })
})

describe('the welcome tour reader', () => {
  const TOUR = `<!-- note -->
# Welcome to LeafWorks

Ignored intro.

## One

First **page**.

## Two

- a
- b
`

  it('takes each "## " section as a page, in order, and ignores the title and notes', () => {
    expect(parseWelcome(TOUR)).toEqual([
      { heading: 'One', body: 'First **page**.' },
      { heading: 'Two', body: '- a\n- b' }
    ])
  })

  it('turns text into paragraphs and lists', () => {
    expect(noteBlocks('One two\nthree.\n\n- a\n  wrapped\n- b\n\n### Sub\n\nEnd.')).toEqual([
      { kind: 'p', text: 'One two three.' },
      { kind: 'ul', items: ['a wrapped', 'b'] },
      { kind: 'h', text: 'Sub' },
      { kind: 'p', text: 'End.' }
    ])
  })

  it('splits **bold** marks', () => {
    expect(boldParts('Press **Ctrl+K** now')).toEqual([
      { text: 'Press ', bold: false },
      { text: 'Ctrl+K', bold: true },
      { text: ' now', bold: false }
    ])
    expect(boldParts('plain')).toEqual([{ text: 'plain', bold: false }])
  })
})

describe("this version's CHANGELOG.md and WELCOME.md", () => {
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8')
  const welcome = readFileSync(join(ROOT, 'WELCOME.md'), 'utf8')

  it('has a section for the version in package.json, with text (the release workflow needs it)', () => {
    const entry = parseChangelog(changelog).find((e) => e.version === version)
    expect(entry, `CHANGELOG.md needs a "## ${version}" section`).toBeDefined()
    expect(entry!.body.length).toBeGreaterThan(100)
  })

  it('has a tour of a few short pages', () => {
    const steps = parseWelcome(welcome)
    expect(steps.length).toBeGreaterThanOrEqual(4)
    for (const s of steps) {
      expect(s.heading.length).toBeGreaterThan(3)
      expect(s.body.length).toBeGreaterThan(40)
      expect(s.body.length).toBeLessThan(600)
    }
  })

  it('is plain words: no file or folder names, no branches or commits', () => {
    for (const raw of [changelog, welcome]) {
      const text = raw.replace(/<!--[\s\S]*?-->/g, '')
      expect(text).not.toMatch(/\.(ts|tsx|mjs|cjs)\b|src\/|docs\/|branch|commit/i)
    }
  })

  it('says nothing about updating LeafWorks by itself: BaseWorks does that', () => {
    expect(welcome).toMatch(/BaseWorks keeps LeafWorks up to date/)
    expect(changelog.replace(/<!--[\s\S]*?-->/g, '')).not.toMatch(/check for updates|auto-?update|update settings/i)
  })
})

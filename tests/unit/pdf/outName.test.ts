import { describe, expect, it } from 'vitest'
import { outputPath, outputPaths } from '@shared/pdf/outName'

const existing = (...names: string[]) => (path: string): boolean => names.map((n) => n.toLowerCase()).includes(path.toLowerCase())

describe('outputPath', () => {
  it('adds (edited) beside the input', async () => {
    expect(await outputPath('C:\\Docs\\Report.pdf', existing())).toBe('C:\\Docs\\Report (edited).pdf')
    expect(await outputPath('/home/me/Report.pdf', existing())).toBe('/home/me/Report (edited).pdf')
    expect(await outputPath('Report.pdf', existing())).toBe('Report (edited).pdf')
    expect(await outputPath('Report.PDF', existing())).toBe('Report (edited).pdf')
  })

  it('never picks a name that exists, and counts up', async () => {
    const taken = existing('Report (edited).pdf', 'Report (edited 2).pdf')
    expect(await outputPath('Report.pdf', taken)).toBe('Report (edited 3).pdf')
  })

  it('compares names without regard to case, as Windows does', async () => {
    expect(await outputPath('C:\\D\\a.pdf', existing('c:\\d\\A (EDITED).PDF'))).toBe('C:\\D\\a (edited 2).pdf')
  })

  it('does not stack the suffix on a file it made earlier', async () => {
    expect(await outputPath('Report (edited).pdf', existing('Report (edited).pdf'))).toBe('Report (edited 2).pdf')
    expect(await outputPath('Report (edited 2).pdf', existing('Report (edited).pdf', 'Report (edited 2).pdf'))).toBe('Report (edited 3).pdf')
  })

  it('takes a label for other tools, and awaits an async exists', async () => {
    expect(await outputPath('a.pdf', async () => false, 'redacted')).toBe('a (redacted).pdf')
    expect(await outputPath('a (edited).pdf', async (p) => p === 'a (redacted).pdf', 'redacted')).toBe('a (redacted 2).pdf')
  })

  it('handles a name that is not .pdf and an empty stem', async () => {
    expect(await outputPath('notes', existing())).toBe('notes (edited).pdf')
    expect(await outputPath('.pdf', existing())).toBe('Untitled (edited).pdf')
  })

  it('never returns the input path itself', async () => {
    const input = 'C:\\Docs\\Report (edited).pdf'
    expect(await outputPath(input, existing())).not.toBe(input)
  })
})

describe('outputPaths', () => {
  it('gives each label its own name, even when the labels repeat', async () => {
    const names = await outputPaths('a/Report.pdf', ['pages 1-3', 'pages 4-9', 'pages 1-3'], existing('a/Report (pages 4-9).pdf'))
    expect(names).toEqual(['a/Report (pages 1-3).pdf', 'a/Report (pages 4-9 2).pdf', 'a/Report (pages 1-3 2).pdf'])
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(3)
  })
})

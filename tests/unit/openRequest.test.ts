import { describe, expect, it } from 'vitest'
import { parsePressLink, pressLink, routeFor } from '../../src/shared/openRequest'

describe('routeFor', () => {
  it('sends a file where its extension says, in any case', () => {
    expect(routeFor('C:\\Docs\\Guide.md')).toBe('write')
    expect(routeFor('C:\\Docs\\GUIDE.MD')).toBe('write')
    expect(routeFor('C:\\Docs\\Scan.pdf')).toBe('pdf')
    expect(routeFor('C:\\Docs\\Scan.PDF')).toBe('pdf')
    expect(routeFor('C:\\Docs\\Pack.leafworks')).toBe('package')
    expect(routeFor('C:\\Docs\\Old.press')).toBe('package')
    expect(routeFor('/home/me/notes.md')).toBe('write')
  })

  it('does not open other files, or names that only contain the extension', () => {
    expect(routeFor('C:\\Docs\\notes.txt')).toBeNull()
    expect(routeFor('C:\\Docs\\guide.md.exe')).toBeNull()
    expect(routeFor('C:\\Docs\\md')).toBeNull()
    expect(routeFor('')).toBeNull()
  })
})

describe('parsePressLink', () => {
  it('reads path and label', () => {
    expect(parsePressLink('leafworks://open?path=C%3A%5CDocs%5CGuide.md&at=1-5')).toEqual({ path: 'C:\\Docs\\Guide.md', at: '1-5' })
  })

  it('reads a path without a label', () => {
    expect(parsePressLink('leafworks://open?path=C%3A%2FDocs%2FGuide.md')).toEqual({ path: 'C:/Docs/Guide.md' })
    expect(parsePressLink('leafworks://open?path=C%3A%5CDocs%5CGuide.md&at=')).toEqual({ path: 'C:\\Docs\\Guide.md' })
  })

  it('reads spaces, other languages and labels with spaces', () => {
    const path = 'D:\\Мои документы\\Unit Docs\\Guide v2.md'
    expect(parsePressLink(pressLink(path, 'Table 2-1'))).toEqual({ path, at: 'Table 2-1' })
  })

  it('accepts capitals in the scheme and the action, and spaces around the link', () => {
    expect(parsePressLink('  LEAFWORKS://Open?path=C%3A%5Ca.pdf ')).toEqual({ path: 'C:\\a.pdf' })
  })

  it('refuses another scheme, another action, no path and an empty path', () => {
    expect(parsePressLink('https://open?path=C%3A%5Ca.md')).toBeNull()
    expect(parsePressLink('planboard://open?path=C%3A%5Ca.md')).toBeNull()
    expect(parsePressLink('leafworks://save?path=C%3A%5Ca.md')).toBeNull()
    expect(parsePressLink('leafworks://open')).toBeNull()
    expect(parsePressLink('leafworks://open?path=')).toBeNull()
    expect(parsePressLink('leafworks://open?at=1-5')).toBeNull()
    expect(parsePressLink('not a link')).toBeNull()
    expect(parsePressLink('')).toBeNull()
  })

  it('refuses a path that is not on a drive: relative, a network share, a file: address', () => {
    expect(parsePressLink('leafworks://open?path=docs%5Ca.md')).toBeNull()
    expect(parsePressLink('leafworks://open?path=..%5Ca.md')).toBeNull()
    expect(parsePressLink('leafworks://open?path=%5C%5Cserver%5Cshare%5Ca.md')).toBeNull()
    expect(parsePressLink('leafworks://open?path=%2F%2Fserver%2Fshare%2Fa.md')).toBeNull()
    expect(parsePressLink('leafworks://open?path=file%3A%2F%2F%2FC%3A%2Fa.md')).toBeNull()
  })

  it('takes a link to a path on a Windows drive only: a POSIX path is refused, so the link specs in tests/e2e need Windows', () => {
    expect(parsePressLink(pressLink('C:\\Docs\\a.md', '1-5'))).toEqual({ path: 'C:\\Docs\\a.md', at: '1-5' })
    expect(parsePressLink(pressLink('/tmp/press-e2e/a.md', '1-5'))).toBeNull()
  })

  it('refuses a file type LeafWorks does not open', () => {
    expect(parsePressLink('leafworks://open?path=C%3A%5Cwin%5Cnotepad.exe')).toBeNull()
    expect(parsePressLink('leafworks://open?path=C%3A%5Ca.txt')).toBeNull()
  })

  it('keeps a long label to 64 characters', () => {
    expect(parsePressLink(pressLink('C:\\a.md', 'x'.repeat(200)))?.at).toHaveLength(64)
  })
})

describe('pressLink', () => {
  it('writes a link that reads back', () => {
    expect(pressLink('C:\\Docs\\Guide.md', '1-5')).toBe('leafworks://open?path=C%3A%5CDocs%5CGuide.md&at=1-5')
    expect(pressLink('C:\\Docs\\Guide.md')).toBe('leafworks://open?path=C%3A%5CDocs%5CGuide.md')
  })
})

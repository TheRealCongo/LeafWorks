import { describe, expect, it } from 'vitest'
import { docUrl, parseDocUrl } from '@shared/docUrl'

describe('press-doc URLs', () => {
  it('round-trips a Windows document path and a relative figure path', () => {
    const doc = 'C:\\Users\\Me\\Docs\\ClipWorks User Guide.md'
    const url = docUrl(doc, 'figures/page media.png')
    expect(url.startsWith('press-doc://doc/')).toBe(true)
    expect(parseDocUrl(url)).toEqual({ docPath: doc, rel: 'figures/page media.png' })
  })

  it('accepts backslashes in the relative path and drops empty segments', () => {
    expect(parseDocUrl(docUrl('/d/a.md', 'figures\\\\x.png'))).toEqual({ docPath: '/d/a.md', rel: 'figures/x.png' })
  })

  it('keeps .. segments for main to refuse, and rejects other URLs', () => {
    expect(parseDocUrl(docUrl('/d/a.md', '../secret.txt'))?.rel).toBe('../secret.txt')
    expect(parseDocUrl('https://example.com/x.png')).toBeNull()
    expect(parseDocUrl('press-doc://doc/onlydoc')).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import {
  inlineEquals, inlineRoundTrips, normalizeInline, parseInline, parseInlineTracked, plainText, serializeInline
} from '@shared/tg/inline'
import { parseTg } from '@shared/tg/parse'
import { refFields } from '@shared/tg/refs'
import type { Inline } from '@shared/tg/model'
import { guideText } from '../helpers'

describe('parseInline', () => {
  it('keeps 2*3*4 literal', () => {
    expect(parseInline('2*3*4')).toEqual([{ text: '2*3*4' }])
  })

  it('reads **a** *b*', () => {
    expect(parseInline('**a** *b*')).toEqual([
      { text: 'a', marks: ['bold'] },
      { text: ' ' },
      { text: 'b', marks: ['italic'] }
    ])
  })

  it('reads a link inside bold, and bold inside a link', () => {
    expect(parseInline('**see [the site](https://example.com)**')).toEqual([
      { text: 'see ', marks: ['bold'] },
      { text: 'the site', marks: ['bold'], href: 'https://example.com' }
    ])
    expect(parseInline('[**bold link**](https://example.com)')).toEqual([
      { text: 'bold link', marks: ['bold'], href: 'https://example.com' }
    ])
  })

  it('takes only http and https links', () => {
    expect(parseInline('[a](ftp://x.com)')).toEqual([{ text: '[a](ftp://x.com)' }])
    expect(parseInline('[a](http://x.com)')).toEqual([{ text: 'a', href: 'http://x.com' }])
  })

  it('needs no word character or * beside an italic, and no space inside its ends', () => {
    expect(parseInline('a*b*c')).toEqual([{ text: 'a*b*c' }])
    expect(parseInline('* x*')).toEqual([{ text: '* x*' }])
    expect(parseInline('*x *')).toEqual([{ text: '*x *' }])
    expect(parseInline('(*x*)')).toEqual([{ text: '(' }, { text: 'x', marks: ['italic'] }, { text: ')' }])
    // Python's \w is Unicode: an accented letter blocks an italic too.
    expect(parseInline('é*x*')).toEqual([{ text: 'é*x*' }])
  })

  it('keeps everything else literal: underscores, backticks, HTML, ampersands', () => {
    const s = 'snake_case `code` <b>x</b> & _u_'
    expect(parseInline(s)).toEqual([{ text: s }])
  })

  it('returns no runs for empty text', () => {
    expect(parseInline('')).toEqual([])
  })

  it('tracks where each plain character came from', () => {
    const s = 'a **bc** [d](https://x.com)'
    const { runs, plainOffs } = parseInlineTracked(s)
    const plain = plainText(runs)
    expect(plain).toBe('a bc d')
    expect([...plain].map((_, k) => s[plainOffs[k]])).toEqual([...plain])
  })
})

describe('serializeInline', () => {
  it('writes each mark', () => {
    const i: Inline = [
      { text: 'a', marks: ['bold'] }, { text: ' ' }, { text: 'b', marks: ['italic'] }, { text: ' ' },
      { text: 'c', href: 'https://x.com' }, { text: ' ' }, { text: 'd', marks: ['bold', 'italic'] }
    ]
    expect(serializeInline(i)).toBe('**a** *b* [c](https://x.com) ***d***')
  })

  it('nests by the longest span, so text is written back as it was read', () => {
    for (const s of ['**see [the site](https://example.com)**', '[**a** b](https://x.com)', '***a** b*', '*a **b***', '**a *b***']) {
      expect(serializeInline(parseInline(s))).toBe(s)
    }
  })

  it('writes back every inline text of the guide exactly', () => {
    const doc = parseTg(guideText())
    let n = 0
    for (const b of doc.blocks) {
      for (const f of refFields(b)) {
        n++
        expect(inlineRoundTrips(f.text)).toBe(true)
      }
    }
    expect(n).toBeGreaterThan(700)
  })

  it('tells representable runs from ones TG cannot write', () => {
    expect(inlineRoundTrips([{ text: 'x' }, { text: 'y', marks: ['italic'] }])).toBe(false) // x*y* reads as text
    expect(inlineRoundTrips([{ text: 'a *b*' }])).toBe(false) // literal stars that would read as italic
    expect(inlineRoundTrips([{ text: 'x ' }, { text: 'y', marks: ['italic'] }])).toBe(true)
  })
})

describe('normalizeInline and helpers', () => {
  it('merges runs with the same style and drops empty ones', () => {
    expect(normalizeInline([{ text: 'a' }, { text: '' }, { text: 'b', marks: [] }, { text: 'c', marks: ['italic', 'bold'] }])).toEqual([
      { text: 'ab' },
      { text: 'c', marks: ['bold', 'italic'] }
    ])
  })

  it('compares inline text by content', () => {
    expect(inlineEquals([{ text: 'a' }, { text: 'b' }], [{ text: 'ab' }])).toBe(true)
    expect(inlineEquals([{ text: 'a', marks: ['bold'] }], [{ text: 'a' }])).toBe(false)
    expect(inlineEquals([{ text: 'a', href: 'https://x' }], [{ text: 'a', href: 'https://y' }])).toBe(false)
  })

  it('plainText drops the marks', () => {
    expect(plainText(parseInline('**P-1.** see *this* [link](https://x.com)'))).toBe('P-1. see this link')
  })
})

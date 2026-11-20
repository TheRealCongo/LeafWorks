import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_STYLE, PAPER_STYLE, OPORD } from '@shared/styles/manifest'
import { bannerText, cssString, footerContent, footerTitle, generatedCss } from '@shared/styles/sheets'

const guide = parseTg('---\ntitle: Plain Title\ncover_title: SAMPLE GUIDE | USER GUIDE\n---\n\n# Chapter 1 - One\n')
const paper = parseTg('---\ntitle: A "quoted" memo\n---\n\nText.\n')

describe('the generated sheet', () => {
  it('shows the cover title in the footer, with two spaces for each |', () => {
    expect(footerTitle(GUIDE_STYLE, guide)).toBe('SAMPLE GUIDE  USER GUIDE')
    expect(footerContent(GUIDE_STYLE, guide)).toBe('"SAMPLE GUIDE  USER GUIDE"')
  })

  it('fills {{page}} and {{pages}} with page counters, and escapes the text pieces', () => {
    const style = { ...PAPER_STYLE, footer: { text: '{{title}} - page {{page}} of {{pages}}' } }
    expect(footerContent(style, paper)).toBe('"A \\"quoted\\" memo - page " counter(page) " of " counter(pages)')
    expect(footerTitle(style, paper)).toBe('A "quoted" memo - page  of ')
    expect(footerContent({ ...PAPER_STYLE, footer: { text: '' } }, paper)).toBe('""')
  })

  it('leaves the footer off the cover only when the style has one', () => {
    expect(generatedCss(GUIDE_STYLE, guide)).toContain('@page :first { @bottom-left { content: none; } }')
    expect(generatedCss(PAPER_STYLE, paper)).not.toContain('@page :first')
    expect(generatedCss(GUIDE_STYLE, guide)).toContain('--c-amber: #d9892b;')
  })

  it('writes CSS strings safely', () => {
    expect(cssString('a\\b"c\r\nd')).toBe('"a\\\\b\\"c d"')
  })
})

describe('the banner', () => {
  const order = (banner: string): ReturnType<typeof parseTg> => parseTg(`---\ntitle: Order\ndate: 1 May 2026\n${banner}---\n\nText.\n`)

  it("is the front matter's banner key on one line, and empty without one", () => {
    expect(bannerText(order('banner:  Exercise  only \n'))).toBe('Exercise only')
    expect(bannerText(order('banner:\n'))).toBe('')
    expect(bannerText(order(''))).toBe('')
  })

  it('is written at the top and bottom centre of the page, and only when there is one', () => {
    const css = generatedCss(OPORD, order('banner: Exercise only\n'))
    expect(css).toContain('@top-center { content: "Exercise only"; }')
    expect(css).toContain('@bottom-center { content: "Exercise only"; }')
    expect(generatedCss(OPORD, order('banner:\n'))).not.toContain('-center')
    expect(generatedCss(OPORD, order(''))).not.toContain('-center')
  })

  it('escapes the text', () => {
    expect(generatedCss(OPORD, order('banner: A "quoted" line\n'))).toContain('content: "A \\"quoted\\" line";')
  })
})

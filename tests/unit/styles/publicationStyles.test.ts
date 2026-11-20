// The two publication styles (training-guide, memo): their manifests, the HTML they receive (the header element, the cover or
// first-page block, the signature), the generated sheet, and that every other style is left exactly as it was.
import { describe, expect, it } from 'vitest'
import { GUIDE_STYLE, PAPER_STYLE, BUILTIN_STYLES, OPORD, TRAINING_GUIDE_STYLE, MEMO_STYLE, validateStyle } from '@shared/styles/manifest'
import { generatedCss } from '@shared/styles/sheets'
import { GUIDE_WORDS } from '@shared/styles/wordLists'
import { preflightPdf, type PdfContent } from '@shared/preflight/pdf'
import { preflightSource } from '@shared/preflight/source'
import { PUBLICATION_DISCLAIMER, toHtml } from '@shared/tg/html'
import { parseTg } from '@shared/tg/parse'

const GUIDE = [
  '---',
  'title: 1st Example Company Test Training Guide',
  'unit: 1st Example Company',
  'style: training-guide',
  'release: unit',
  'date: 7 October 2026',
  'cover_title: TEST | TRAINING GUIDE',
  'cover_subtitle: Testing - Revision 1.0',
  'distribution_1: Distribution: Unit training use only. Adapted for the game from ATP 3-21.8,',
  'distribution_2: Infantry Platoon and Squad, and the EXCO standing procedures.',
  'authority: This publication is a test.',
  '---',
  '',
  '# Preface',
  '',
  'P-1. First.',
  '',
  '# Chapter 1 - Test',
  '',
  'Opening deck.',
  '',
  '## Section I - Basics',
  '',
  '1-1. A paragraph.',
  '',
  '# Appendix A - Notes',
  '',
  'A-1. A note.',
  ''
].join('\n')

const memo = (extra = ''): string =>
  [
    '---',
    'title: 1st Example Company Test Memorandum for Record',
    'unit: 1st Example Company',
    'style: memo',
    'release: unit',
    'date: 7 October 2026',
    'subject: 1st Example Company Test',
    'distribution_1: Distribution: Unit training use only. Informed by AR 25-50,',
    'distribution_2: Preparing and Managing Correspondence, and the EXCO standing procedures.',
    ...(extra ? [extra] : []),
    '---',
    '',
    '## 1. Purpose',
    '',
    'This memorandum establishes a test.',
    '',
    '## 2. Scope And Status',
    '',
    'This is an unofficial training publication.',
    '',
    '### 2.1 Detail',
    '',
    'More.',
    '',
    '# Appendix A - References and Source Chain',
    '<!-- header: References -->',
    '',
    '**A-1. Source.** The source.',
    ''
  ].join('\n')

describe('the publication styles', () => {
  it('are built in, after the three that shipped, and each is valid as it stands', () => {
    expect(BUILTIN_STYLES.map((s) => s.id)).toEqual(['guide', 'paper', 'opord', 'training-guide', 'memo'])
    expect(TRAINING_GUIDE_STYLE.name).toBe('Training Guide')
    expect(MEMO_STYLE.name).toBe('Memorandum')
    for (const s of [TRAINING_GUIDE_STYLE, MEMO_STYLE]) {
      const warnings: string[] = []
      expect(validateStyle(s, warnings)).toEqual(s)
      expect(warnings).toEqual([])
    }
  })

  it('are the only ones that set `publication`, and validateStyle keeps it only when it is one of the two', () => {
    expect(BUILTIN_STYLES.filter((s) => s.publication).map((s) => [s.id, s.publication])).toEqual([['training-guide', 'training-guide'], ['memo', 'memo']])
    expect(validateStyle({ publication: 'memo' }).publication).toBe('memo')
    expect(validateStyle({ publication: 'other' }).publication).toBeUndefined()
    expect('publication' in validateStyle({})).toBe(false)
  })

  it('hold the measured geometry: text block x 69.36 to 554.64 and 115.44 from the top (guide), x 69.36 to 542.64 (memo)', () => {
    expect(TRAINING_GUIDE_STYLE.page).toEqual({ size: 'letter', margin: { top: 115.44, right: 57.36, bottom: 56.4, left: 69.36 } })
    expect(612 - TRAINING_GUIDE_STYLE.page.margin.left - TRAINING_GUIDE_STYLE.page.margin.right).toBeCloseTo(485.28, 2)
    expect(TRAINING_GUIDE_STYLE.structure).toMatchObject({ cover: true, parts: 'required', numbering: 'tg', breaks: 'first-chapter-and-appendixes' })
    // The memo's margins are 64.8; its document is inset 4.56 on each side (print.css), so the text block is 69.36 to 542.64.
    expect(MEMO_STYLE.page.margin).toMatchObject({ left: 64.8, right: 64.8 })
    expect(MEMO_STYLE.structure).toMatchObject({ cover: false, parts: 'optional', numbering: 'tg', breaks: 'none' })
  })

  it('keep the unit word lists free of [Unclassified] (the header prints it) and otherwise as the guide lists are', () => {
    const patterns = (s: typeof TRAINING_GUIDE_STYLE, list: 'public' | 'unit'): string[] => s.words[list].map((r) => r.pattern)
    for (const s of [TRAINING_GUIDE_STYLE, MEMO_STYLE]) {
      expect(patterns(s, 'unit')).toEqual(GUIDE_WORDS.unit.map((r) => r.pattern).filter((p) => p !== '\\[Unclassified\\]'))
      expect(patterns(s, 'unit')).toContain('\\bTODO\\b')
      expect(patterns(s, 'public')).toContain('Distribution:')
      expect(patterns(s, 'public')).toContain('not an official Department of the Army publication')
    }
    expect(GUIDE_WORDS.unit.map((r) => r.pattern)).toContain('\\[Unclassified\\]')
    expect(GUIDE_STYLE.words).toBe(GUIDE_WORDS)
  })
})

describe('toHtml for training-guide', () => {
  const doc = parseTg(GUIDE)
  const html = toHtml(doc, TRAINING_GUIDE_STYLE)

  it('starts with the header element: [Unclassified], both distribution lines, then the fixed disclaimer', () => {
    expect(html).toContain('<article class="doc" data-style="training-guide" data-release="unit"><div class="pub-head">')
    const head = /<div class="pub-head">(.*?)<\/div><\/div>/.exec(html)![1]
    expect([...head.matchAll(/<div class="(pub-class|pub-dist)">(.*?)<\/div>/g)].map((m) => [m[1], m[2]])).toEqual([
      ['pub-class', '[Unclassified]'],
      ['pub-dist', 'Distribution: Unit training use only. Adapted for the game from ATP 3-21.8,'],
      ['pub-dist', 'Infantry Platoon and Squad, and the EXCO standing procedures.']
    ])
    expect(html).toContain(`<div class="pub-dist">${PUBLICATION_DISCLAIMER}</div>`)
  })

  it('has the cover: the unit from the front matter, the title lines, the subtitle, Content named by part, Authority and status', () => {
    const cover = /<header class="cover">([\s\S]*?)<\/header>/.exec(html)![1]
    expect(cover).toContain('<p class="cover-unit">1st Example Company</p>')
    expect(cover).toContain('<span class="line">TEST</span><span class="line">TRAINING GUIDE</span>')
    expect(cover).toContain('<p class="cover-subtitle">Testing - Revision 1.0</p>')
    expect([...cover.matchAll(/<a class="toc"[^>]*>(.*?)<\/a>/g)].map((m) => m[1])).toEqual(['Preface', 'Chapter 1', 'Appendix A'])
    expect(cover.indexOf('Content</h2>')).toBeLessThan(cover.indexOf('Authority and status</h2>'))
    expect(cover).toContain('<p class="authority">This publication is a test.</p>')
  })

  it('leaves the body markup as every style receives it', () => {
    expect(html).toContain('<h1 class="band band-part"><span class="part-id">Chapter 1</span> <span class="part-title">Test</span></h1>')
    expect(html).toContain('<h2 class="band" ')
  })

  it('writes no header element when a document has no distribution lines but the disclaimer still stands', () => {
    const bare = toHtml(parseTg(GUIDE.replace(/^distribution_[12]:.*\n/gm, '')), TRAINING_GUIDE_STYLE)
    expect([...bare.matchAll(/<div class="pub-dist">(.*?)<\/div>/g)].map((m) => m[1])).toEqual([PUBLICATION_DISCLAIMER])
  })

  it('escapes the distribution text', () => {
    const odd = toHtml(parseTg(GUIDE.replace('Infantry Platoon and Squad,', '<b>Infantry</b> & Squad,')), TRAINING_GUIDE_STYLE)
    expect(odd).toContain('&lt;b&gt;Infantry&lt;/b&gt; &amp; Squad')
  })
})

describe('toHtml for memo', () => {
  it('starts with the header element and has the first-page block: office symbol, date, MEMORANDUM FOR RECORD, SUBJECT, CONTENTS', () => {
    const html = toHtml(parseTg(memo()), MEMO_STYLE)
    expect(html.startsWith('<article class="doc" data-style="memo" data-release="unit"><div class="pub-head"><div class="pub-class">[Unclassified]</div>')).toBe(true)
    const front = /<header class="cover">([\s\S]*?)<\/header>/.exec(html)![1]
    expect(front).toContain('<span class="office-symbol"></span><span class="memo-date">7 October 2026</span>')
    expect(front).toContain('<p class="memo-for">MEMORANDUM FOR RECORD</p>')
    expect(front).toContain('<p class="memo-subject">SUBJECT: 1st Example Company Test</p>')
    expect(front).toContain('<p class="memo-contents-head">CONTENTS</p>')
    expect([...front.matchAll(/<a class="toc"[^>]*>(.*?)<\/a>/g)].map((m) => m[1])).toEqual(['1. Purpose', '2. Scope And Status', 'Appendix A - References and Source Chain'])
    expect(html).not.toContain('cover-unit')
  })

  it('takes the office symbol from the front matter', () => {
    const html = toHtml(parseTg(memo('office_symbol: EXCO-S3')), MEMO_STYLE)
    expect(html).toContain('<span class="office-symbol">EXCO-S3</span>')
  })

  it('leaves the contents out for `contents: no`, and keeps the rest of the block', () => {
    const html = toHtml(parseTg(memo('contents: no')), MEMO_STYLE)
    expect(html).not.toContain('CONTENTS')
    expect(html).not.toContain('class="toc"')
    expect(html).toContain('<p class="memo-for">MEMORANDUM FOR RECORD</p>')
  })

  it('puts the signature block after the last numbered paragraph and before the first appendix', () => {
    const html = toHtml(parseTg(memo('signature: A. NAME | MAJ, EXCO | Training Officer')), MEMO_STYLE)
    const sig = html.indexOf('<div class="memo-signature">')
    expect(sig).toBeGreaterThan(html.indexOf('2.1 Detail'))
    expect(sig).toBeLessThan(html.indexOf('data-kind="appendix"'))
    expect([...html.matchAll(/<div class="memo-signature">(.*?)<\/div>/g)][0][1]).toBe('<p>A. NAME</p><p>MAJ, EXCO</p><p>Training Officer</p>')
    expect(toHtml(parseTg(memo()), MEMO_STYLE)).not.toContain('memo-signature')
  })

  it('puts the signature at the end when the memorandum has no appendix', () => {
    const source = memo('signature: A. NAME | MAJ, EXCO').split('# Appendix A')[0] + '\n'
    const html = toHtml(parseTg(source), MEMO_STYLE)
    expect(html.endsWith('</div></article>')).toBe(true)
    expect(html).toContain('<div class="memo-signature"><p>A. NAME</p><p>MAJ, EXCO</p></div></article>')
  })
})

describe('the generated sheet of the publication styles', () => {
  it('gives the memorandum its footer text on every page, the document\'s own or the standard line with the unit', () => {
    const css = generatedCss(MEMO_STYLE, parseTg(memo()))
    expect(css).toContain('@page { @bottom-left { content: "1ST EXAMPLE COMPANY TRAINING USE ONLY"; } }')
    expect(css).not.toContain(':first')
    expect(generatedCss(MEMO_STYLE, parseTg(memo().replace(/^unit:.*\n/m, '')))).toContain('content: "TRAINING USE ONLY"')
    expect(generatedCss(MEMO_STYLE, parseTg(memo('footer: EXCO S3 USE ONLY')))).toContain('content: "EXCO S3 USE ONLY"')
  })

  it('gives the guide no footer text and does not clear the first page', () => {
    const css = generatedCss(TRAINING_GUIDE_STYLE, parseTg(GUIDE))
    expect(css).not.toContain('@bottom-left')
    expect(css).not.toContain(':first')
    expect(css).toContain('--c-green: #7dbb68;')
  })

  it('does not use the banner key', () => {
    expect(generatedCss(TRAINING_GUIDE_STYLE, parseTg(GUIDE.replace('release: unit', 'release: unit\nbanner: Exercise only')))).not.toContain('-center')
  })

  it('leaves the other three styles\' sheets as they were', () => {
    const guide = parseTg('---\ntitle: T\ncover_title: A | B\n---\n')
    expect(generatedCss(GUIDE_STYLE, guide)).toContain('@page :first { @bottom-left { content: none; } }')
    expect(generatedCss(PAPER_STYLE, guide)).toContain('@page { @bottom-left { content: "A  B"; } }')
    expect(generatedCss(OPORD, parseTg('---\ntitle: T\nbanner: X\n---\n'))).toContain('@top-center { content: "X"; }')
  })
})

describe('the other styles\' HTML', () => {
  it('has no header element, no publication cover and no signature, whatever the front matter holds', () => {
    const text = GUIDE.replace('style: training-guide', 'style: guide') + '\n'
    for (const style of [GUIDE_STYLE, PAPER_STYLE, OPORD]) {
      const html = toHtml(parseTg(text + 'signature: A | B\n'), style)
      expect(html).not.toContain('pub-head')
      expect(html).not.toContain('cover-unit')
      expect(html).not.toContain('memo-signature')
    }
  })
})

describe('source checks for the publication styles', () => {
  it('do not ask for header words: the publication styles do not print them', () => {
    const has = (text: string): boolean => preflightSource(parseTg(text)).issues.some((i) => i.code === 'missing-header')
    expect(has(GUIDE)).toBe(false)
    expect(has(GUIDE.replace('style: training-guide', 'style: guide'))).toBe(true)
  })

  it('ask for the keys the style needs: the distribution line, the subject', () => {
    const missing = (text: string): string[] => preflightSource(parseTg(text)).issues.filter((i) => i.code === 'missing-meta').map((i) => i.at.label ?? '')
    expect(missing(GUIDE)).toEqual([])
    expect(missing(GUIDE.replace(/^distribution_1:.*\n/m, ''))).toEqual(['distribution_1'])
    expect(missing(memo())).toEqual([])
    expect(missing(memo().replace(/^subject:.*\n/m, ''))).toEqual(['subject'])
  })
})

describe('LeafWorks\' own PDF structure checks', () => {
  const empty: PdfContent = { pages: [{ width: 612, height: 792 }], items: [{ str: 'Hello', x: 69.36, top: 120, size: 10.5, page: 1 }] }

  it('expect a cover with a CONTENT list for a style with a cover, but not for the training guide', () => {
    expect(preflightPdf(empty, { style: GUIDE_STYLE }).issues.map((i) => i.code)).toContain('contents-missing')
    expect(preflightPdf(empty, { style: TRAINING_GUIDE_STYLE }).issues.map((i) => i.code)).not.toContain('contents-missing')
    expect(preflightPdf(empty, { style: TRAINING_GUIDE_STYLE }).summary.guide).toBe(false)
  })
})

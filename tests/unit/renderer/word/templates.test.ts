// @vitest-environment jsdom
// The Word templates (src/renderer/word/template.ts): each package opens in the Word engine with its styles, page and
// header or footer page number, keeps all of that through a save, and fills in the writer's name and the date.
import { describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import type { JSONContent } from '@tiptap/core'
import { keptElement, readBody, readPackage, readStyles, wAttr, wChild, writeDocx } from '@renderer/word/docx'
import { WORD_TEMPLATES, templateDocx, type WordTemplateId } from '@renderer/word/template'
import { longDate } from '@shared/templates'

const url = (path: string): string => `blob:test/${path}`
const DATE = new Date(2026, 11, 4)

function open(bytes: Uint8Array): { pkg: ReturnType<typeof readPackage>; styles: ReturnType<typeof readStyles> } & ReturnType<typeof readBody> {
  const pkg = readPackage(bytes)
  const styles = readStyles(pkg)
  return { pkg, styles, ...readBody(pkg, styles, url) }
}

const textOf = (json: JSONContent | undefined): string => {
  const walk = (n: JSONContent): string => (n.type === 'text' ? (n.text ?? '') : n.type === 'wTab' ? '\t' : n.type === 'wRawInline' ? String(n.attrs?.text ?? '') : (n.content ?? []).map(walk).join(n.type === 'doc' ? '\n' : ''))
  return json ? walk(json) : ''
}

/** Each body paragraph as "Style|text". */
const paras = (json: JSONContent): string[] => (json.content ?? []).map((n) => `${n.attrs?.style ?? ''}|${textOf({ type: 'p', content: n.content ?? [] })}`)

/** The document with each kept element (ids such as "k12", new on every read) written out as its XML. */
const resolved = (json: JSONContent): unknown =>
  JSON.parse(JSON.stringify(json), (_k, v) => {
    const el = typeof v === 'string' && /^k\d+$/.test(v) ? keptElement(v) : null
    return el ? new XMLSerializer().serializeToString(el) : v
  })

const STYLES: Record<WordTemplateId, string[]> = {
  letter: ['Date', 'Salutation', 'Closing', 'Signature', 'NoSpacing'],
  memo: ['Title', 'MessageHeader'],
  report: ['Title', 'Subtitle', 'Heading1', 'Heading2', 'Heading3', 'Caption', 'Footer'],
  essay: ['Title', 'Header', 'Bibliography']
}

describe('Word templates', () => {
  it('lists letter, memo, report and essay', () => {
    expect(WORD_TEMPLATES.map((t) => [t.id, t.name])).toEqual([
      ['letter', 'Letter'],
      ['memo', 'Memo'],
      ['report', 'Report'],
      ['essay', 'Essay']
    ])
  })

  for (const t of WORD_TEMPLATES) {
    it(`${t.name} opens with its styles and a US Letter page with one-inch margins`, () => {
      const o = open(templateDocx(t.id, { author: 'Dana Example', date: DATE }))
      for (const id of STYLES[t.id]) expect(o.styles.byId.has(id), id).toBe(true)
      // Every style the body uses is in the Word bar's list (a quick style), so a new paragraph can be given it.
      for (const id of STYLES[t.id]) expect(o.styles.byId.get(id)!.quick, id).toBe(!['Header', 'Footer'].includes(id))
      const used = new Set((o.json.content ?? []).map((n) => n.attrs?.style).filter(Boolean))
      for (const id of STYLES[t.id].filter((s) => !['Header', 'Footer'].includes(s))) expect(used.has(id), `${id} is used in the body`).toBe(true)
      expect(o.page).toEqual({ width: 12240, height: 15840, top: 1440, bottom: 1440, left: 1440, right: 1440 })
    })

    it(`${t.name} round-trips through a save`, () => {
      const o = open(templateDocx(t.id, { author: 'Dana Example', date: DATE }))
      const again = open(writeDocx(o.pkg, { json: o.json, sectPr: o.sectPr, newMedia: new Map(), mediaRels: new Map(), page: o.page }))
      expect(paras(again.json)).toEqual(paras(o.json))
      expect(resolved(again.json)).toEqual(resolved(o.json))
      expect(resolved(again.stories as unknown as JSONContent)).toEqual(resolved(o.stories as unknown as JSONContent))
      for (const id of STYLES[t.id]) expect(again.styles.byId.has(id), id).toBe(true)
    })
  }

  it('the letter has the sender, the date, the greeting and the signature in their styles', () => {
    const o = open(templateDocx('letter', { author: 'Dana Example', date: DATE }))
    const p = paras(o.json)
    expect(p[0]).toBe('NoSpacing|Dana Example')
    expect(p).toContain(`Date|${longDate(DATE)}`)
    expect(p).toContain('Salutation|Dear [Recipient name]:')
    expect(p.slice(-2)).toEqual(['Closing|Sincerely,', 'Signature|Dana Example'])
    expect(o.stories.headers).toEqual({})
    expect(o.stories.footers).toEqual({})
  })

  it('the memo has its header lines on a tab stop and a bottom-bordered rule under them', () => {
    const bytes = templateDocx('memo', { author: 'Dana Example', date: DATE })
    const o = open(bytes)
    expect(paras(o.json).slice(0, 6)).toEqual(['Title|Memo', 'MessageHeader|To:\t[Names]', 'MessageHeader|From:\tDana Example', `MessageHeader|Date:\t${longDate(DATE)}`, 'MessageHeader|Subject:\t[Subject]', '|'])
    // The rule is still there after a save.
    const saved = writeDocx(o.pkg, { json: o.json, sectPr: o.sectPr, newMedia: new Map(), mediaRels: new Map() })
    expect(strFromU8(unzipSync(saved)['word/document.xml'])).toMatch(/<w:pBdr><w:bottom w:val="single" w:sz="12"/)
  })

  it('the report has a centred footer with a PAGE field', () => {
    const bytes = templateDocx('report', { author: 'Dana Example', date: DATE })
    const o = open(bytes)
    expect(textOf(o.stories.footers.default)).toMatch(/^Page .*PAGE/)
    expect(o.stories.headers).toEqual({})
    const files = unzipSync(bytes)
    expect(strFromU8(files['word/footer1.xml'])).toContain('<w:fldSimple w:instr=" PAGE ">')
    expect(strFromU8(files['[Content_Types].xml'])).toContain('PartName="/word/footer1.xml"')
    expect(paras(o.json).slice(0, 4)).toEqual(['Title|[Report title]', 'Subtitle|[Subtitle]', `|Dana Example, ${longDate(DATE)}`, 'Heading1|Summary'])
  })

  it('the essay follows MLA: Times New Roman 12 pt, double spaced, half-inch indent, surname and page at the top right', () => {
    const o = open(templateDocx('essay', { author: 'Dana Example', date: DATE }))
    const rFonts = wChild(o.styles.docRPr, 'rFonts')
    expect(wAttr(rFonts, 'ascii')).toBe('Times New Roman')
    expect(wAttr(wChild(o.styles.docRPr, 'sz'), 'val')).toBe('24')
    expect(wAttr(wChild(o.styles.docPPr, 'spacing'), 'line')).toBe('480')
    expect(wAttr(wChild(o.styles.docPPr, 'spacing'), 'after')).toBe('0')
    expect(wAttr(wChild(o.styles.docPPr, 'ind'), 'firstLine')).toBe('720')
    const title = o.styles.byId.get('Title')!
    expect(wAttr(wChild(title.pPr, 'jc'), 'val')).toBe('center')
    expect(wChild(title.rPr, 'b')).toBeNull()
    expect(wAttr(wChild(o.styles.byId.get('Bibliography')!.pPr, 'ind'), 'hanging')).toBe('720')
    expect(textOf(o.stories.headers.default)).toMatch(/^Example .*PAGE/)
    const p = paras(o.json)
    expect(p.slice(0, 5)).toEqual(['|Dana Example', '|[Instructor name]', '|[Course]', `|${longDate(DATE)}`, 'Title|[Title of the essay]'])
    expect(p.slice(-2)).toEqual(['Title|Works Cited', 'Bibliography|[Last name, First name. Title of the Source. Publisher, Year.]'])
  })

  it('leaves a bracketed placeholder where there is no name, and escapes the name it is given', () => {
    expect(paras(open(templateDocx('letter', { author: '', date: DATE })).json).at(-1)).toBe('Signature|[Your name]')
    expect(textOf(open(templateDocx('essay', { author: null, date: DATE })).stories.headers.default)).toMatch(/^\[Surname\] /)
    expect(paras(open(templateDocx('memo', { author: 'R&D <Ops>', date: DATE })).json)[2]).toBe('MessageHeader|From:\tR&D <Ops>')
  })
})

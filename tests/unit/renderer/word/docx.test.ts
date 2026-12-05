// @vitest-environment jsdom
// The Word document engine (src/renderer/word/docx.ts): what it reads, that an unchanged document is written back with
// the same body, that edits touch only what changed, and that what it adds (lists, links, pictures) is well formed.
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import type { JSONContent } from '@tiptap/core'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  DocxError, NS, applyCommentOps, applyStyleEdits, ensureList, styleLabel, styleLook, writeStyle, listKind, newParaId, nextCommentId, pageNumberText, paragraphStyleChoices, readBody, readComments, readNumbering, readPackage, readStyles, wordDate, writeDocx, writePackage,
  type CommentOp, type StyleDef, type WordPackage, type WordStyles
} from '@renderer/word/docx'
import { blankDocx } from '@renderer/word/template'
import { Editor, getSchema } from '@tiptap/core'
import { changeRanges, decideChanges, hasTrackedChanges } from '@renderer/word/changes'
import { buildToc, findToc, tocHeadings, tocLevels } from '@renderer/word/toc'
import { Node as PmNode } from '@tiptap/pm/model'
import { wordExtensions } from '@renderer/word/schema'
import { commentQuote, commentRanges, commentThreads } from '@renderer/word/comments'
import { documentCss } from '@renderer/word/css'
import { dragSize, sizeAttrs } from '@renderer/word/pictureSize'
import { pictureEmu } from '@renderer/word/docx'
import { addRow, deleteColumn, selectedParagraphStyles } from '@renderer/word/commands'
import { TextSelection } from '@tiptap/pm/state'

const url = (path: string): string => `blob:test/${path}`

/** A package with this body XML in an otherwise blank document. */
function withBody(bodyXml: string, extraNs = ''): Uint8Array {
  const files = unzipSync(blankDocx())
  const doc = strFromU8(files['word/document.xml']).replace(/<w:body>[\s\S]*<\/w:body>/, `<w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1100" w:bottom="1200" w:left="1300" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body>`)
  files['word/document.xml'] = strToU8(extraNs ? doc.replace('<w:document ', `<w:document ${extraNs} `) : doc)
  return zipSync(files)
}

function open(bytes: Uint8Array): { pkg: WordPackage } & ReturnType<typeof readBody> {
  const pkg = readPackage(bytes)
  const r = readBody(pkg, readStyles(pkg), url)
  return { pkg, ...r }
}

function save(o: ReturnType<typeof open>, json: JSONContent = o.json): Uint8Array {
  return writeDocx(o.pkg, { json, sectPr: o.sectPr, newMedia: new Map(), mediaRels: new Map() })
}

const bodyOf = (bytes: Uint8Array): string => /<w:body>([\s\S]*)<\/w:body>/.exec(strFromU8(unzipSync(bytes)['word/document.xml']))![1]
const reserialized = (bodyXml: string): string => bodyOf(withBody(bodyXml)).replace(/<w:sectPr>[\s\S]*<\/w:sectPr>$/, '')

const para = (content: JSONContent[], attrs: Record<string, unknown> = {}): JSONContent => ({
  type: 'wParagraph',
  attrs: { pPr: null, style: null, align: null, numId: null, ilvl: 0, indLeft: null, indHanging: null, indFirstLine: null, spacingLine: null, spacingRule: null, ...attrs },
  content
})
const text = (t: string, marks: JSONContent['marks'] = []): JSONContent => ({ type: 'text', text: t, ...(marks!.length ? { marks } : {}) })

/** The paragraphs' text and marks, without the ids of kept elements. */
function shape(json: JSONContent): unknown {
  const strip = (n: JSONContent): unknown => ({
    type: n.type,
    ...(n.text ? { text: n.text } : {}),
    ...(n.marks?.filter((m) => m.type !== 'runProps').length ? { marks: n.marks.filter((m) => m.type !== 'runProps').map((m) => (m.attrs ? { type: m.type, attrs: m.attrs } : { type: m.type })) } : {}),
    ...(n.content ? { content: n.content.map(strip) } : {})
  })
  return strip(json)
}

describe('reading', () => {
  it('refuses what is not a .docx, in plain words', () => {
    expect(() => readPackage(strToU8('not a zip'))).toThrow(DocxError)
    expect(() => readPackage(strToU8('not a zip'))).toThrow(/\.doc file has to be saved as \.docx/)
    const sheet = zipSync({ '[Content_Types].xml': strToU8('<Types/>'), '_rels/.rels': strToU8(`<Relationships xmlns="${NS.rel}"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`), 'xl/workbook.xml': strToU8('<workbook/>') })
    expect(() => readPackage(sheet)).toThrow(/not WordprocessingML/)
  })

  it('reads a new document: one empty paragraph, its page, its styles', () => {
    const o = open(blankDocx())
    expect(o.json.content).toHaveLength(1)
    expect(o.json.content![0].type).toBe('wParagraph')
    expect(o.page).toEqual({ width: 12240, height: 15840, top: 1440, bottom: 1440, left: 1440, right: 1440 })
    const styles = readStyles(o.pkg)
    expect(styles.defaultPara).toBe('Normal')
    expect([...styles.byId.keys()]).toEqual(expect.arrayContaining(['Title', 'Heading1', 'Heading2', 'Heading3', 'Quote', 'TableGrid']))
  })

  it('reads runs into text and marks: bold, italic, underline, strike, superscript, colour, highlight, font, size, link', () => {
    const o = open(
      withBody(
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>' +
          '<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>Both</w:t></w:r><w:r><w:t xml:space="preserve"> plain </w:t></w:r>' +
          '<w:r><w:rPr><w:u w:val="single"/><w:strike/></w:rPr><w:t>lined</w:t></w:r>' +
          '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>2</w:t></w:r>' +
          '<w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:color w:val="c00000"/><w:sz w:val="28"/><w:highlight w:val="yellow"/></w:rPr><w:t>Big</w:t></w:r>' +
          '<w:hyperlink r:id="rIdL"><w:r><w:t>site</w:t></w:r></w:hyperlink>' +
          '<w:r><w:tab/><w:t>after tab</w:t><w:br/><w:t>next line</w:t><w:br w:type="page"/></w:r></w:p>'
      )
    )
    // The link's relationship is missing in this package, so it is kept as it is rather than edited.
    const p = o.json.content![0]
    expect(p.attrs?.align).toBe('center')
    expect(shape(p)).toMatchObject({
      content: [
        { type: 'text', text: 'Both', marks: [{ type: 'bold' }, { type: 'italic' }] },
        { type: 'text', text: ' plain ' },
        { type: 'text', text: 'lined', marks: [{ type: 'underline' }, { type: 'strike' }] },
        { type: 'text', text: '2', marks: [{ type: 'superscript' }] },
        { type: 'text', text: 'Big', marks: [{ type: 'textColor', attrs: { color: 'C00000' } }, { type: 'highlight', attrs: { color: 'yellow' } }, { type: 'fontFamily', attrs: { font: 'Georgia' } }, { type: 'fontSize', attrs: { size: 14 } }] },
        { type: 'wRawInline' },
        { type: 'wTab' },
        { type: 'text', text: 'after tab' },
        { type: 'hardBreak' },
        { type: 'text', text: 'next line' },
        { type: 'wPageBreak' }
      ]
    })
  })

  it('reads a table, a list paragraph and the page of the last section', () => {
    const o = open(withBody('<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="7"/></w:numPr></w:pPr><w:r><w:t>item</w:t></w:r></w:p><w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'))
    expect(o.json.content![0].attrs).toMatchObject({ numId: '7', ilvl: 1 })
    const t = o.json.content![1]
    expect(t.type).toBe('wTable')
    expect(t.attrs?.borders).toBe(true)
    expect(t.content![0].content!.map((c) => c.content![0].content![0].text)).toEqual(['A', 'B'])
    expect(t.content![0].content![1].attrs?.merge).toBe('restart')
    // Borders set on the cells count as borders too.
    const cellBorders = open(withBody('<w:tbl><w:tblPr/><w:tr><w:tc><w:tcPr><w:tcBorders><w:top w:val="single" w:sz="4"/></w:tcBorders></w:tcPr><w:p/></w:tc></w:tr></w:tbl>'))
    expect(cellBorders.json.content![0].attrs?.borders).toBe(true)
    const none = open(withBody('<w:tbl><w:tblPr/><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>'))
    expect(none.json.content![0].attrs?.borders).toBe(false)
    expect(o.page).toEqual({ width: 11906, height: 16838, top: 1000, bottom: 1200, left: 1300, right: 1100 })
  })
})

describe('writing back', () => {
  // Bookmarks, a field, a tracked insertion and deletion, a content control, a comment range, a footnote reference,
  // run properties the editor doesn't model (language, character spacing) and paragraph ones (keep with next, tabs).
  const RICH =
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/><w:tabs><w:tab w:val="left" w:pos="2880"/></w:tabs><w:spacing w:before="120" w:after="60"/><w:jc w:val="center"/></w:pPr>' +
    '<w:bookmarkStart w:id="0" w:name="intro"/><w:r><w:rPr><w:b/><w:spacing w:val="20"/><w:lang w:val="en-GB"/></w:rPr><w:t>Heading</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>' +
    '<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>' +
    '<w:ins w:id="1" w:author="A" w:date="2026-12-01T00:00:00Z"><w:r><w:t>added</w:t></w:r></w:ins><w:del w:id="2" w:author="A" w:date="2026-12-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del>' +
    '<w:commentRangeStart w:id="3"/><w:r><w:t>noted</w:t></w:r><w:commentRangeEnd w:id="3"/><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r></w:p>' +
    '<w:sdt><w:sdtPr><w:alias w:val="Box"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>controlled</w:t></w:r></w:p></w:sdtContent></w:sdt>' +
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="D9D9D9"/></w:tcPr><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'

  it('writes an unchanged document with the same body, every kept element where it was', () => {
    const o = open(withBody(RICH))
    expect(bodyOf(save(o))).toBe(bodyOf(withBody(RICH)).replace(/^/, ''))
    expect(bodyOf(save(o)).replace(/<w:sectPr>[\s\S]*<\/w:sectPr>$/, '')).toBe(reserialized(RICH))
  })

  it('changes only what an edit changed: bold off on one run keeps its language and spacing', () => {
    const o = open(withBody(RICH))
    const json = structuredClone(o.json)
    const run = json.content![0].content!.find((n) => n.type === 'text')!
    run.marks = run.marks!.filter((m) => m.type !== 'bold')
    json.content![0].attrs!.align = 'right'
    const body = bodyOf(save(o, json))
    expect(body).toContain('<w:r><w:rPr><w:spacing w:val="20"/><w:lang w:val="en-GB"/></w:rPr><w:t>Heading</w:t></w:r>')
    expect(body).toContain('<w:spacing w:before="120" w:after="60"/><w:jc w:val="right"/></w:pPr>')
    expect(body).toContain('<w:keepNext/><w:tabs><w:tab w:val="left" w:pos="2880"/></w:tabs>')
  })

  it('writes new formatting with the children of w:rPr and w:pPr in the order Word requires', () => {
    const o = open(blankDocx())
    const json: JSONContent = {
      type: 'doc',
      content: [
        para(
          [
            text('Red big', [{ type: 'highlight', attrs: { color: 'yellow' } }, { type: 'fontSize', attrs: { size: 16 } }, { type: 'textColor', attrs: { color: 'FF0000' } }, { type: 'bold' }, { type: 'fontFamily', attrs: { font: 'Georgia' } }, { type: 'underline' }, { type: 'subscript' }]),
            { type: 'wTab' },
            text('tail')
          ],
          { align: 'both', indLeft: 720, indHanging: 360, spacingLine: 360, spacingRule: 'auto', style: 'Quote' }
        )
      ]
    }
    const body = bodyOf(save(o, json))
    expect(body).toContain('<w:pPr><w:pStyle w:val="Quote"/><w:spacing w:line="360" w:lineRule="auto"/><w:ind w:left="720" w:hanging="360"/><w:jc w:val="both"/></w:pPr>')
    expect(body).toContain('<w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/><w:b/><w:color w:val="FF0000"/><w:sz w:val="32"/><w:szCs w:val="32"/><w:highlight w:val="yellow"/><w:u w:val="single"/><w:vertAlign w:val="subscript"/></w:rPr><w:t>Red big</w:t>')
    expect(body).toContain('<w:r><w:tab/></w:r><w:r><w:t>tail</w:t></w:r>')
  })

  it('reads back what it wrote, mark for mark', () => {
    const o = open(blankDocx())
    const json: JSONContent = {
      type: 'doc',
      content: [
        para([text('Title words')], { style: 'Title' }),
        para([text('Lead '), text('bold', [{ type: 'bold' }]), text(' and '), text('a link', [{ type: 'link', attrs: { href: 'https://example.test/a?b=1&c=2' } }]), text('.')]),
        para([text('Spaces  kept  '), { type: 'hardBreak' }, text('line two'), { type: 'wPageBreak' }]),
        { type: 'wTable', attrs: { lead: [], borders: true }, content: [{ type: 'wRow', attrs: { lead: [] }, content: [{ type: 'wCell', attrs: { tcPr: null, span: 1, merge: null }, content: [para([text('x')])] }, { type: 'wCell', attrs: { tcPr: null, span: 1, merge: null }, content: [para([text('y')])] }] }] }
      ]
    }
    const again = open(save(o, json))
    expect(shape(again.json)).toEqual(shape(json))
    const rels = strFromU8(again.pkg.files['word/_rels/document.xml.rels'])
    expect(rels).toContain('Target="https://example.test/a?b=1&amp;c=2" TargetMode="External"')
    // A second save reuses the link's relationship rather than adding another.
    const twice = open(save(again))
    expect(strFromU8(twice.pkg.files['word/_rels/document.xml.rels']).match(/example\.test/g)).toHaveLength(1)
  })

  it('adds list definitions on first use: a numbering part, its relationship and content type', () => {
    const o = open(blankDocx())
    expect(o.pkg.files['word/numbering.xml']).toBeUndefined()
    const bullets = ensureList(o.pkg, 'bullet')
    const numbers = ensureList(o.pkg, 'number')
    expect(bullets).not.toBe(numbers)
    expect(ensureList(o.pkg, 'bullet')).toBe(bullets)
    const n = readNumbering(o.pkg)
    expect(listKind(n.nums.get(bullets))).toBe('bullet')
    expect(listKind(n.nums.get(numbers))).toBe('number')
    expect(n.nums.get(numbers)![1].fmt).toBe('lowerLetter')
    expect(strFromU8(o.pkg.files['[Content_Types].xml'])).toContain('PartName="/word/numbering.xml"')
    expect(strFromU8(o.pkg.files['word/_rels/document.xml.rels'])).toContain('Target="numbering.xml"')
    // Every abstractNum comes before the first num, as the schema requires.
    const xml = strFromU8(o.pkg.files['word/numbering.xml'])
    expect(xml.lastIndexOf('<w:abstractNum ')).toBeLessThan(xml.indexOf('<w:num '))
    const json: JSONContent = { type: 'doc', content: [para([text('one')], { numId: numbers, ilvl: 0 }), para([text('sub')], { numId: numbers, ilvl: 1 })] }
    const again = open(save(o, json))
    expect(again.json.content!.map((p) => [p.attrs?.numId, p.attrs?.ilvl])).toEqual([[numbers, 0], [numbers, 1]])
  })

  it('stores an added picture once, with its relationship, content type and a drawing that reads back as a picture', () => {
    const o = open(blankDocx())
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    const media = new Map([['m1', { bytes: png, ext: 'png' }]])
    const mediaRels = new Map<string, string>()
    const json: JSONContent = { type: 'doc', content: [para([{ type: 'wImage', attrs: { ref: null, media: 'm1', src: '', width: 120, height: 60, alt: 'A logo' } }])] }
    writeDocx(o.pkg, { json, sectPr: o.sectPr, newMedia: media, mediaRels })
    const bytes = writeDocx(o.pkg, { json, sectPr: o.sectPr, newMedia: media, mediaRels })
    const files = unzipSync(bytes)
    expect(Object.keys(files).filter((k) => k.startsWith('word/media/'))).toEqual(['word/media/image1.png'])
    expect(strFromU8(files['[Content_Types].xml'])).toContain('Extension="png"')
    const again = open(bytes)
    const img = again.json.content![0].content![0]
    expect(img).toMatchObject({ type: 'wImage', attrs: { width: 120, height: 60, alt: 'A logo', src: 'blob:test/word/media/image1.png' } })
  })
})

describe('page setup', () => {
  it('writes a new size, orientation and margins into the last section and keeps the rest of it', () => {
    const o = open(withBody('<w:p><w:r><w:t>x</w:t></w:r></w:p>'))
    const page = { width: 16838, height: 11906, top: 720, bottom: 720, left: 720, right: 720 }
    const bytes = writeDocx(o.pkg, { json: o.json, sectPr: o.sectPr, newMedia: new Map(), mediaRels: new Map(), page })
    const sect = /<w:sectPr>[\s\S]*<\/w:sectPr>/.exec(bodyOf(bytes))![0]
    expect(sect).toContain('<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>')
    expect(sect).toContain('<w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="708" w:footer="708" w:gutter="0"/>')
    expect(open(bytes).page).toEqual(page)
    // Unchanged, it stays exactly as read.
    const same = writeDocx(o.pkg, { json: o.json, sectPr: o.sectPr, newMedia: new Map(), mediaRels: new Map(), page: o.page })
    expect(/<w:sectPr>[\s\S]*<\/w:sectPr>/.exec(bodyOf(same))![0]).toBe(/<w:sectPr>[\s\S]*<\/w:sectPr>/.exec(bodyOf(withBody('')))![0])
  })
})

describe('the page CSS', () => {
  it('scopes the document styles, the page size and the list markers to the page', () => {
    const o = open(blankDocx())
    const numId = ensureList(o.pkg, 'number')
    const css = documentCss('.page-x', readStyles(o.pkg), readNumbering(o.pkg), o.page)
    expect(css).toMatch(/\.page-x \{ font-family: "Arial"[^}]*font-size: 11pt[^}]*width: 816px/)
    expect(css).toContain('.page-x .lw-wp[data-style="Heading1"] {')
    expect(css).toMatch(new RegExp(`\\.page-x \\.lw-wp\\[data-num="${numId}"\\]\\[data-ilvl="0"\\]::before \\{ content: counter\\(wn${numId}-0, decimal\\) "\\."`))
    expect(css).toMatch(/counter-reset: [^}]*wn\d+-0 0/)
  })
})

describe('block content controls', () => {
  // As Word wraps a table of contents from its gallery: the control's properties, then its entries as paragraphs.
  const TOC =
    '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtEndPr/><w:sdtContent>' +
    '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>1</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:t>Setup</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>2</w:t></w:r></w:p></w:sdtContent></w:sdt>'

  it('reads its paragraphs as the document own, one by one, not as one block of run-together text', () => {
    const o = open(withBody(TOC))
    const control = o.json.content![0]
    expect(control.type).toBe('wControl')
    expect(control.content!.map((p) => [p.type, p.attrs!.style, p.content!.map((n) => n.text ?? n.type).join('')])).toEqual([
      ['wParagraph', 'TOC1', 'IntroductionwTab1'],
      ['wParagraph', 'TOC1', 'SetupwTab2']
    ])
    expect(bodyOf(save(o)).replace(/<w:sectPr>[\s\S]*<\/w:sectPr>$/, '')).toBe(reserialized(TOC))
  })

  it('writes an edit inside it back inside the same control, its properties as they were', () => {
    const o = open(withBody(TOC))
    const json = structuredClone(o.json)
    json.content![0].content![1].content![0].text = 'Setting up'
    const body = bodyOf(save(o, json))
    expect(body).toContain('<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtEndPr/><w:sdtContent>')
    expect(body).toContain('<w:t>Setting up</w:t>')
    expect(body.match(/<w:sdtContent>/g)).toHaveLength(1)
  })
})

describe('footnotes and endnotes (a file Word made)', () => {
  const bytes = (): Uint8Array => new Uint8Array(readFileSync(join(__dirname, '../../../fixtures/word/notes-word.docx')))
  const inlines = (json: JSONContent): JSONContent[] => (json.content ?? []).flatMap((n) => (n.type === 'wRawInline' ? [n] : inlines(n)))

  it('reads each note with its text, and each reference knows its note', () => {
    const o = open(bytes())
    expect(o.notes.footnote.get('1')?.text).toBe('This is the footnote text.')
    expect(o.notes.endnote.get('1')?.text).toBe('This is the endnote text.')
    // The separators Word keeps in the parts are not notes.
    expect([...o.notes.footnote.keys()]).toEqual(['1'])
    const refs = inlines(o.json).filter((n) => n.attrs!.kind === 'footnote' || n.attrs!.kind === 'endnote')
    expect(refs.map((n) => [n.attrs!.kind, n.attrs!.note, n.attrs!.tip])).toEqual([
      ['footnote', '1', 'This is the footnote text.'],
      ['endnote', '1', 'This is the endnote text.']
    ])
    // A note's own number mark is not shown as an object.
    expect(inlines(o.notes.footnote.get('1')!.json).map((n) => n.attrs!.kind)).toEqual(['hidden'])
  })

  it('writes the unchanged document back with the same body, less the paragraph ids and revision stamps', () => {
    // Word's w14:paraId/textId and rsid attributes on a paragraph are left out on purpose: a paragraph split with Enter
    // would carry the same paraId twice. Word makes new ones when it saves.
    const o = open(bytes())
    expect(bodyOf(save(o))).toBe(bodyOf(bytes()).replace(/<w:p [^>]*>/g, '<w:p>'))
  })
})

describe('comments (a file Word made)', () => {
  const bytes = (): Uint8Array => new Uint8Array(readFileSync(join(__dirname, '../../../fixtures/word/comments-word.docx')))

  it('reads each comment, which one a reply answers, and which are resolved', () => {
    const o = open(bytes())
    expect(o.comments.map((c) => [c.id, c.author, c.initials, c.text, c.parent, c.done])).toEqual([
      ['0', 'LeafWorks Test', 'LT', 'Comment on beta.', null, false],
      ['1', 'LeafWorks Test', 'LT', 'Reply to the beta comment.', '0', false],
      ['2', 'LeafWorks Test', 'LT', 'Resolved comment on delta.', null, true]
    ])
    expect(commentThreads(o.comments).map((t) => [t.first.id, t.replies.map((r) => r.id)])).toEqual([
      ['0', ['1']],
      ['2', []]
    ])
  })

  it('finds the words each comment is about in the editor document, and writes the body back unchanged', () => {
    const o = open(bytes())
    const doc = PmNode.fromJSON(getSchema(wordExtensions()), o.json)
    expect([...commentRanges(doc).keys()].sort()).toEqual(['0', '1', '2'])
    expect(commentQuote(doc, '0')).toBe('beta')
    expect(commentQuote(doc, '2')).toBe('delta')
    expect(bodyOf(save(o))).toBe(bodyOf(bytes()).replace(/<w:p [^>]*>/g, '<w:p>'))
  })
})

describe('writing comments', () => {
  const add = (id: string, text: string, parent: string | null, paraId: string, parentParaId: string | null = null): CommentOp => ({
    kind: 'add',
    comment: { id, author: 'Ana Ruiz', initials: 'AR', date: '2026-12-04T09:30:00Z', text, parent, done: false },
    paraId,
    parentParaId,
    durableId: '1A2B3C4D',
    utc: '2026-12-04T14:30:00Z'
  })

  it('makes the comment parts a blank document lacks, with a reply and Resolved read back as Word keys them', () => {
    const pkg = readPackage(blankDocx())
    applyCommentOps(pkg, [add('0', 'First line\nSecond line', null, '00000AAA'), add('1', 'A reply', '0', '00000BBB', '00000AAA'), { kind: 'done', id: '0', done: true }], new Set(['0', '1']))
    const back = readComments(readPackage(writePackage(pkg)))
    expect(back.map((c) => [c.id, c.author, c.initials, c.text, c.parent, c.done, c.paraId])).toEqual([
      ['0', 'Ana Ruiz', 'AR', 'First line\nSecond line', null, true, '00000AAA'],
      ['1', 'Ana Ruiz', 'AR', 'A reply', '0', false, '00000BBB']
    ])
    const types = strFromU8(pkg.files['[Content_Types].xml'])
    expect(types).toContain('PartName="/word/comments.xml"')
    expect(types).toContain('PartName="/word/commentsExtended.xml"')
    expect(strFromU8(pkg.files['word/_rels/document.xml.rels'])).toMatch(/relationships\/comments" Target="comments.xml"/)
  })

  it('leaves out a comment whose marks are gone, adds to the newer lists when the file has them, and resolves an existing one', () => {
    const pkg = readPackage(new Uint8Array(readFileSync(join(__dirname, '../../../fixtures/word/comments-word.docx'))))
    expect(nextCommentId(pkg)).toBe('3')
    applyCommentOps(pkg, [add('3', 'Kept', null, '00000CCC'), add('4', 'Undone', null, '00000DDD'), { kind: 'done', id: '2', done: false }], new Set(['3']))
    const back = readComments(pkg)
    expect(back.map((c) => [c.id, c.done])).toEqual([['0', false], ['1', false], ['2', false], ['3', false]])
    expect(strFromU8(pkg.files['word/commentsIds.xml'])).toContain('w16cid:paraId="00000CCC" w16cid:durableId="1A2B3C4D"')
    expect(strFromU8(pkg.files['word/commentsExtensible.xml'])).toContain('w16cex:durableId="1A2B3C4D" w16cex:dateUtc="2026-12-04T14:30:00Z"')
    expect(strFromU8(pkg.files['word/commentsExtensible.xml'])).not.toContain('00000DDD')
  })

  it('makes paragraph ids Word accepts and dates as Word writes them', () => {
    for (let i = 0; i < 50; i++) expect(parseInt(newParaId(), 16)).toBeLessThan(0x80000000)
    expect(newParaId()).toMatch(/^[0-9A-F]{8}$/)
    expect(wordDate(new Date(2026, 11, 4, 9, 5, 30))).toBe('2026-12-04T09:05:00Z')
  })
})

describe('tracked changes (a file Word made)', () => {
  const bytes = (): Uint8Array => new Uint8Array(readFileSync(join(__dirname, '../../../fixtures/word/changes-word.docx')))
  const textOf = (ed: Editor): string[] => {
    const out: string[] = []
    ed.state.doc.forEach((n) => void out.push(n.textContent))
    return out.filter((t) => t)
  }

  it('reads inserted and deleted words as text carrying the change, and writes the body back as it was', () => {
    const o = open(bytes())
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    expect(changeRanges(ed.state.doc).map((r) => [r.kind, ed.state.doc.textBetween(r.from, r.to)])).toEqual([
      ['wIns', 'newly '],
      ['wIns', 'Move this third paragraph.'],
      ['wDel', ' here'],
      ['wDel', 'Move this third paragraph.']
    ])
    expect(hasTrackedChanges(ed.state.doc)).toBe(true)
    // The revision stamps (rsid) on paragraphs and runs are left out, as everywhere; the changes come back as they were.
    expect(bodyOf(save(o))).toBe(bodyOf(bytes()).replace(/<w:p [^>]*>/g, '<w:p>').replace(/<w:r [^>]*>/g, '<w:r>'))
    ed.destroy()
  })

  it('Accept all keeps the insertions and the move, and leaves no revision in the file', () => {
    const o = open(bytes())
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    expect(decideChanges(ed, true, true)).toBeGreaterThan(0)
    expect(textOf(ed)).toEqual(['Keep this newly first paragraph.', 'Move this third paragraph.', 'Edit this second paragraph.', 'Last paragraph.'])
    expect(hasTrackedChanges(ed.state.doc)).toBe(false)
    const body = bodyOf(save(o, ed.getJSON()))
    expect(body).not.toMatch(/<w:(ins|del|moveTo|moveFrom|moveToRangeStart|moveToRangeEnd|moveFromRangeStart|moveFromRangeEnd)\b/)
    // A tracked formatting change is left as it is.
    expect(body).toContain('<w:rPrChange')
    ed.destroy()
  })

  it('Reject all takes the insertions out, brings the deleted words back, and puts the moved paragraph where it was', () => {
    const o = open(bytes())
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    decideChanges(ed, false, true)
    expect(textOf(ed)).toEqual(['Keep this first paragraph.', 'Edit this second paragraph here.', 'Move this third paragraph.', 'Last paragraph.'])
    expect(bodyOf(save(o, ed.getJSON()))).not.toMatch(/<w:(ins|del|moveTo|moveFrom)\b/)
    ed.destroy()
  })

  it('accepts only the change at the cursor', () => {
    const o = open(bytes())
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    const del = changeRanges(ed.state.doc).find((r) => r.kind === 'wDel')!
    ed.commands.setTextSelection(del.from + 2)
    expect(decideChanges(ed, true, false)).toBe(1)
    expect(changeRanges(ed.state.doc).map((r) => ed.state.doc.textBetween(r.from, r.to))).toEqual(['newly ', 'Move this third paragraph.', 'Move this third paragraph.'])
    expect(textOf(ed)[2]).toBe('Edit this second paragraph.')
    ed.destroy()
  })
})

describe('table of contents (a file Word made)', () => {
  const bytes = (): Uint8Array => new Uint8Array(readFileSync(join(__dirname, '../../../fixtures/word/toc-word.docx')))
  const paras = (ed: Editor): string[] => {
    const out: string[] = []
    ed.state.doc.forEach((n) => void out.push(`${n.attrs.style ?? ''}|${n.textBetween(0, n.content.size, '', (leaf) => (leaf.type.name === 'wTab' ? '\t' : ''))}`))
    return out
  }

  it("finds Word's TOC field and the headings it lists, with their bookmarks", () => {
    const o = open(bytes())
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    const toc = findToc(ed.state.doc)!
    expect(toc.instr).toBe('TOC \\o "1-3"')
    expect(tocLevels(toc.instr)).toEqual([1, 3])
    const heads = tocHeadings(ed.state.doc, readStyles(o.pkg), [1, 3], { from: 0, to: ed.state.doc.resolve(toc.end).after(1) })
    expect(heads.map((h) => [h.level, h.text, h.bookmark])).toEqual([
      [1, 'Introduction', '_Toc247251780'],
      [2, 'Background', '_Toc247251781'],
      [1, 'Method', '_Toc247251782']
    ])
    ed.destroy()
  })

  it('rebuilds the entries from the headings as they are now, keeping the field and the bookmarks', () => {
    const o = open(bytes())
    const styles = readStyles(o.pkg)
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    // A heading renamed and one added since Word built it.
    const intro = tocHeadings(ed.state.doc, styles, [1, 3])[0]
    // The heading starts with its bookmark's mark (one position), then its words.
    ed.commands.insertContentAt({ from: intro.pos + 2, to: intro.pos + 2 + 'Introduction'.length }, 'Overview')
    ed.commands.insertContentAt(ed.state.doc.content.size, { type: 'wParagraph', attrs: { style: 'Heading2' }, content: [{ type: 'text', text: 'Results' }] })
    expect(buildToc(ed, styles, 9360, (pos) => (ed.state.doc.nodeAt(pos)?.textContent === 'Results' ? 2 : 1))).toBe('updated')
    expect(paras(ed).slice(0, 6)).toEqual(['|Contents', 'TOC1|Overview\t1', 'TOC2|Background\t1', 'TOC1|Method\t1', 'TOC2|Results\t2', 'Heading1|Overview'])
    const body = bodyOf(save(o, ed.getJSON()))
    expect(body.match(/ TOC \\o "1-3" /g)).toHaveLength(1)
    expect(body).toContain('PAGEREF _Toc247251780 \\h')
    // The new heading got a bookmark of its own, and its entry points at it.
    const name = /<w:bookmarkStart w:id="\d+" w:name="(_Toc\d{9})"\/><w:r><w:t>Results/.exec(body)![1]
    expect(body).toContain(`PAGEREF ${name} \\h`)
    expect(body.match(/w:fldCharType="begin"/g)!.length).toBe(body.match(/w:fldCharType="end"/g)!.length)
    ed.destroy()
  })

  it('inserts a table of contents at the cursor in a document without one', () => {
    const files = withBody('<w:p><w:r><w:t>Title</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Part one</w:t></w:r></w:p><w:p><w:r><w:t>Text.</w:t></w:r></w:p>')
    const o = open(files)
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    ed.commands.setTextSelection(ed.state.doc.child(0).nodeSize + 1)
    expect(buildToc(ed, readStyles(o.pkg), 9360, () => 1)).toBe('inserted')
    expect(paras(ed)).toEqual(['|Title', 'TOC1|Part one\t1', 'Heading1|Part one', '|Text.'])
    const body = bodyOf(save(o, ed.getJSON()))
    expect(body).toContain('<w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText>')
    expect(body).toMatch(/<w:pStyle w:val="TOC1"\/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9360"\/><\/w:tabs>/)
    expect(findToc(ed.state.doc)).not.toBeNull()
    ed.destroy()
  })
})

describe('headers and footers', () => {
  const textOf = (json: JSONContent | undefined): string => {
    const walk = (n: JSONContent): string => (n.type === 'text' ? (n.text ?? '') : n.type === 'wRawInline' ? String(n.attrs?.text ?? '') : (n.content ?? []).map(walk).join(n.type === 'doc' ? '\n' : ''))
    return json ? walk(json) : ''
  }

  it('reads the parts a section points to, a different first page, and marks the page-number fields (a file Word made)', () => {
    const bytes = new Uint8Array(readFileSync(join(__dirname, '../../../fixtures/word/header-footer-word.docx')))
    const { stories } = open(bytes)
    expect(textOf(stories.headers.default)).toBe('Default header')
    expect(textOf(stories.headers.first)).toBe('First page header')
    expect(textOf(stories.footers.first)).toBe('')
    // Word saved "Page 1 of 1" on a two-page document: the numbers are marked to be worked out again.
    expect(textOf(stories.footers.default)).toBe('Page PAGE of NUMPAGES')
    expect(stories).toMatchObject({ titlePg: true, evenOdd: false, headerDist: 720, footerDist: 720, pageStart: null, pageFmt: 'decimal' })
  })

  it('reads even pages from settings, the numbering start and format, and a field with no saved result', () => {
    const files = unzipSync(withBody('<w:p><w:r><w:t>Body</w:t></w:r></w:p>'))
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    files['word/footer9.xml'] = strToU8(`<w:ftr ${W}><w:p><w:r><w:t xml:space="preserve">p. </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:fldSimple w:instr=" NUMPAGES "/></w:p></w:ftr>`)
    files['word/_rels/document.xml.rels'] = strToU8(strFromU8(files['word/_rels/document.xml.rels']).replace('</Relationships>', '<Relationship Id="rIdF9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer9.xml"/></Relationships>'))
    files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace('<w:sectPr>', '<w:sectPr><w:footerReference w:type="even" r:id="rIdF9"/><w:pgNumType w:fmt="lowerRoman" w:start="3"/>'))
    const settings = Object.keys(files).find((k) => /settings\.xml$/.test(k))
    if (settings) files[settings] = strToU8(strFromU8(files[settings]).replace(/<w:settings([^>]*)>/, '<w:settings$1><w:evenAndOddHeaders/>'))
    const { stories } = open(zipSync(files))
    expect(textOf(stories.footers.even)).toBe('p. PAGENUMPAGES')
    expect(stories).toMatchObject({ pageStart: 3, pageFmt: 'lowerRoman', evenOdd: !!settings, titlePg: false })
    expect(stories.footers.default).toBeUndefined()
  })

  it('writes page numbers in the section format', () => {
    expect([1, 4, 9, 14, 40, 1999].map((n) => pageNumberText(n, 'lowerRoman'))).toEqual(['i', 'iv', 'ix', 'xiv', 'xl', 'mcmxcix'])
    expect(pageNumberText(12, 'upperRoman')).toBe('XII')
    expect([1, 26, 27, 28].map((n) => pageNumberText(n, 'lowerLetter'))).toEqual(['a', 'z', 'aa', 'bb'])
    expect(pageNumberText(3, 'upperLetter')).toBe('C')
    expect(pageNumberText(7, 'decimal')).toBe('7')
    expect(pageNumberText(7, 'chineseCounting')).toBe('7')
  })
})

describe('Modify style', () => {
  const STYLES = 'word/styles.xml'
  /** A blank document's package, its Heading 1 on the theme's heading font and a style based on it that sets nothing. */
  function styled(): WordPackage {
    const files = unzipSync(blankDocx())
    files[STYLES] = strToU8(
      strFromU8(files[STYLES])
        .replace('<w:rPr><w:b/><w:sz w:val="32"/>', '<w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:eastAsiaTheme="majorEastAsia" w:hAnsiTheme="majorHAnsi"/><w:b/><w:sz w:val="32"/>')
        .replace('</w:styles>', '<w:style w:type="paragraph" w:customStyle="1" w:styleId="Plain1"><w:name w:val="Plain heading"/><w:basedOn w:val="Heading1"/></w:style></w:styles>')
    )
    return readPackage(zipSync(files))
  }
  const stylesText = (pkg: WordPackage): string => strFromU8(pkg.files[STYLES])
  /** The part's text with one style's element cut out, and that element. */
  function cut(text: string, id: string): { rest: string; el: string } {
    const m = new RegExp(`<w:style\\b[^>]*w:styleId="${id}"[^>]*>[\\s\\S]*?</w:style>`).exec(text)!
    return { rest: text.slice(0, m.index) + text.slice(m.index + m[0].length), el: m[0] }
  }
  const childNames = (xml: string, local: string): string[] => {
    const inner = new RegExp(`<w:${local}>([\\s\\S]*?)</w:${local}>`).exec(xml)?.[1] ?? ''
    return [...inner.matchAll(/<w:(\w+)/g)].map((m) => m[1])
  }

  it('rewrites only the target style, its children in the order Word requires, and the others byte for byte', () => {
    const pkg = styled()
    const before = stylesText(pkg)
    expect(writeStyle(pkg, 'Heading1', { font: 'Arial', size: 20, italic: true, underline: true, color: '1F3864', align: 'center', spacingBefore: 120, spacingAfter: 240, spacingLine: 360, spacingRule: 'auto', indLeft: 720, indHanging: 360, indFirstLine: null })).toBe(true)
    const after = stylesText(pkg)
    expect(cut(after, 'Heading1').rest).toBe(cut(before, 'Heading1').rest)
    const el = cut(after, 'Heading1').el
    // The part's namespace is declared once, on its root.
    expect(el).not.toContain('xmlns')
    expect(el).toContain('<w:rFonts w:eastAsiaTheme="majorEastAsia" w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>')
    const order = (names: string[], all: string[]): void => expect(names.map((n) => all.indexOf(n))).toEqual(names.map((n) => all.indexOf(n)).sort((a, b) => a - b))
    const RPR = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u']
    const PPR = ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl']
    expect(childNames(el, 'rPr')).toEqual(['rFonts', 'b', 'i', 'color', 'sz', 'szCs', 'u'])
    order(childNames(el, 'rPr'), RPR)
    expect(childNames(el, 'pPr')).toEqual(['keepNext', 'keepLines', 'spacing', 'ind', 'jc', 'outlineLvl'])
    order(childNames(el, 'pPr'), PPR)
    // The pPr comes before the rPr, as in CT_Style.
    expect(el.indexOf('<w:pPr>')).toBeLessThan(el.indexOf('<w:rPr>'))
    expect(styleLook(readStyles(pkg), 'Heading1')).toEqual({ font: 'Arial', size: 20, bold: true, italic: true, underline: true, color: '1F3864', align: 'center', spacingBefore: 120, spacingAfter: 240, spacingLine: 360, spacingRule: 'auto', indLeft: 720, indHanging: 360, indFirstLine: null })
    // The styles based on it follow.
    expect(styleLook(readStyles(pkg), 'Plain1')).toMatchObject({ font: 'Arial', size: 20, align: 'center' })
  })

  it('writes an off over an inherited on, a first line of 0 over a hanging indent, and leaves a missing style alone', () => {
    const pkg = styled()
    writeStyle(pkg, 'Heading1', { indHanging: 360, indFirstLine: null })
    const before = stylesText(pkg)
    expect(writeStyle(pkg, 'Plain1', { bold: false, color: null, indHanging: null, indFirstLine: null })).toBe(true)
    const el = cut(stylesText(pkg), 'Plain1').el
    // Plain heading had no properties: bold off has to be said, the colour was automatic already.
    expect(el).toContain('<w:rPr><w:b w:val="0"/></w:rPr>')
    expect(el).toContain('<w:pPr><w:ind w:firstLine="0"/></w:pPr>')
    expect(cut(stylesText(pkg), 'Plain1').rest).toBe(cut(before, 'Plain1').rest)
    expect(styleLook(readStyles(pkg), 'Plain1')).toMatchObject({ bold: false, indHanging: null, indFirstLine: 0 })
    const same = stylesText(pkg)
    expect(writeStyle(pkg, 'NoSuchStyle', { size: 30 })).toBe(false)
    expect(stylesText(pkg)).toBe(same)
  })

  it('applies the edits a document keeps in its styleEdits attribute, and Undo takes that attribute back', () => {
    const pkg = styled()
    applyStyleEdits(pkg, { Heading1: { size: 18 }, Quote: { italic: false, spacingAfter: 0 } })
    const st = readStyles(pkg)
    expect(styleLook(st, 'Heading1').size).toBe(18)
    expect(styleLook(st, 'Quote')).toMatchObject({ italic: false, spacingAfter: 0 })
    const ed = new Editor({ extensions: wordExtensions(), content: open(blankDocx()).json })
    ed.view.dispatch(ed.state.tr.setDocAttribute('styleEdits', { Heading1: { size: 18 } }))
    expect(ed.getJSON().attrs).toEqual({ styleEdits: { Heading1: { size: 18 } } })
    ed.commands.undo()
    expect(ed.state.doc.attrs.styleEdits).toBeNull()
    ed.destroy()
  })

  it('reads and writes a paragraph own space before and after', () => {
    const o = open(withBody('<w:p><w:pPr><w:spacing w:before="0" w:beforeAutospacing="1" w:after="120"/></w:pPr><w:r><w:t>Spaced</w:t></w:r></w:p>'))
    expect(o.json.content![0].attrs).toMatchObject({ spacingBefore: 0, spacingAfter: 120 })
    const json = { ...o.json, content: [{ ...o.json.content![0], attrs: { ...o.json.content![0].attrs, spacingBefore: 240, spacingAfter: null } }] }
    expect(bodyOf(save(o, json))).toContain('<w:spacing w:before="240"/>')
  })
})

describe('picture size', () => {
  // An inline and an anchored picture whose sizes don't fall on whole pixels, sharing one image part.
  const graphic = (cx: number, cy: number): string =>
    `<a:graphic><a:graphicData uri="${NS.pic}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr>` +
    '<pic:blipFill><a:blip r:embed="rIdPic"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`
  const BODY =
    `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="1234567" cy="654321"/><wp:docPr id="1" name="Logo"/>${graphic(1234567, 654321)}</wp:inline></w:drawing></w:r></w:p>` +
    '<w:p><w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="2" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="2000003" cy="1000001"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="2" name="Badge"/>${graphic(2000003, 1000001)}</wp:anchor></w:drawing></w:r></w:p>`

  function withPicture(): Uint8Array {
    const files = unzipSync(withBody(BODY))
    files['word/media/logo.png'] = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    files['word/_rels/document.xml.rels'] = strToU8(strFromU8(files['word/_rels/document.xml.rels']).replace('</Relationships>', '<Relationship Id="rIdPic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/></Relationships>'))
    return zipSync(files)
  }
  const pictures = (json: JSONContent): JSONContent[] => json.content!.map((p) => p.content![0])
  const sizes = (bytes: Uint8Array): string[] => [...bodyOf(bytes).matchAll(/<(?:wp:extent|a:ext) cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => `${m[1]}x${m[2]}`)

  it('reads the exact size in EMU beside the size in pixels', () => {
    const o = open(withPicture())
    expect(pictures(o.json).map((p) => [p.type, p.attrs?.width, p.attrs?.height, p.attrs?.cx, p.attrs?.cy])).toEqual([
      ['wImage', 130, 69, 1234567, 654321],
      ['wImage', 210, 105, 2000003, 1000001]
    ])
  })

  it('writes an untouched picture back byte for byte, though its pixels are rounded', () => {
    const o = open(withPicture())
    expect(bodyOf(save(o))).toBe(bodyOf(withPicture()))
  })

  it('writes a new size into the extent and the picture own a:ext, inline and anchored, and nothing else', () => {
    const o = open(withPicture())
    const json: JSONContent = { ...o.json, content: o.json.content!.map((p) => ({ ...p, content: [{ ...p.content![0], attrs: { ...p.content![0].attrs, ...sizeAttrs(192, 96) } }] })) }
    const bytes = save(o, json)
    // 2 inches by 1 inch: 1,828,800 by 914,400 EMU in both places of both pictures.
    expect(sizes(bytes)).toEqual(['1828800x914400', '1828800x914400', '1828800x914400', '1828800x914400'])
    const sized = (b: Uint8Array): string => bodyOf(b).replace(/ cx="\d+" cy="\d+"/g, '')
    expect(sized(bytes)).toBe(sized(withPicture()))
    expect(pictures(open(bytes).json).map((p) => [p.attrs?.width, p.attrs?.height])).toEqual([[192, 96], [192, 96]])
  })

  it('writes a new picture at its exact size, and keeps pixels and EMU together when resized', () => {
    expect(sizeAttrs(37.795275590551185, 75.59055118110237)).toEqual({ width: 38, height: 76, cx: 360000, cy: 720000 })
    expect(pictureEmu({ width: 120, height: 60 })).toEqual({ cx: 1143000, cy: 571500 })
    expect(pictureEmu({ width: 130, height: 69, cx: 1234567, cy: 654321 })).toEqual({ cx: 1234567, cy: 654321 })
  })

  it('keeps proportions on a drag unless Shift is held, within the text width', () => {
    // A corner follows the side that moved most; a side handle carries the other along.
    expect(dragSize('se', 200, 100, 100, 10, false, 1000)).toEqual({ w: 300, h: 150 })
    expect(dragSize('e', 200, 100, -100, 0, false, 1000)).toEqual({ w: 100, h: 50 })
    expect(dragSize('n', 200, 100, 0, -50, false, 1000)).toEqual({ w: 300, h: 150 })
    expect(dragSize('w', 200, 100, -50, 0, true, 1000)).toEqual({ w: 250, h: 100 })
    expect(dragSize('se', 200, 100, 30, 40, true, 1000)).toEqual({ w: 230, h: 140 })
    expect(dragSize('se', 200, 100, 900, 0, false, 400)).toEqual({ w: 400, h: 200 })
    expect(dragSize('nw', 200, 100, 500, 500, false, 400)).toEqual({ w: 16, h: 8 })
  })

  it('draws a sized picture at its saved proportions and keeps the size through a copy and paste', () => {
    const editor = new Editor({ extensions: wordExtensions(), content: { type: 'doc', content: [para([{ type: 'wImage', attrs: { src: 'blob:x', ...sizeAttrs(192, 48) } }])] } })
    const html = editor.getHTML()
    expect(html).toContain('style="width: 192px; aspect-ratio: 192 / 48;"')
    expect(html).toContain('data-cx="1828800" data-cy="457200"')
    const box = editor.view.dom.querySelector('.lw-wimg-box')!
    expect(box.querySelectorAll('[data-handle]')).toHaveLength(8)
    const again = new Editor({ extensions: wordExtensions(), content: html })
    expect((again.getJSON() as JSONContent).content![0].content![0].attrs).toMatchObject({ width: 192, height: 48, cx: 1828800, cy: 457200 })
    editor.destroy()
    again.destroy()
  })
})

describe('merged table cells', () => {
  const tc = (text: string, props = ''): string => `<w:tc>${props ? `<w:tcPr>${props}</w:tcPr>` : ''}${text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : '<w:p/>'}</w:tc>`
  const w = (twips: number): string => `<w:tcW w:w="${twips}" w:type="dxa"/>`
  /** A table merged across (A spans two columns) and down (M covers rows one to three), as Word writes it. */
  const MERGED = `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
    `<w:tr>${tc('A', w(3000) + '<w:gridSpan w:val="2"/>')}${tc('M', w(3000) + '<w:vMerge w:val="restart"/><w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>')}</w:tr>` +
    `<w:tr>${tc('b', w(1000))}${tc('c', w(2000))}${tc('', w(3000) + '<w:vMerge/>')}</w:tr>` +
    `<w:tr>${tc('d', w(1000))}${tc('e', w(2000))}${tc('', w(3000) + '<w:vMerge/>')}</w:tr></w:tbl><w:p/>`
  const tableXml = (bytes: Uint8Array): string => /<w:tbl>[\s\S]*<\/w:tbl>/.exec(bodyOf(bytes))![0]
  const rowsOf = (xml: string): string[] => xml.match(/<w:tr>[\s\S]*?<\/w:tr>/g) ?? []

  function edited(at: string, edit: (ed: Editor) => boolean): string {
    const o = open(withBody(MERGED))
    const ed = new Editor({ extensions: wordExtensions(), content: o.json })
    let pos = -1
    ed.state.doc.descendants((n, p) => {
      if (pos < 0 && n.type.name === 'wCell' && n.textContent === at) pos = p + 2
      return pos < 0
    })
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, pos)))
    expect(edit(ed)).toBe(true)
    const xml = tableXml(save(o, ed.getJSON()))
    ed.destroy()
    return xml
  }

  it('reads merges across and down, and writes them back unchanged', () => {
    const o = open(withBody(MERGED))
    const cells = o.json.content![0].content!.map((r) => r.content!.map((c) => c.attrs))
    expect(cells[0]).toMatchObject([{ span: 2, merge: null }, { span: 1, merge: 'restart' }])
    expect(cells[2][2]).toMatchObject({ merge: 'continue' })
    expect(tableXml(save(o))).toBe(/<w:tbl>[\s\S]*<\/w:tbl>/.exec(reserialized(MERGED))![0])
  })

  it('a row inserted beside a merged cell saves its gridSpan and width, the merge down going on through it', () => {
    const rows = rowsOf(edited('A', (ed) => addRow(ed, true)))
    expect(rows).toHaveLength(4)
    expect(rows[1]).toContain('<w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr>')
    // The new row is inside M's merge: its cell continues it, keeping the cell's shading.
    expect(rows[1]).toMatch(/<w:tcPr><w:tcW w:w="3000" w:type="dxa"\/><w:vMerge\/><w:shd [^>]*\/><\/w:tcPr>/)
  })

  it('writes a changed cell’s tcPr children in CT order', () => {
    const o = open(withBody(`<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid><w:tr>${tc('x', '<w:shd w:val="clear" w:fill="00FF00"/><w:vAlign w:val="center"/>')}${tc('y')}</w:tr></w:tbl><w:p/>`))
    const json = o.json
    json.content![0].content![0].content![0].attrs = { ...json.content![0].content![0].content![0].attrs, span: 2, merge: 'restart' }
    const xml = tableXml(save(o, json))
    const tcPr = /<w:tcPr>([\s\S]*?)<\/w:tcPr>/.exec(xml)![1]
    expect(tcPr.match(/<w:(\w+)/g)).toEqual(['<w:tcW', '<w:gridSpan', '<w:vMerge', '<w:shd', '<w:vAlign'])
    expect(tcPr).toContain('<w:tcW w:w="3000" w:type="dxa"/>')
  })

  it('deleting a column under a merged cell keeps the grid valid: every row covers the grid, the widths add up', () => {
    const xml = edited('b', deleteColumn)
    const cols = (xml.match(/<w:gridCol w:w="(\d+)"\/>/g) ?? []).map((g) => Number(/\d+/.exec(g)![0]))
    expect(cols).toEqual([2000, 3000])
    for (const row of rowsOf(xml)) {
      const spans = (row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? []).map((c) => Number(/<w:gridSpan w:val="(\d+)"/.exec(c)?.[1] ?? 1))
      expect(spans.reduce((s, n) => s + n, 0)).toBe(cols.length)
    }
    // A narrowed by the deleted column: one grid column, as wide as it.
    expect(rowsOf(xml)[0]).toContain('<w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>')
    expect(xml).toContain('<w:vMerge w:val="restart"/>')
  })
})

describe("the Word bar's Paragraph style list (paragraphStyleChoices, Bugs B49 and B50)", () => {
  /** The styles of a blank document whose styles part holds only these styles. */
  const withStyles = (styles: string): WordStyles => {
    const files = unzipSync(blankDocx())
    files['word/styles.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${NS.w}">${styles}</w:styles>`)
    return readStyles(readPackage(zipSync(files)))
  }
  const pStyle = (id: string, name: string, inner = '', isDefault = false): string =>
    `<w:style w:type="paragraph"${isDefault ? ' w:default="1"' : ''} w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`
  const ids = (list: StyleDef[]): string[] => list.map((d) => d.id)

  it('offers every paragraph style of a file with no Quick Styles (as Google Docs saves them), the default first', () => {
    const st = withStyles(
      pStyle('Normal', 'normal', '', true) + pStyle('Heading1', 'heading 1') + pStyle('Heading2', 'heading 2') + pStyle('Title', 'Title') + pStyle('Subtitle', 'Subtitle') +
        '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style>'
    )
    const c = paragraphStyleChoices(st, 'Normal')
    expect(ids(c.quick)).toEqual(['Normal'])
    expect(ids(c.more)).toEqual(['Heading1', 'Heading2', 'Subtitle', 'Title'])
  })

  it("keeps Word's Quick Styles first by priority, the default at the top even with no priority, and leaves hidden styles out", () => {
    const st = withStyles(
      pStyle('Normal', 'Normal', '<w:qFormat/>', true) +
        pStyle('Title', 'Title', '<w:uiPriority w:val="10"/><w:qFormat/>') +
        pStyle('Heading1', 'heading 1', '<w:uiPriority w:val="9"/><w:qFormat/>') +
        pStyle('Header', 'header', '<w:uiPriority w:val="99"/><w:unhideWhenUsed/>') +
        pStyle('BalloonText', 'Balloon Text', '<w:semiHidden/><w:unhideWhenUsed/>')
    )
    const c = paragraphStyleChoices(st, 'Normal')
    expect(ids(c.quick)).toEqual(['Normal', 'Heading1', 'Title'])
    expect(ids(c.more)).toEqual(['Header'])
  })

  it('reads w:qFormat, w:semiHidden and w:hidden as on/off properties', () => {
    const st = withStyles(
      pStyle('Normal', 'Normal', '', true) + pStyle('Off', 'Off', '<w:qFormat w:val="0"/>') + pStyle('On', 'On', '<w:qFormat w:val="true"/>') + pStyle('Shown', 'Shown', '<w:semiHidden w:val="false"/>') + pStyle('Gone', 'Gone', '<w:hidden/>')
    )
    expect(st.byId.get('Off')!.quick).toBe(false)
    expect(st.byId.get('On')!.quick).toBe(true)
    expect(st.byId.get('Shown')!.hidden).toBe(false)
    expect(st.byId.get('Gone')!.hidden).toBe(true)
    const c = paragraphStyleChoices(st, null)
    expect(ids(c.quick)).toEqual(['Normal', 'On'])
    expect(ids(c.more)).toEqual(['Off', 'Shown'])
  })

  it('lists a hidden style while the paragraph at the cursor uses it', () => {
    const st = withStyles(pStyle('Normal', 'Normal', '', true) + pStyle('TOC1', 'toc 1', '<w:semiHidden/><w:unhideWhenUsed/>'))
    expect(ids(paragraphStyleChoices(st, 'Normal').more)).toEqual([])
    expect(ids(paragraphStyleChoices(st, 'TOC1').more)).toEqual(['TOC1'])
  })

  it("keeps Word's unused Heading 2-9, which Word writes as hidden Quick Styles (files made by Word 365)", () => {
    const fixture = (name: string): WordStyles => readStyles(readPackage(new Uint8Array(readFileSync(join(__dirname, '../../../fixtures/word', name)))))
    for (const name of ['comments-word.docx', 'changes-word.docx', 'header-footer-word.docx', 'notes-word.docx', 'toc-word.docx']) {
      const st = fixture(name)
      expect(st.byId.get('Heading3')!.hidden, name).toBe(true)
      const quick = ids(paragraphStyleChoices(st, 'Normal').quick)
      expect(quick[0], name).toBe('Normal')
      for (let n = 1; n <= 9; n++) expect(quick, `${name}: Heading${n}`).toContain(`Heading${n}`)
    }
  })

  it('names built-in styles as Word does', () => {
    const label = (name: string): string => styleLabel({ name } as StyleDef)
    expect(['heading 1', 'normal', 'toc 2', 'table of figures', 'annotation text', 'toa heading', 'Title', 'My Style'].map(label)).toEqual([
      'Heading 1', 'Normal', 'TOC 2', 'Table of Figures', 'Comment Text', 'TOA Heading', 'Title', 'My Style'
    ])
  })

  it('takes a selection that ends at the start of a paragraph as not touching it, as Word does', () => {
    const ed = new Editor({ extensions: wordExtensions(), content: { type: 'doc', content: [para([text('Plan')], { style: 'Title' }), para([text('Body')]), para([text('More')])] } })
    const starts: number[] = []
    ed.state.doc.forEach((_n, offset) => starts.push(offset))
    const select = (from: number, to: number): (string | null)[] => {
      ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, from, to)))
      return selectedParagraphStyles(ed.state)
    }
    // Start of Plan to the start of Body (Shift+Down): only Plan. Into Body: both. A caret at Body's start: Body.
    expect(select(starts[0] + 1, starts[1] + 1)).toEqual(['Title'])
    expect(select(starts[0] + 1, starts[1] + 3)).toEqual(['Title', null])
    expect(select(starts[1] + 1, starts[1] + 1)).toEqual([null])
    ed.destroy()
  })
})

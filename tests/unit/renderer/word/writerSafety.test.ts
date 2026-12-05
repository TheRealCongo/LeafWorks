// @vitest-environment jsdom
// What the Word writer (src/renderer/word/docx.ts) and the Word editor's paste do with text and parts that would break
// the saved file: characters XML 1.0 forbids, pictures and note references pasted from another open document, table
// elements between rows and cells, and grids no row covers whole.
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { Editor, type JSONContent } from '@tiptap/core'
import { applyCommentOps, readBody, readComments, readPackage, readStyles, writeDocx, writePackage, type CommentOp } from '@renderer/word/docx'
import { blankDocx } from '@renderer/word/template'
import { wordExtensions } from '@renderer/word/schema'
import { insertWordImage } from '@renderer/word/commands'
import { disposeWordSession, keepPicture, openDetachedWord, pictureUrl, wordBytes } from '@renderer/store/words'

const url = (path: string): string => `blob:test/${path}`

// jsdom has no ClipboardEvent; ProseMirror's pasteText and pasteHTML make one.
const g = globalThis as unknown as { ClipboardEvent?: unknown }
g.ClipboardEvent ??= class extends Event {
  clipboardData = null
}

function withBody(bodyXml: string): Uint8Array {
  const files = unzipSync(blankDocx())
  files['word/document.xml'] = strToU8(strFromU8(files['word/document.xml']).replace(/<w:body>[\s\S]*<\/w:body>/, `<w:body>${bodyXml}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body>`))
  return zipSync(files)
}

function open(bytes: Uint8Array): { pkg: ReturnType<typeof readPackage> } & ReturnType<typeof readBody> {
  const pkg = readPackage(bytes)
  return { pkg, ...readBody(pkg, readStyles(pkg), url) }
}

const save = (o: ReturnType<typeof open>, json: JSONContent = o.json): Uint8Array => writeDocx(o.pkg, { json, sectPr: o.sectPr, newMedia: new Map(), mediaRels: new Map() })
const bodyOf = (bytes: Uint8Array): string => /<w:body>([\s\S]*)<\/w:body>/.exec(strFromU8(unzipSync(bytes)['word/document.xml']))![1]

describe('characters XML 1.0 forbids (B42)', () => {
  it('a paragraph holding control characters saves to a file that opens again, without them', () => {
    const o = open(withBody('<w:p><w:r><w:t>plain</w:t></w:r></w:p>'))
    const json: JSONContent = { type: 'doc', content: [{ type: 'wParagraph', content: [{ type: 'text', text: 'line one\u000Bline two \u0002pdf\u0000 text￾' }] }] }
    const bytes = save(o, json)
    const again = open(bytes)
    expect(JSON.stringify(again.json)).toContain('line oneline two pdf text')
    expect(bodyOf(bytes)).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/)
  })

  it('a picture’s alt text and a comment’s text and author with control characters still save', () => {
    const pkg = readPackage(blankDocx())
    const op: CommentOp = { kind: 'add', comment: { id: '0', author: 'Ana\u0001 Ruiz', initials: 'AR', date: '2026-12-05T09:30:00Z', text: 'See\u000B this', parent: null, done: false }, paraId: '00000AAA', parentParaId: null, durableId: '1A2B3C4D', utc: '2026-12-05T14:30:00Z' }
    expect(() => applyCommentOps(pkg, [op], new Set(['0']))).not.toThrow()
    expect(readComments(readPackage(writePackage(pkg))).map((c) => [c.author, c.text])).toEqual([['Ana Ruiz', 'See this']])

    const o = open(withBody('<w:p/>'))
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
    const json: JSONContent = { type: 'doc', content: [{ type: 'wParagraph', content: [{ type: 'wImage', attrs: { ref: null, media: 'm1', src: 'blob:x', width: 96, height: 96, alt: 'logo\u0007 here' } }] }] }
    const bytes = writeDocx(o.pkg, { json, sectPr: o.sectPr, newMedia: new Map([['m1', { bytes: png, ext: 'png' }]]), mediaRels: new Map() })
    expect(bodyOf(bytes)).toContain('descr="logo here"')
  })

  it('paste turns U+000B into a line break and U+000C into a page break, and drops the others', () => {
    // (B42) The editor shows what will be saved.
    const ed = new Editor({ extensions: wordExtensions(), content: { type: 'doc', content: [{ type: 'wParagraph' }] } })
    ed.view.pasteText('first line\u000Bsecond\u000Cthird \u0002pdf')
    const para = ed.state.doc.child(0)
    const kinds: string[] = []
    para.forEach((n) => kinds.push(n.isText ? n.text! : n.type.name))
    expect(kinds).toEqual(['first line', 'hardBreak', 'second', 'wPageBreak', 'third pdf'])
    ed.view.pasteHTML('<p>pdf\u0002html</p>')
    expect(ed.state.doc.textContent).toContain('pdfhtml')
    ed.destroy()
  })
})

describe('pasting from another open Word document (B43)', () => {
  const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])

  /** A document whose picture was inserted in LeafWorks and saved: opened again, the picture is a part of its file. */
  function pictureFile(): Uint8Array {
    const a = openDetachedWord(blankDocx(), null)
    a.editor.commands.focus('end')
    insertWordImage(a.editor, { media: keepPicture(a, PNG, 'png'), src: pictureUrl(a, PNG, 'png'), width: 96, height: 48, alt: 'logo' })
    const bytes = wordBytes(a)
    disposeWordSession(a)
    return bytes
  }

  /** The picture parts a saved file's drawings point at, and whether each exists. */
  function pictures(bytes: Uint8Array): { rid: string; target: string | null; exists: boolean }[] {
    const files = unzipSync(bytes)
    const rels = strFromU8(files['word/_rels/document.xml.rels'])
    return [...bodyOf(bytes).matchAll(/r:embed="([^"]+)"/g)].map((m) => {
      const target = new RegExp(`Id="${m[1]}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`Target="([^"]+)"[^>]*Id="${m[1]}"`).exec(rels)?.[1] ?? null
      return { rid: m[1], target, exists: !!target && !!files[`word/${target}`] }
    })
  }

  it('a picture from another document’s file is saved into this one with its bytes', () => {
    const a = openDetachedWord(pictureFile(), null)
    const b = openDetachedWord(blankDocx(), null)
    b.editor.view.pasteHTML(a.editor.getHTML())
    const saved = wordBytes(b)
    expect(pictures(saved)).toEqual([expect.objectContaining({ exists: true })])
    expect(JSON.stringify(openDetachedWord(saved, null).editor.getJSON())).toContain('"type":"wImage"')
    disposeWordSession(a)
    disposeWordSession(b)
  })

  it('a picture inserted in another document and not yet saved is saved into this one', () => {
    const a = openDetachedWord(blankDocx(), null)
    a.editor.commands.focus('end')
    insertWordImage(a.editor, { media: keepPicture(a, PNG, 'png'), src: pictureUrl(a, PNG, 'png'), width: 96, height: 48, alt: 'new' })
    const b = openDetachedWord(blankDocx(), null)
    b.editor.view.pasteHTML(a.editor.getHTML())
    expect(pictures(wordBytes(b))).toEqual([expect.objectContaining({ exists: true })])
    disposeWordSession(a)
    disposeWordSession(b)
  })

  it('note and comment references from another document are left out; within one document they stay', () => {
    const files = unzipSync(withBody('<w:p><w:r><w:t xml:space="preserve">Noted </w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>here</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'))
    const a = openDetachedWord(zipSync(files), null)
    const b = openDetachedWord(blankDocx(), null)
    b.editor.view.pasteHTML(a.editor.getHTML())
    const body = bodyOf(wordBytes(b))
    expect(body).toContain('Noted ')
    expect(body).not.toMatch(/footnoteReference|commentReference|commentRange/)
    // Pasted back into the document it came from, they are its own.
    a.editor.commands.focus('end')
    a.editor.view.pasteHTML(a.editor.getHTML())
    expect((bodyOf(wordBytes(a)).match(/footnoteReference/g) ?? []).length).toBe(2)
    disposeWordSession(a)
    disposeWordSession(b)
  })
})

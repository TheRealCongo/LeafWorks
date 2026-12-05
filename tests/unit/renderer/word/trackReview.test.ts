// @vitest-environment jsdom
// Track changes as the 0.5.0 review found it (Bugs B30-B40): how tracked changes are nested in the saved file (inside
// links and fields, one author's change inside another's), what Enter does to a section's last paragraph, and the edits
// that did not record: Find and replace, Tab and the other inserts, a picture dragged without selecting it, Accept or
// Reject at the cursor, joins over paragraph marks with changes, pasted changes, dragged deletions and Enter's undo.
import { describe, expect, it } from 'vitest'
import { undo } from '@tiptap/pm/history'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { strFromU8, strToU8 } from 'fflate'
import { blankDocx } from '@renderer/word/template'
import { paraMarkChange, readPackage, writePackage } from '@renderer/word/docx'
import { setTracking, trackedDrop } from '@renderer/word/track'
import { decideChanges, hasTrackedChanges } from '@renderer/word/changes'
import { insertWordImage } from '@renderer/word/commands'
import { findState, replaceAll, replaceCurrent, setFind } from '@renderer/editor/find'
import { setLink } from '@renderer/editor/format'
import { disposeWordSession, openDetachedWord, wordBytes, type WordSession } from '@renderer/store/words'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
// jsdom has no ClipboardEvent, which the editor's pasteHTML makes.
globalThis.ClipboardEvent ??= class extends Event {
  clipboardData = null
} as unknown as typeof ClipboardEvent
const LINK_REL = '<Relationship Id="rIdL" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/>'
const D = 'w:date="2026-12-01T00:00:00Z"'
const P = (...t: string[]): string => t.map((x) => `<w:p><w:r><w:t xml:space="preserve">${x}</w:t></w:r></w:p>`).join('')

function open(body: string, rels = ''): WordSession {
  const pkg = readPackage(blankDocx())
  pkg.files['word/document.xml'] = strToU8(strFromU8(pkg.files['word/document.xml']).replace(/<w:body>[\s\S]*?<w:sectPr/, `<w:body>${body}<w:sectPr`))
  if (rels) pkg.files['word/_rels/document.xml.rels'] = strToU8(strFromU8(pkg.files['word/_rels/document.xml.rels']).replace('</Relationships>', `${rels}</Relationships>`))
  return openDetachedWord(writePackage(pkg), null)
}
const openTracking = (body: string, rels = ''): WordSession => {
  const s = open(body, rels)
  setTracking(s.editor.view, true)
  return s
}

const docXml = (s: WordSession): string => strFromU8(readPackage(wordBytes(s)).files['word/document.xml'])
const bodyXml = (s: WordSession): string => /<w:body>([\s\S]*?)<w:sectPr[^>]*>(?:(?!<w:sectPr)[\s\S])*<\/w:body>/.exec(docXml(s))![1]
/** A body's XML (several paragraphs) as one document. */
const parse = (xml: string): Document => {
  const doc = new DOMParser().parseFromString(`<x xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${xml}</x>`, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw new Error('not well-formed XML')
  return doc
}

/** w:ins or w:del elements that hold a link or a field (the file format allows only runs in them). */
function changesAroundLinks(xml: string): number {
  let n = 0
  for (const local of ['ins', 'del']) {
    for (const c of Array.from(parse(xml).getElementsByTagNameNS(W, local))) {
      if (c.getElementsByTagNameNS(W, 'hyperlink').length || c.getElementsByTagNameNS(W, 'fldSimple').length) n++
    }
  }
  return n
}

/** Every w:id of the body's tracked changes, in order. */
function changeIds(xml: string): string[] {
  const doc = parse(xml)
  const out: string[] = []
  const walk = (e: Element): void => {
    if (e.namespaceURI === W && ['ins', 'del', 'moveFrom', 'moveTo'].includes(e.localName)) out.push(e.getAttributeNS(W, 'id') ?? '')
    for (const c of Array.from(e.children)) walk(c)
  }
  walk(doc.documentElement)
  return out
}

/** The inline nodes with their change marks: 'wIns+wDel:text', '<wTab>'. */
function inline(s: WordSession): string[] {
  const out: string[] = []
  s.editor.state.doc.descendants((n) => {
    if (!n.isInline) return true
    const m = n.marks.map((x) => x.type.name).filter((x) => x === 'wIns' || x === 'wDel')
    const body = n.isText ? n.text! : `<${n.type.name}>`
    out.push(m.length ? `${m.join('+')}:${body}` : body)
    return false
  })
  return out
}

/** Each paragraph's text, '+' when its mark is inserted and '-' when deleted. */
function paras(s: WordSession): string[] {
  const out: string[] = []
  s.editor.state.doc.descendants((n) => {
    if (n.type.name !== 'wParagraph') return true
    const k = paraMarkChange(n.attrs.pPr as string | null)
    out.push(n.textContent + (k === 'wIns' ? '+' : k === 'wDel' ? '-' : ''))
    return false
  })
  return out
}

const range = (s: WordSession, word: string): [number, number] => {
  let at: [number, number] = [-1, -1]
  s.editor.state.doc.descendants((n, pos) => {
    if (at[0] >= 0) return false
    const k = n.isText ? n.text!.indexOf(word) : -1
    if (k >= 0) at = [pos + k, pos + k + word.length]
    return !n.isText
  })
  return at
}
const select = (s: WordSession, from: number, to = from): void => s.editor.view.dispatch(s.editor.state.tr.setSelection(TextSelection.create(s.editor.state.doc, from, to)))
function press(s: WordSession, key: string, o: KeyboardEventInit = {}): void {
  s.editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o }))
}
/** Typing, as the editor's text input sends it. */
function type(s: WordSession, text: string): void {
  const v = s.editor.view
  const { from, to } = v.state.selection
  if (!v.someProp('handleTextInput', (f) => f(v, from, to, text, () => v.state.tr.insertText(text, from, to)))) v.dispatch(v.state.tr.insertText(text, from, to))
}
const undoOnce = (s: WordSession): boolean => undo(s.editor.view.state, s.editor.view.dispatch)

/** The paragraphs after saving, opening the file again and accepting (or rejecting) every change. */
function decidedAfterReopen(s: WordSession, accept: boolean): string[] {
  const again = openDetachedWord(wordBytes(s), null)
  decideChanges(again.editor, accept, true)
  const out = paras(again)
  disposeWordSession(again)
  return out
}

describe('B30: tracked changes in links and fields', () => {
  const link = '<w:p><w:r><w:t xml:space="preserve">Visit </w:t></w:r><w:hyperlink r:id="rIdL"><w:r><w:t>site</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> now</w:t></w:r></w:p>'

  it("keeps Word's nesting of a change inside a link when the file is saved", () => {
    const s = open(`<w:p><w:hyperlink r:id="rIdL" w:history="1"><w:r><w:t xml:space="preserve">see </w:t></w:r><w:ins w:id="1" w:author="Alice" ${D}><w:r><w:t>the site</w:t></w:r></w:ins></w:hyperlink></w:p>${P('Other')}`, LINK_REL)
    const xml = bodyXml(s)
    expect(changesAroundLinks(xml)).toBe(0)
    // One link, with Alice's insertion inside it.
    expect(xml.match(/<w:hyperlink /g)).toHaveLength(1)
    expect(xml).toMatch(/<w:hyperlink [^>]*>(?:(?!<\/w:hyperlink>).)*<w:ins w:id="1" w:author="Alice"[^>]*><w:r>(?:(?!<\/w:ins>).)*the site/)
    disposeWordSession(s)
  })

  it('writes a tracked deletion or insertion in link text inside the link', () => {
    const s = openTracking(link, LINK_REL)
    select(s, ...range(s, 'site'))
    press(s, 'Delete')
    let xml = bodyXml(s)
    expect(changesAroundLinks(xml)).toBe(0)
    expect(xml).toMatch(/<w:hyperlink [^>]*><w:del [^>]*><w:r>(?:(?!<\/w:r>).)*<w:delText>site<\/w:delText>/)
    expect(decidedAfterReopen(s, true)).toEqual(['Visit  now'])
    expect(decidedAfterReopen(s, false)).toEqual(['Visit site now'])
    disposeWordSession(s)

    const t = openTracking(link, LINK_REL)
    select(t, range(t, 'site')[0] + 2)
    type(t, 'X')
    xml = bodyXml(t)
    expect(changesAroundLinks(xml)).toBe(0)
    expect(xml).toMatch(/<w:hyperlink [^>]*>(?:(?!<\/w:hyperlink>).)*<w:ins [^>]*><w:r>(?:(?!<\/w:r>).)*<w:t>X<\/w:t>/)
    expect(xml.match(/<w:hyperlink /g)).toHaveLength(1)
    disposeWordSession(t)
  })

  it('a tracked deletion over a contents link and a field leaves them in place with their words deleted inside', () => {
    const body =
      '<w:p><w:r><w:t xml:space="preserve">Intro </w:t></w:r><w:hyperlink w:anchor="_Toc1" w:history="1"><w:r><w:t>Chapter one</w:t></w:r></w:hyperlink>' +
      '<w:fldSimple w:instr=" PAGEREF _Toc1 \\h "><w:r><w:t>3</w:t></w:r></w:fldSimple><w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>'
    const s = openTracking(body)
    select(s, range(s, 'Intro ')[1], range(s, ' end')[0])
    press(s, 'Delete')
    const xml = bodyXml(s)
    expect(changesAroundLinks(xml)).toBe(0)
    expect(xml).toMatch(/<w:hyperlink w:anchor="_Toc1"[^>]*><w:del [^>]*><w:r>(?:(?!<\/w:r>).)*<w:delText>Chapter one<\/w:delText>/)
    expect(xml).toMatch(/<w:fldSimple [^>]*><w:del [^>]*><w:r>(?:(?!<\/w:r>).)*<w:delText>3<\/w:delText>/)
    expect(new Set(changeIds(xml)).size).toBe(changeIds(xml).length)
    disposeWordSession(s)
  })
})

describe("B31: two authors' changes on the same words", () => {
  it("keeps a deletion of someone else's insertion when the file is saved", () => {
    const s = open(`<w:p><w:r><w:t xml:space="preserve">Keep </w:t></w:r><w:ins w:id="1" w:author="A" ${D}><w:del w:id="2" w:author="B" ${D}><w:r><w:delText>gone</w:delText></w:r></w:del></w:ins><w:r><w:t xml:space="preserve"> text</w:t></w:r></w:p>`)
    expect(inline(s)).toEqual(['Keep ', 'wIns+wDel:gone', ' text'])
    expect(bodyXml(s)).toMatch(/<w:ins w:id="1" w:author="A"[^>]*><w:del w:id="2" w:author="B"[^>]*><w:r><w:delText>gone<\/w:delText><\/w:r><\/w:del><\/w:ins>/)
    expect(decidedAfterReopen(s, true)).toEqual(['Keep  text'])
    expect(decidedAfterReopen(s, false)).toEqual(['Keep  text'])
    disposeWordSession(s)
  })

  it("a tracked deletion of someone else's insertion keeps both", () => {
    const s = openTracking(`<w:p><w:r><w:t xml:space="preserve">Keep </w:t></w:r><w:ins w:id="8" w:author="Alice" ${D}><w:r><w:t>added</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> text</w:t></w:r></w:p>`)
    select(s, ...range(s, 'added'))
    press(s, 'Delete')
    expect(inline(s)).toEqual(['Keep ', 'wIns+wDel:added', ' text'])
    expect(bodyXml(s)).toMatch(/<w:ins w:id="8" w:author="Alice"[^>]*><w:del [^>]*><w:r>(?:(?!<\/w:r>).)*<w:delText>added<\/w:delText><\/w:r><\/w:del><\/w:ins>/)
    // Rejecting everything takes Alice's insertion back too; rejecting only your deletion leaves her insertion.
    expect(decidedAfterReopen(s, false)).toEqual(['Keep  text'])
    expect(decidedAfterReopen(s, true)).toEqual(['Keep  text'])
    disposeWordSession(s)
  })
})

describe("B32: Enter in a section's last paragraph", () => {
  const sect = '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>'

  it('keeps the section break on the paragraph that now ends the section, once', () => {
    for (const at of ['end', 'middle'] as const) {
      const s = open(`<w:p><w:pPr><w:jc w:val="center"/>${sect}</w:pPr><w:r><w:t>Landscape page</w:t></w:r></w:p>${P('Next section')}`)
      select(s, at === 'end' ? range(s, 'Landscape page')[1] : range(s, ' page')[0])
      press(s, 'Enter')
      type(s, 'New')
      const doc = parse(bodyXml(s))
      const ps = Array.from(doc.documentElement.children)
      expect(ps).toHaveLength(3)
      const withBreak = ps.map((p) => p.getElementsByTagNameNS(W, 'sectPr').length)
      expect(withBreak).toEqual([0, 1, 0])
      // The paragraph's other properties stay on both.
      expect(ps.slice(0, 2).every((p) => p.getElementsByTagNameNS(W, 'jc').length === 1)).toBe(true)
      disposeWordSession(s)
    }
  })

  it("leaves a paragraph mark's own change on one paragraph after a split", () => {
    const s = open(`<w:p><w:pPr><w:rPr><w:ins w:id="9" w:author="Alice" ${D}/></w:rPr></w:pPr><w:r><w:t>Foo bar</w:t></w:r></w:p>${P('Next')}`)
    select(s, 5)
    press(s, 'Enter')
    expect(paras(s)).toEqual(['Foo ', 'bar+', 'Next'])
    expect(changeIds(bodyXml(s))).toEqual(['9'])
    disposeWordSession(s)
  })
})

describe('B33: Find and replace while Track changes is on', () => {
  const find = (s: WordSession, query: string): void => setFind(s.editor, { query, matchCase: false, wholeWord: false, regex: false, scope: 'doc' })

  it('Replace all records each replacement as one undo step, and the deleted words are not found again', () => {
    const s = openTracking(P('Keep these words, these too'))
    find(s, 'these')
    expect(replaceAll(s.editor, 'those')).toBe(2)
    expect(inline(s)).toEqual(['Keep ', 'wDel:these', 'wIns:those', ' words, ', 'wDel:these', 'wIns:those', ' too'])
    const xml = bodyXml(s)
    expect(xml.match(/<w:del /g)).toHaveLength(2)
    expect(xml.match(/<w:ins /g)).toHaveLength(2)
    expect(findState(s.editor.state)?.matches ?? []).toHaveLength(0)
    expect(undoOnce(s)).toBe(true)
    expect(inline(s)).toEqual(['Keep these words, these too'])
    disposeWordSession(s)
  })

  it('Replace records the one match', () => {
    const s = openTracking(P('Keep these words'))
    find(s, 'these')
    replaceCurrent(s.editor, 'those')
    expect(inline(s)).toEqual(['Keep ', 'wDel:these', 'wIns:those', ' words'])
    disposeWordSession(s)
  })

  it('replaces outright with Track changes off, as before', () => {
    const s = open(P('Keep these words, these too'))
    find(s, 'these')
    expect(replaceAll(s.editor, 'those')).toBe(2)
    expect(inline(s)).toEqual(['Keep those words, those too'])
    disposeWordSession(s)
  })
})

describe('B34: keys and inserts over a selection', () => {
  const cases: [string, string, KeyboardEventInit, string][] = [
    ['Tab', 'Tab', {}, '<wTab>'],
    ['Shift+Enter', 'Enter', { shiftKey: true }, '<hardBreak>'],
    ['Ctrl+Enter', 'Enter', { ctrlKey: true }, '<wPageBreak>']
  ]
  for (const [label, key, o, node] of cases) {
    it(`${label} marks the selection deleted and its insert inserted`, () => {
      const s = openTracking(P('Keep these words'))
      select(s, ...range(s, 'these '))
      press(s, key, o)
      expect(inline(s)).toEqual(['Keep ', 'wDel:these ', `wIns:${node}`, 'words'])
      expect(decidedAfterReopen(s, false)).toEqual(['Keep these words'])
      disposeWordSession(s)
    })
  }

  it('Tab over the whole document keeps every word, marked deleted', () => {
    const s = openTracking(P('First paragraph', 'Second paragraph'))
    s.editor.commands.selectAll()
    press(s, 'Tab')
    expect(inline(s)).toEqual(['wDel:First paragraph', 'wDel:Second paragraph', 'wIns:<wTab>'])
    expect(paras(s)).toEqual(['First paragraph-', 'Second paragraph'])
    expect(decidedAfterReopen(s, false)).toEqual(['First paragraph', 'Second paragraph'])
    disposeWordSession(s)
  })

  it('a picture inserted over a selection records both', () => {
    const s = openTracking(P('Keep these words'))
    select(s, ...range(s, 'these '))
    insertWordImage(s.editor, { media: 'm1', src: 'blob:x', width: 10, height: 10, alt: '' })
    expect(inline(s)).toEqual(['Keep ', 'wDel:these ', 'wIns:<wImage>', 'words'])
    disposeWordSession(s)
  })
  it("Insert link's words are recorded as inserted", () => {
    const s = openTracking(P('Keep words'))
    select(s, range(s, 'Keep ')[1])
    expect(setLink(s.editor, 'https://example.com/', 'site ')).toBe(true)
    expect(inline(s)).toEqual(['Keep ', 'wIns:site ', 'words'])
    expect(bodyXml(s)).toMatch(/<w:hyperlink [^>]*><w:ins [^>]*><w:r>(?:(?!<\/w:r>).)*<w:t xml:space="preserve">site <\/w:t>/)
    disposeWordSession(s)
  })
})

describe('B35: dragging a picture that is not selected', () => {
  it('moves the picture being dragged, whatever is selected', () => {
    const s = open(P('Before after'))
    s.editor.commands.insertContentAt(7, { type: 'wImage', attrs: { src: 'blob:x', width: 10, height: 10 } })
    setTracking(s.editor.view, true)
    let pic = -1
    s.editor.state.doc.descendants((n, pos) => {
      if (n.type.name === 'wImage') pic = pos
      return true
    })
    select(s, 1, 4)
    const node = NodeSelection.create(s.editor.state.doc, pic)
    const slice = node.content()
    ;(s.editor.view as unknown as { dragging: unknown }).dragging = { slice, move: true, node }
    expect(trackedDrop(s.editor.view, s.editor.state.doc.content.size - 1, slice, true)).toBe(true)
    expect(inline(s)).toEqual(['Before', 'wDel:<wImage>', ' after', 'wIns:<wImage>'])
    disposeWordSession(s)
  })
})

describe('B36: Accept or Reject at the cursor', () => {
  it("decides only the word change at the cursor, not the paragraph's mark", () => {
    const body = `<w:p><w:pPr><w:rPr><w:del w:id="9" w:author="Bob" ${D}/></w:rPr></w:pPr><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:ins w:id="8" w:author="Alice" ${D}><w:r><w:t>there</w:t></w:r></w:ins><w:r><w:t xml:space="preserve"> world</w:t></w:r></w:p>${P('Next')}`
    const s = open(body)
    select(s, range(s, 'there')[0] + 2)
    expect(decideChanges(s.editor, true, false)).toBe(1)
    expect(paras(s)).toEqual(['Hello there world-', 'Next'])
    // With no word change at the cursor, the paragraph's mark is decided.
    select(s, 3)
    expect(decideChanges(s.editor, true, false)).toBe(1)
    expect(paras(s)).toEqual(['Hello there worldNext'])
    disposeWordSession(s)
  })

  it('Reject at a typed word leaves the Enter after it', () => {
    const s = openTracking(P('Hello world', 'Next'))
    select(s, 7)
    type(s, 'big ')
    select(s, range(s, 'world')[1])
    press(s, 'Enter')
    expect(paras(s)).toEqual(['Hello big world+', '', 'Next'])
    select(s, range(s, 'big')[0] + 1)
    expect(decideChanges(s.editor, false, false)).toBe(1)
    expect(paras(s)).toEqual(['Hello world+', '', 'Next'])
    disposeWordSession(s)
  })
})

describe('B37: joins keep the remaining paragraph mark', () => {
  it("Enter then Backspace in a paragraph whose mark someone else inserted changes nothing", () => {
    const s = openTracking(`<w:p><w:pPr><w:rPr><w:ins w:id="9" w:author="Alice" ${D}/></w:rPr></w:pPr><w:r><w:t>Foo bar</w:t></w:r></w:p>${P('Next')}`)
    select(s, 5)
    press(s, 'Enter')
    expect(paras(s)).toEqual(['Foo +', 'bar+', 'Next'])
    press(s, 'Backspace')
    expect(paras(s)).toEqual(['Foo bar+', 'Next'])
    expect(decidedAfterReopen(s, false)).toEqual(['Foo barNext'])
    disposeWordSession(s)
  })

  it('Enter, then Delete across the new mark and the old one, records the old mark deleted', () => {
    const s = openTracking(P('ab', 'cd'))
    select(s, 3)
    press(s, 'Enter')
    expect(paras(s)).toEqual(['ab+', '', 'cd'])
    select(s, 3, range(s, 'cd')[0])
    press(s, 'Delete')
    expect(paras(s)).toEqual(['ab-', 'cd'])
    expect(decidedAfterReopen(s, true)).toEqual(['abcd'])
    expect(decidedAfterReopen(s, false)).toEqual(['ab', 'cd'])
    disposeWordSession(s)
  })
})

describe('B38: pasted changes and ids', () => {
  it('a pasted tracked change keeps its author and date, and every change id in the file is unique', () => {
    const s = open(`<w:p><w:r><w:t xml:space="preserve">Keep </w:t></w:r><w:ins w:id="8" w:author="Alice" ${D}><w:r><w:t>added words</w:t></w:r></w:ins></w:p>${P('Paste here: ')}`)
    select(s, ...range(s, 'added words'))
    const { dom } = s.editor.view.serializeForClipboard(s.editor.state.selection.content())
    select(s, range(s, 'Paste here: ')[1])
    s.editor.view.pasteHTML(dom.innerHTML)
    s.editor.view.pasteHTML(dom.innerHTML)
    expect(inline(s)).toEqual(['Keep ', 'wIns:added words', 'Paste here: ', 'wIns:added wordsadded words'])
    const xml = bodyXml(s)
    expect(xml.match(/<w:ins [^>]*w:author="Alice"[^>]*w:date="2026-12-01T00:00:00Z"/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(xml).not.toMatch(/w:author=""/)
    const ids = changeIds(xml)
    expect(new Set(ids).size).toBe(ids.length)
    disposeWordSession(s)
  })

  it('a tracked deletion across paragraphs is written with one id per element', () => {
    const s = openTracking(P('Alpha beta', 'Gamma delta'))
    select(s, 7, 19)
    press(s, 'Delete')
    const ids = changeIds(bodyXml(s))
    expect(ids.length).toBeGreaterThanOrEqual(3)
    expect(new Set(ids).size).toBe(ids.length)
    disposeWordSession(s)
  })
})

describe('B39: moving words that hold a tracked deletion', () => {
  it('the deleted words stay deleted: they are not brought back as inserted', () => {
    const s = openTracking(`<w:p><w:r><w:t xml:space="preserve">The </w:t></w:r><w:del w:id="3" w:author="Alice" ${D}><w:r><w:delText xml:space="preserve">quick </w:delText></w:r></w:del><w:r><w:t xml:space="preserve">brown fox</w:t></w:r></w:p>`)
    select(s, 1, range(s, 'fox')[0])
    const slice = s.editor.state.selection.content()
    trackedDrop(s.editor.view, s.editor.state.doc.content.size - 1, slice, true)
    expect(decidedAfterReopen(s, true)).toEqual(['foxThe brown '])
    expect(decidedAfterReopen(s, false)).toEqual(['The quick brown fox'])
    disposeWordSession(s)
  })
  it('words typed inside a deleted word are inserted, and the deleted word stays deleted', () => {
    const s = openTracking(`<w:p><w:r><w:t xml:space="preserve">The </w:t></w:r><w:del w:id="3" w:author="Alice" ${D}><w:r><w:delText>quick</w:delText></w:r></w:del></w:p>`)
    select(s, range(s, 'quick')[0] + 2)
    type(s, 'X')
    expect(inline(s)).toEqual(['The ', 'wDel:qu', 'wIns:X', 'wDel:ick'])
    disposeWordSession(s)
  })
})

describe('B40: Enter over a selection', () => {
  it('is one undo step while Track changes is on', () => {
    const s = openTracking(P('Alpha beta gamma'))
    select(s, ...range(s, 'beta'))
    press(s, 'Enter')
    expect(inline(s)).toEqual(['Alpha ', 'wDel:beta', ' gamma'])
    expect(paras(s)).toEqual(['Alpha beta+', ' gamma'])
    expect(undoOnce(s)).toBe(true)
    expect(inline(s)).toEqual(['Alpha beta gamma'])
    expect(hasTrackedChanges(s.editor.state.doc)).toBe(false)
    disposeWordSession(s)
  })
})

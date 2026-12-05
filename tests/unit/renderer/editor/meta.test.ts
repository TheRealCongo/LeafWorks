// @vitest-environment jsdom
// The front matter as an attribute of the editor's document (Bugs B51, B52): a change to it is a step of its own, so
// it counts as a change (the document is unsaved and checked again), Undo and Redo take it back and forth, and Save
// writes it.
import { describe, expect, it } from 'vitest'
import { Editor, getSchema } from '@tiptap/core'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { getMeta } from '@shared/tg/model'
import { insertMarkdown, setMeta } from '@shared/ops/docOps'
import { docToPm, pmToDoc, rememberSources } from '@renderer/editor/pm'
import { applyDocToEditor, TgDoc, TgKeys, type TgSessionLink } from '@renderer/editor/extensions'
import { editorDoc } from '@renderer/editor/docState'
import { tgExtensions } from '@renderer/editor/schema'
import { CHAPTER } from './harness'

const SRC = ['---', 'title: Sample', 'style: guide', '---', '', CHAPTER].join('\n')

function editorWith(src: string): { editor: Editor; link: TgSessionLink } {
  const doc = parseTg(src, null)
  const link: TgSessionLink = { keep: rememberSources(doc), initialDoc: doc, numbering: () => 'tg' }
  const extensions = tgExtensions({ docPath: null }, [TgDoc.configure({ link }), TgKeys])
  const schema = getSchema(extensions)
  const editor = new Editor({ element: document.createElement('div'), extensions, content: docToPm(doc, schema).toJSON(), injectCSS: false })
  return { editor, link }
}

describe('the front matter in the editor', () => {
  it('is an attribute of the editor\'s document from the start', () => {
    const { editor } = editorWith(SRC)
    expect(editor.state.doc.attrs.meta).toEqual([{ key: 'title', value: 'Sample' }, { key: 'style', value: 'guide' }])
  })

  it('is read back from the document', () => {
    const doc = parseTg(SRC, null)
    const pm = docToPm(doc, getSchema(tgExtensions({ docPath: null })))
    const other = pm.type.create({ ...pm.attrs, meta: [{ key: 'title', value: 'Other' }] }, pm.content)
    expect(pmToDoc(other, doc, rememberSources(doc)).meta).toEqual([{ key: 'title', value: 'Other' }])
  })

  it('changes in a step of its own: unsaved, checked again, undone and redone (B51, B52)', () => {
    const { editor, link } = editorWith(SRC)
    const saved = editor.state.doc
    let changes = 0
    editor.on('transaction', ({ transaction }) => {
      if (transaction.docChanged) changes++
    })
    applyDocToEditor(editor, setMeta(editorDoc(editor.state), { style: 'paper' }).doc, link)
    expect(changes).toBe(1)
    expect(editor.state.doc.eq(saved)).toBe(false)
    expect(getMeta(editorDoc(editor.state), 'style')).toBe('paper')
    expect(serializeTg(editorDoc(editor.state))).toContain('style: paper')
    editor.commands.undo()
    expect(getMeta(editorDoc(editor.state), 'style')).toBe('guide')
    expect(editor.state.doc.eq(saved)).toBe(true)
    expect(serializeTg(editorDoc(editor.state))).toBe(SRC)
    editor.commands.redo()
    expect(getMeta(editorDoc(editor.state), 'style')).toBe('paper')
  })

  it('leaves the front matter alone when an op changes only blocks', () => {
    const { editor, link } = editorWith(SRC)
    const before = editor.state.doc.attrs.meta
    applyDocToEditor(editor, insertMarkdown(editorDoc(editor.state), { label: '1-1' }, 'after', '0-0. Added.').doc, link)
    expect(editor.state.doc.attrs.meta).toBe(before)
    editor.commands.undo()
    expect(serializeTg(editorDoc(editor.state))).toBe(SRC)
  })

  it('joins an agent run: blocks and front matter undo together', () => {
    const { editor, link } = editorWith(SRC)
    const first = applyDocToEditor(editor, insertMarkdown(editorDoc(editor.state), { label: '1-1' }, 'after', '0-0. Added.').doc, link)
    applyDocToEditor(editor, setMeta(editorDoc(editor.state), { title: 'Changed' }).doc, link, { merge: first })
    expect(getMeta(editorDoc(editor.state), 'title')).toBe('Changed')
    editor.commands.undo()
    expect(serializeTg(editorDoc(editor.state))).toBe(SRC)
  })
})

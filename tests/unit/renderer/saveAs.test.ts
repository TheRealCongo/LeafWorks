// @vitest-environment jsdom
// A document that had no file gets one at Save as. Everything built from the document afterwards (the PDF export, the
// page preview) must see that path, or the figures beside the file are written as relative paths the render window
// cannot load, and the exported PDF has the captions but no pictures.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { styleForDoc } from '@shared/styles/manifest'
import { toHtml } from '@shared/tg/html'
import { closeDocument, currentDoc, documentsForTests, newDocumentFromText, useDocs } from '@renderer/store/documents'

// jsdom has no layout. ProseMirror asks ranges for rectangles when it scrolls to the caret.
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  const none = { length: 0, item: () => null, [Symbol.iterator]: function* () {} }
  Range.prototype.getClientRects = () => none as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) })
}

const SRC = ['# Chapter 1 - One', '<!-- header: One -->', '', '1-1. The quick brown fox.', '', '![Route Blue](figures/route-blue.png)', ''].join('\n')

const press = {
  files: { save: vi.fn(async () => {}), watch: vi.fn(async () => {}), unwatch: vi.fn(async () => {}), addRecent: vi.fn(async () => []) },
  history: { snapshot: vi.fn(async () => ({})) },
  app: { setTitle: vi.fn(async () => {}) }
}

beforeEach(() => {
  ;(window as any).press = press
})
afterEach(async () => {
  for (const d of [...useDocs.getState().docs]) await closeDocument(d.id).catch(() => {})
  vi.clearAllMocks()
})

describe('Save as on a new document', () => {
  it('gives the document its path, so a figure beside the file is served from there', async () => {
    const id = newDocumentFromText(SRC)
    expect(currentDoc(id)!.path).toBeNull()
    const path = 'C:\\Ops\\Operation Blue Fox.md'
    expect(await documentsForTests.saveTo(path)).toBe(true)
    expect(currentDoc(id)!.path).toBe(path)
    const doc = currentDoc(id)!
    const html = toHtml(doc, styleForDoc(doc))
    expect(html).toContain('src="press-doc://doc/')
    expect(html).not.toContain('src="figures/route-blue.png"')
  })

  it('keeps the path when the document is saved to a second place', async () => {
    const id = newDocumentFromText(SRC)
    await documentsForTests.saveTo('C:\\Ops\\One.md')
    await documentsForTests.saveTo('C:\\Elsewhere\\Two.md')
    expect(currentDoc(id)!.path).toBe('C:\\Elsewhere\\Two.md')
  })

  it('does not make a change the user can undo', async () => {
    const id = newDocumentFromText(SRC)
    const before = documentsForTests.text(id)
    await documentsForTests.saveTo('C:\\Ops\\One.md')
    expect(documentsForTests.text(id)).toBe(before)
    expect(useDocs.getState().docs.find((d) => d.id === id)!.dirty).toBe(false)
  })
})

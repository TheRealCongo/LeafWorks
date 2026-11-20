import { PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { addAnnotations } from '@shared/pdf/annotate'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { importNotes, noteThreads, readPdfNotes, replyToNote, setNoteState, summarizeNotes, textUnder, type PdfNote } from '@shared/review/pdfNotes'
import { preflightSource } from '@shared/preflight/source'
import { parseTg } from '@shared/tg/parse'
import { pdfFixture } from '../pdf/helpers'

const NOTE_AT = { x: 300, y: 600 }

/** text.pdf with a note on page 1 by Casey and a highlight with a comment on page 2 by Casey. */
async function reviewed(author = 'Casey'): Promise<Uint8Array> {
  let out = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'note', page: 1, rect: { x: NOTE_AT.x, y: NOTE_AT.y, w: 18, h: 18 }, text: 'Check this wording' }], { author })
  out = await addAnnotations(out, [{ kind: 'highlight', quote: 'Secret code', text: 'Is this public?' }], { author })
  return out
}

/** The annotation dictionaries of a page, with their references. */
async function raw(bytes: Uint8Array, page: number): Promise<{ ref: PDFRef; dict: PDFDict }[]> {
  const doc = await PDFDocument.load(bytes)
  const annots = doc.getPage(page - 1).node.Annots()
  return annots ? Array.from({ length: annots.size() }, (_, i) => ({ ref: annots.get(i) as PDFRef, dict: annots.lookup(i, PDFDict) })) : []
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b))
const names = (notes: PdfNote[]): string[] => notes.map((n) => `${n.page}:${n.kind}:${n.author}:${n.text}`)

describe('reading notes', () => {
  it('lists each note with its page, author, words and the words it highlights', async () => {
    const notes = await readPdfNotes(await reviewed(), { quotes: true })
    expect(names(notes)).toEqual(['1:Text:Casey:Check this wording', '2:Highlight:Casey:Is this public?'])
    expect(notes[0]).toMatchObject({ replyTo: null, state: null, quote: '' })
    expect(notes[1].quote).toBe('Secret code')
    expect(notes[0].id).toMatch(/^\d+ \d+ R$/)
  })

  it('has no notes in a file without any', async () => {
    expect(await readPdfNotes(pdfFixture('text.pdf'))).toEqual([])
  })
})

describe('reply and resolve (#72)', () => {
  it('writes a standard reply: /Text with /IRT to the note and /RT /R, which a reader shows as a thread', async () => {
    const base = await reviewed()
    const [note] = await readPdfNotes(base)
    const out = await replyToNote(base, note.id, 'Agreed, changing it', 'Jordan', new Date('2026-10-18T10:00:00Z'))
    const notes = await readPdfNotes(out)
    expect(names(notes)).toEqual(['1:Text:Casey:Check this wording', '1:Text:Jordan:Agreed, changing it', '2:Highlight:Casey:Is this public?'])
    expect(notes[1]).toMatchObject({ replyTo: note.id, date: '2026-10-18T10:00:00' })
    // The raw dictionary says what other readers look for.
    const reply = (await raw(out, 1))[1].dict
    expect((reply.get(PDFName.of('IRT')) as PDFRef).tag).toBe(note.id)
    expect(String(reply.get(PDFName.of('RT')))).toBe('/R')
    expect(String(reply.get(PDFName.of('Subtype')))).toBe('/Text')
    // pdf.js, as another reader, sees the link to the note it answers.
    const seen = await withPdfJs(out, {}, async (doc) => (await (await doc.getPage(1)).getAnnotations()) as { inReplyTo?: string | null; replyType?: string; contentsObj?: { str: string } }[])
    const answer = seen.find((a) => a.contentsObj?.str === 'Agreed, changing it')!
    expect(answer.inReplyTo).toBe(note.id.replace(/ (\d+) R$/, (_m, g) => `R${g === '0' ? '' : g}`).replace(' ', ''))
    expect(answer.replyType).toBe('R')
    // The thread groups the reply under its note.
    const threads = noteThreads(notes)
    expect(threads.map((t) => [t.note.text, t.replies.map((r) => r.text)])).toEqual([['Check this wording', ['Agreed, changing it']], ['Is this public?', []]])
  })

  it('does not change the file it was given, and refuses an empty reply or a note that is gone', async () => {
    const base = await reviewed()
    const copy = base.slice()
    const [note] = await readPdfNotes(base)
    await replyToNote(base, note.id, 'x', 'Jordan')
    expect(sameBytes(base, copy)).toBe(true)
    await expect(replyToNote(base, note.id, '  ', 'Jordan')).rejects.toThrow(/empty reply/)
    await expect(replyToNote(base, '999 0 R', 'x', 'Jordan')).rejects.toThrow(/not in this PDF/)
  })

  it('resolves a note with a Review state annotation, and reopens it', async () => {
    const base = await reviewed()
    const [note] = await readPdfNotes(base)
    const done = await setNoteState(base, note.id, true, 'Jordan', new Date('2026-10-18T11:00:00Z'))
    const read = await readPdfNotes(done)
    expect(read.filter((n) => n.state !== null).map((n) => [n.id, n.state])).toEqual([[note.id, 'Completed']])
    // The state annotation is not listed as a note of its own.
    expect(names(read)).toEqual(['1:Text:Casey:Check this wording', '2:Highlight:Casey:Is this public?'])
    expect(noteThreads(read)[0].resolved).toBe(true)
    const record = (await raw(done, 1))[1].dict
    expect(String(record.get(PDFName.of('StateModel')))).toBe('(Review)')
    expect(String(record.get(PDFName.of('State')))).toBe('(Completed)')
    expect(String(record.get(PDFName.of('RT')))).toBe('/R')
    // Open it again: the latest state wins.
    const reopened = await readPdfNotes(await setNoteState(done, note.id, false, 'Jordan', new Date('2026-10-18T12:00:00Z')))
    expect(reopened[0].state).toBe('None')
    expect(noteThreads(reopened)[0].resolved).toBe(false)
    // And a state set by a reader on a later note does not touch the other.
    expect(reopened[1].state).toBeNull()
  })

  it('keeps the notes it did not touch as they were', async () => {
    const base = await reviewed()
    const [note] = await readPdfNotes(base)
    const out = await replyToNote(base, note.id, 'Agreed', 'Jordan')
    expect((await raw(out, 2)).length).toBe(1)
    expect(await readPdfNotes(out, { quotes: true })).toHaveLength(3)
  })
})

describe('summarize', () => {
  it('lists the page, the author, the quoted words and the note, with replies and resolved ones marked', async () => {
    let bytes = await reviewed()
    const [note, high] = await readPdfNotes(bytes)
    bytes = await replyToNote(bytes, high.id, 'It is, remove it', 'Jordan')
    bytes = await setNoteState(bytes, note.id, true, 'Jordan')
    const notes = await readPdfNotes(bytes, { quotes: true })
    const md = summarizeNotes(notes, { name: 'Order.pdf', date: '18 October 2026' })
    expect(md.split('\n').slice(0, 8)).toEqual(['---', 'title: Notes on Order', 'date: 18 October 2026', 'style: paper', '---', '', '## Notes on Order', ''])
    expect(md).toContain('2 notes from 2 people, by page.')
    expect(md).toContain('### Page 1\n\n- **Casey**: Check this wording (resolved)')
    expect(md).toContain('### Page 2\n\n- **Casey** on "Secret code": Is this public?\n  - **Jordan** replied: It is, remove it')
    // It is a TG document that opens with nothing wrong.
    const doc = parseTg(md)
    expect(preflightSource(doc).errors).toBe(0)
    expect(doc.blocks.filter((b) => b.type === 'bullet').map((b) => b.level)).toEqual([1, 1, 2])
  })

  it('says so when there are no notes', () => {
    expect(summarizeNotes([], { name: 'Empty.pdf', date: 'today' })).toContain('Empty.pdf has no notes.')
  })

  it('keeps a note from becoming TG markup', () => {
    const odd: PdfNote = { id: '1 0 R', page: 1, kind: 'Text', author: 'A*B', text: '# **bold**\nnext line', date: '', quote: '', replyTo: null, state: null, rect: null }
    const md = summarizeNotes([odd], { name: 'X.pdf', date: 'today' })
    expect(md).toContain('- **AB**: bold next line')
  })
})

describe('text under a highlight', () => {
  it('takes the characters inside the boxes, part of a run included', () => {
    const items = [{ str: 'Hello wonderful world', x: 100, y: 500, w: 210, size: 10, page: 1 }]
    // Each character is 10 points wide here, so 'wonderful' is x 160 to 250.
    expect(textUnder(items, [{ x: 158, y: 498, w: 94, h: 14 }])).toBe('wonderful')
    expect(textUnder(items, [{ x: 158, y: 300, w: 94, h: 14 }])).toBe('')
  })
})

describe('import notes from copies (#73)', () => {
  it('adds the notes of a copy to the file by page, with their authors', async () => {
    const base = pdfFixture('text.pdf')
    const copy = await reviewed('Casey')
    const out = await importNotes(base, [{ name: 'Casey copy.pdf', bytes: copy }])
    expect(out).toMatchObject({ added: 2, skipped: 0, ignored: 0, copies: [{ name: 'Casey copy.pdf', added: 2, skipped: 0 }] })
    expect(names(await readPdfNotes(out.bytes))).toEqual(['1:Text:Casey:Check this wording', '2:Highlight:Casey:Is this public?'])
    // The highlight still highlights the same words on page 2.
    expect((await readPdfNotes(out.bytes, { quotes: true }))[1].quote).toBe('Secret code')
    expect(sameBytes(base, pdfFixture('text.pdf'))).toBe(true)
  })

  it('adds each note once when the same copy is imported twice, in one call or two', async () => {
    const base = pdfFixture('text.pdf')
    const copy = await reviewed('Casey')
    const once = await importNotes(base, [{ name: 'Casey copy.pdf', bytes: copy }])
    const twice = await importNotes(once.bytes, [{ name: 'Casey copy.pdf', bytes: copy }])
    expect(twice).toMatchObject({ added: 0, skipped: 2 })
    // Nothing changed, so there is no new file to write: the bytes are the ones given.
    expect(sameBytes(twice.bytes, once.bytes)).toBe(true)
    expect(await readPdfNotes(twice.bytes)).toHaveLength(2)
    const both = await importNotes(base, [{ name: 'a.pdf', bytes: copy }, { name: 'b.pdf', bytes: copy }])
    expect(both.copies).toEqual([{ name: 'a.pdf', added: 2, skipped: 0 }, { name: 'b.pdf', added: 0, skipped: 2 }])
    expect(await readPdfNotes(both.bytes)).toHaveLength(2)
  })

  it('skips the notes the file already has, and adds only what a reviewer put on top', async () => {
    const base = await reviewed('Casey')
    // A reviewer's copy: the same file, and a reply and a new note of their own.
    let copy: Uint8Array = base.slice()
    const [note] = await readPdfNotes(copy)
    copy = await replyToNote(copy, note.id, 'Agreed', 'Jordan')
    copy = await addAnnotations(copy, [{ kind: 'note', page: 3, rect: { x: 100, y: 100, w: 18, h: 18 }, text: 'Typo here' }], { author: 'Jordan' })
    const out = await importNotes(base, [{ name: 'Jordan.pdf', bytes: copy }])
    expect(out).toMatchObject({ added: 2, skipped: 2 })
    const notes = await readPdfNotes(out.bytes)
    expect(names(notes)).toEqual(['1:Text:Casey:Check this wording', '1:Text:Jordan:Agreed', '2:Highlight:Casey:Is this public?', '3:Text:Jordan:Typo here'])
    // The imported reply is a reply to the file's own note, not to a second copy of it.
    expect(notes[1].replyTo).toBe(notes[0].id)
    expect(notes.filter((n) => n.text === 'Check this wording')).toHaveLength(1)
    // And again: nothing new.
    expect((await importNotes(out.bytes, [{ name: 'Jordan.pdf', bytes: copy }])).added).toBe(0)
  })

  it('brings a note and the reply to it from a copy whose note the file does not have', async () => {
    const base = pdfFixture('text.pdf')
    let copy: Uint8Array = await reviewed('Casey')
    const [note] = await readPdfNotes(copy)
    copy = await replyToNote(copy, note.id, 'Agreed', 'Jordan')
    copy = await setNoteState(copy, note.id, true, 'Jordan')
    const out = await importNotes(base, [{ name: 'Mixed.pdf', bytes: copy }])
    const notes = await readPdfNotes(out.bytes)
    const threads = noteThreads(notes)
    expect(threads.map((t) => [t.note.author, t.replies.map((r) => r.author), t.resolved])).toEqual([['Casey', ['Jordan'], true], ['Casey', [], false]])
  })

  it('imports from several copies, keeps each reviewer, and leaves the copies untouched', async () => {
    const base = pdfFixture('text.pdf')
    const casey = await reviewed('Casey')
    const sam = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'note', page: 2, rect: { x: 50, y: 50, w: 18, h: 18 }, text: 'Sam says hello' }], { author: 'Sam' })
    const keep = [casey.slice(), sam.slice()]
    const out = await importNotes(base, [{ name: 'Casey.pdf', bytes: casey }, { name: 'Sam.pdf', bytes: sam }])
    expect(out.added).toBe(3)
    expect([...new Set((await readPdfNotes(out.bytes)).map((n) => n.author))].sort()).toEqual(['Casey', 'Sam'])
    expect(sameBytes(casey, keep[0]) && sameBytes(sam, keep[1])).toBe(true)
  })

  it('takes the copy\'s name as the author of a note that has none, and ignores pages the file lacks', async () => {
    const base = pdfFixture('text.pdf')
    const copy = await addAnnotations(pdfFixture('text.pdf'), [{ kind: 'note', page: 3, rect: { x: 50, y: 50, w: 18, h: 18 }, text: 'Anonymous' }], { author: '' })
    const [a] = (await raw(copy, 3)).map((x) => x.dict)
    a.delete(PDFName.of('T'))
    const doc = await PDFDocument.load(copy)
    doc.getPage(2).node.Annots()!.lookup(0, PDFDict).delete(PDFName.of('T'))
    const noName = await doc.save()
    const out = await importNotes(base, [{ name: 'Pat.pdf', bytes: noName }])
    expect((await readPdfNotes(out.bytes))[0].author).toBe('Pat')

    const short = await PDFDocument.load(pdfFixture('text.pdf'))
    short.removePage(2)
    ;(short as unknown as { pageCache: { invalidate(): void } }).pageCache.invalidate()
    const two = await short.save()
    const fewer = await importNotes(two, [{ name: 'Long.pdf', bytes: copy }])
    expect(fewer).toMatchObject({ added: 0, ignored: 1 })
  })

  it('opens in a reader with no complaint', async () => {
    const out = await importNotes(pdfFixture('text.pdf'), [{ name: 'Casey.pdf', bytes: await reviewed('Casey') }])
    const seen = await withPdfJs(out.bytes, {}, async (doc) => {
      const all: string[] = []
      for (let n = 1; n <= doc.numPages; n++) all.push(...(((await (await doc.getPage(n)).getAnnotations()) as { subtype: string }[]).map((a) => a.subtype)))
      return all
    })
    expect(seen.sort()).toEqual(['Highlight', 'Popup', 'Text'].filter((t) => t !== 'Popup').sort())
  })
})

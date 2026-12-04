import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { addAnnotations } from '@shared/pdf/annotate'
import { exportComments, importComments, readComments, summarizeComments } from '@shared/pdf/commentData'
import { PdfError } from '@shared/pdf/errors'
import { withPdfJs } from '@shared/pdf/pdfjs'
import { makePdf, pageTexts } from './helpers'

/** A two-page PDF with a highlight, a note, a cloud and ink by Casey, and Robin's reply to the note. */
async function reviewed(): Promise<{ base: Uint8Array; marked: Uint8Array }> {
  const base = await makePdf([{ lines: ['Move the convoy at dawn.'] }, { lines: ['Second page'] }])
  const marked0 = await addAnnotations(
    base,
    [
      { kind: 'highlight', quote: 'convoy at dawn', text: 'Confirm the time' },
      { kind: 'note', page: 1, rect: { x: 400, y: 700, w: 1, h: 1 }, text: 'Who leads?' },
      { kind: 'shape', shape: 'cloud', page: 2, rect: { x: 100, y: 500, w: 120, h: 60 }, text: 'Check this' },
      { kind: 'ink', page: 2, strokes: [[{ x: 100, y: 100 }, { x: 150, y: 140 }]], width: 2, color: 'blue' }
    ],
    { author: 'Casey' }
  )
  const doc = await PDFDocument.load(marked0)
  const page = doc.getPage(0)
  const annots = page.node.Annots()!
  const note = annots.asArray().find((r) => String((doc.context.lookup(r) as PDFDict).get(PDFName.of('Subtype'))) === '/Text')!
  const reply = doc.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [400, 700, 420, 720], IRT: note, T: PDFHexString.fromText('Robin'), Contents: PDFHexString.fromText('Second platoon leads.'), M: PDFString.of("D:20261204100000Z") })
  page.node.addAnnot(doc.context.register(reply))
  return { base, marked: await doc.save() }
}

describe('comments as data', () => {
  it('reads the comments with their authors, and the reply linked to its note', async () => {
    const list = await readComments((await reviewed()).marked)
    expect(list.map((c) => [c.page, c.kind, c.author, c.text])).toEqual([
      [1, 'Highlight', 'Casey', 'Confirm the time'],
      [1, 'Note', 'Casey', 'Who leads?'],
      [1, 'Note', 'Robin', 'Second platoon leads.'],
      [2, 'Rectangle', 'Casey', 'Check this'],
      [2, 'Ink', 'Casey', '']
    ])
    expect(list[2].replyTo).toBe(list[1].name)
    expect(list[2].date?.toISOString()).toBe('2026-12-04T10:00:00.000Z')
  })

  it('summarizes them as a new PDF, page by page, replies under what they answer', async () => {
    const out = await summarizeComments((await reviewed()).marked, 'Orders.pdf')
    const text = (await pageTexts(out)).join('\n')
    expect(text).toContain('Comments on Orders.pdf')
    expect(text).toContain('5 comments')
    expect(text.indexOf('Page 1')).toBeLessThan(text.indexOf('Page 2'))
    expect(text.indexOf('Who leads?')).toBeLessThan(text.indexOf('Reply'))
    expect(text).toContain('Second platoon leads.')
    await expect(summarizeComments((await reviewed()).base, 'x')).rejects.toThrow('no comments')
  })

  for (const format of ['xfdf', 'fdf'] as const) {
    it(`round-trips through ${format.toUpperCase()}: same comments, reply still linked, and a second import adds nothing`, async () => {
      const { base, marked } = await reviewed()
      const { data, count } = await exportComments(marked, format, 'Orders.pdf')
      expect(count).toBe(5)
      const head = new TextDecoder('latin1').decode(data.subarray(0, 40))
      expect(head).toContain(format === 'xfdf' ? '<?xml' : '%FDF-1.2')
      const first = await importComments(base, data)
      expect([first.added, first.skipped]).toEqual([5, 0])
      const back = await readComments(first.bytes)
      const before = await readComments(marked)
      expect(back.map((c) => [c.page, c.kind, c.author, c.text])).toEqual(before.map((c) => [c.page, c.kind, c.author, c.text]))
      expect(back[2].replyTo).toBe(back[1].name)
      // pdf.js sees the highlight where it was, and the ink's strokes.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const seen = (await withPdfJs(first.bytes, {}, async (doc) => [...(await (await doc.getPage(1)).getAnnotations()), ...(await (await doc.getPage(2)).getAnnotations())])) as any[]
      expect(seen.find((a) => a.subtype === 'Highlight').quadPoints).toHaveLength(8)
      expect(seen.find((a) => a.subtype === 'Ink').inkLists[0]).toHaveLength(4)
      const again = await importComments(first.bytes, data)
      expect([again.added, again.skipped]).toEqual([0, 5])
    })
  }

  it('reads XFDF as Acrobat writes it: rich text, flags, a reply by name', async () => {
    const base = await makePdf([{ lines: ['One page'] }])
    const xfdf = `<?xml version="1.0" encoding="UTF-8" ?>
<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve"><annots>
<text color="#FFFF00" creationdate="D:20261201090000-05'00'" flags="print,nozoom,norotate" date="D:20261201090500-05'00'" name="a1" icon="Comment" page="0" rect="100,700,120,720" subject="Note" title="Ana &amp; Co"><contents-richtext><body xmlns="http://www.w3.org/1999/xhtml"><p>First &lt;line&gt;</p><p>Second</p></body></contents-richtext></text>
<text page="0" rect="100,700,120,720" inreplyto="a1" name="a2" title="Sam"><contents>Agreed</contents></text>
<square page="0" rect="50,50,150,100" color="#E52237" width="2" style="cloudy" intensity="1" name="a3" title="Sam"/>
<widget page="0"/>
</annots><f href="One.pdf"/></xfdf>`
    const r = await importComments(base, new TextEncoder().encode(xfdf))
    expect(r.added).toBe(3)
    const list = await readComments(r.bytes)
    expect(list.map((c) => [c.author, c.text])).toEqual([
      ['Ana & Co', 'First <line>\nSecond'],
      ['Sam', 'Agreed'],
      ['Sam', '']
    ])
    expect(list[1].replyTo).toBe('a1')
    const doc = await PDFDocument.load(r.bytes)
    const sq = doc.getPage(0).node.Annots()!.lookup(2, PDFDict)
    expect(String(sq.lookup(PDFName.of('BE'), PDFDict).get(PDFName.of('S')))).toBe('/C')
    expect(list[0].date?.toISOString()).toBe('2026-12-01T14:05:00.000Z')
  })

  it('refuses a file that is neither', async () => {
    const base = await makePdf([{ lines: ['x'] }])
    await expect(importComments(base, new TextEncoder().encode('hello'))).rejects.toBeInstanceOf(PdfError)
    await expect(exportComments(base, 'xfdf', 'x.pdf')).rejects.toThrow('no comments')
  })
})

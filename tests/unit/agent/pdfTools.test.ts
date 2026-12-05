// Every pdf_* tool on PDFs made with pdf-lib. The file layer (src/main/agent/pdfRun.ts) is what the MCP tools and the
// command line both call, so these tests run the tools the way an agent would: paths in, new files out.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from 'pdf-lib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { setOutline } from '@shared/pdf/finish'
import { readOutline } from '@shared/pdf/outline'
import { runPdfTool, type PdfEnv } from '../../../src/main/agent/pdfRun'
import { setFontSource } from '@shared/pdf/fonts'
import { nodeFontSource } from '../../../src/main/systemFonts'
import { makePdf, numbered, pageTexts, pdfFixture } from '../pdf/helpers'
import { BUNDLED, memorySource } from '../pdf/fontHelpers'
import { expectNoClaim, expectPdfA, withClaim } from '../pdf/pdfaClaim'

const FONTS = join(__dirname, '../../../node_modules/pdfjs-dist/standard_fonts')
const dir = (): string => mkdtempSync(join(tmpdir(), 'press-pdf-'))
const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex')
const env = (base: string | null = null, policy: 'agent' | 'cli' = 'agent'): PdfEnv => ({ base, policy, author: 'Test agent', standardFonts: FONTS })
const put = (path: string, bytes: Uint8Array): string => {
  writeFileSync(path, bytes)
  return path
}
const pdfOf = async (path: string, pages: number, tag = 'Doc'): Promise<string> =>
  put(path, await makePdf(Array.from({ length: pages }, (_, i) => ({ lines: [`${tag} page ${i + 1}`] }))))
const fileOf = (name: string): string => put(join(dir(), name), pdfFixture(name))

const json = async (tool: string, args: Record<string, unknown>, e: PdfEnv = env()): Promise<Record<string, any>> => {
  const r = await runPdfTool(tool, args, e)
  if (!('json' in r)) throw new Error('expected JSON')
  return r.json as Record<string, any>
}
const bytesOf = (p: string): Uint8Array => new Uint8Array(readFileSync(p))
const pagesOf = async (p: string): Promise<number> => (await PDFDocument.load(bytesOf(p))).getPageCount()
const baseName = (p: string): string => p.replace(/^.*[\\/]/, '')

describe('pdf_info and pdf_text', () => {
  it('pdf_info reports pages, sizes, text layer, metadata, form fields and annotations', async () => {
    const info = await json('pdf_info', { path: fileOf('form.pdf') })
    expect(info.pages).toBe(1)
    expect(info.pageSizes[0]).toMatchObject({ page: 1, rotation: 0 })
    expect(info.encrypted).toBe(false)
    expect(info.formFields.map((f: { name: string; type: string }) => `${f.name}:${f.type}`)).toContain('Full Name:text')
    expect(info.formFields.find((f: { name: string }) => f.name === 'Country').options).toEqual(['Canada', 'France', 'Japan'])
    const text = await json('pdf_info', { path: fileOf('text.pdf') })
    expect(text).toMatchObject({ pages: 3, title: 'Text fixture' })
    expect(text.pageSizes.map((p: { hasText: boolean }) => p.hasText)).toEqual([true, true, true])
    const scan = await json('pdf_info', { path: fileOf('scanned.pdf') })
    expect(scan.pageSizes.every((p: { hasText: boolean }) => !p.hasText)).toBe(true)
  })

  it('pdf_info counts annotations by type', async () => {
    const d = dir()
    const p = await pdfOf(join(d, 'a.pdf'), 1)
    const marked = await json('pdf_annotate', { path: p, out_path: join(d, 'm.pdf'), items: [{ kind: 'note', page: 1, rect: [72, 600, 100, 620], text: 'Check this.' }] })
    expect(await json('pdf_info', { path: marked.path })).toMatchObject({ annotations: 1, annotationTypes: { Text: 1 } })
  })

  it('an encrypted PDF reports itself instead of failing', async () => {
    const info = await json('pdf_info', { path: fileOf('encrypted.pdf') })
    expect(info.encrypted).toBe(true)
    expect(info.note).toMatch(/password protected/)
    await expect(runPdfTool('pdf_text', { path: fileOf('encrypted.pdf') }, env())).rejects.toThrow(/password/)
  })

  it('pdf_text reads the pages asked for, in the order written, with the text of each', async () => {
    const p = await pdfOf(join(dir(), 'a.pdf'), 3)
    const all = await json('pdf_text', { path: p })
    expect(all.pages.map((x: { page: number }) => x.page)).toEqual([1, 2, 3])
    expect(all.pages[1].text).toContain('Doc page 2')
    const some = await json('pdf_text', { path: p, pages: '3,1' })
    expect(some.pages.map((x: { page: number }) => x.page)).toEqual([3, 1])
  })

  it('says what is wrong with a page list, a missing file, a folder or a damaged file', async () => {
    const d = dir()
    const p = await pdfOf(join(d, 'a.pdf'), 2)
    await expect(runPdfTool('pdf_text', { path: p, pages: '5' }, env())).rejects.toThrow(/Page 5 doesn't exist; the PDF has 2 pages/)
    await expect(runPdfTool('pdf_info', { path: join(d, 'nope.pdf') }, env())).rejects.toThrow(/There is no file at .*nope\.pdf/)
    await expect(runPdfTool('pdf_info', { path: d }, env())).rejects.toThrow(/is a folder/)
    await expect(runPdfTool('pdf_info', { path: fileOf('broken.pdf') }, env())).rejects.toThrow(/can't read this PDF/)
  })

  it("a relative path starts from the focused document's folder, and needs one", async () => {
    const d = dir()
    await pdfOf(join(d, 'rel.pdf'), 2)
    expect((await json('pdf_info', { path: 'rel.pdf' }, env(d))).pages).toBe(2)
    await expect(runPdfTool('pdf_info', { path: 'rel.pdf' }, env(null))).rejects.toThrow(/relative path/)
  })
})

describe('pdf_merge, pdf_split and pdf_pages', () => {
  it('merge joins whole files or chosen pages, in order, and counts the pages', async () => {
    const d = dir()
    const a = await pdfOf(join(d, 'a.pdf'), 3, 'A')
    const b = await pdfOf(join(d, 'b.pdf'), 4, 'B')
    const r = await json('pdf_merge', { inputs: [{ path: a }, { path: b, pages: '2-3' }], out_path: join(d, 'm.pdf') })
    expect(r.pages).toBe(5)
    expect(await pageTexts(bytesOf(r.path))).toEqual(['A page 1', 'A page 2', 'A page 3', 'B page 2', 'B page 3'])
  })

  it("merge keeps the inputs' outlines, one entry per file", async () => {
    const d = dir()
    const a = put(join(d, 'a.pdf'), await setOutline(await makePdf([{ lines: ['One'] }, { lines: ['Two'] }]), [{ title: 'Second', page: 2 }]))
    const r = await json('pdf_merge', { inputs: [{ path: a }, { path: a }], out_path: join(d, 'm.pdf') })
    expect(r.pages).toBe(4)
    expect(await readOutline(bytesOf(r.path))).toEqual([
      { title: 'a', page: 1, children: [{ title: 'Second', page: 2 }] },
      { title: 'a', page: 3, children: [{ title: 'Second', page: 4 }] }
    ])
  })

  it('split writes one new file per range, named after the input, and never reuses a name', async () => {
    const d = dir()
    const a = await pdfOf(join(d, 'a.pdf'), 6)
    const r = await json('pdf_split', { path: a, ranges: ['1-2', '3-6'] })
    expect(r.paths.map(baseName)).toEqual(['a (pages 1-2).pdf', 'a (pages 3-6).pdf'])
    expect(await pagesOf(r.paths[0])).toBe(2)
    expect(await pagesOf(r.paths[1])).toBe(4)
    const again = await json('pdf_split', { path: a, ranges: ['1-2'] })
    expect(baseName(again.paths[0])).toBe('a (pages 1-2 2).pdf')
    const out = await json('pdf_split', { path: a, ranges: ['1'], out_dir: join(d, 'parts') })
    expect(out.paths[0]).toBe(join(d, 'parts', 'a (pages 1).pdf'))
    await expect(runPdfTool('pdf_split', { path: a, ranges: ['1-9'] }, env())).rejects.toThrow(/Page 9 doesn't exist; the PDF has 6 pages/)
  })

  it('pages applies rotate, delete, move, insert_blank and insert_from in order', async () => {
    const d = dir()
    const a = put(join(d, 'a.pdf'), await numbered(5, 'A'))
    const other = await pdfOf(join(d, 'o.pdf'), 2, 'O')
    const out = join(d, 'edited.pdf')
    const r = await json('pdf_pages', {
      path: a,
      out_path: out,
      ops: [
        { op: 'rotate', pages: '1', degrees: 90 },
        { op: 'delete', pages: '5' },
        { op: 'move', pages: '4', before: 1 },
        { op: 'insert_blank', before: 1, size: 'a4' },
        { op: 'insert_from', before: 6, path: other, pages: '2' }
      ]
    })
    expect(r.pages).toBe(6)
    const doc = await PDFDocument.load(bytesOf(out))
    expect(doc.getPage(0).getWidth()).toBeCloseTo(595.28, 1) // the blank A4 is first
    const texts = await pageTexts(bytesOf(out))
    expect(texts[1]).toBe('A 4') // the moved page is now second
    expect(texts[5]).toBe('O page 2')
    expect(doc.getPage(2).getRotation().angle).toBe(90)
  })

  it('says which step failed', async () => {
    const a = await pdfOf(join(dir(), 'a.pdf'), 2)
    await expect(runPdfTool('pdf_pages', { path: a, ops: [{ op: 'delete', pages: '1' }, { op: 'delete', pages: '2' }] }, env())).rejects.toThrow(/Step 2 \(delete\): Page 2 doesn't exist; the PDF has 1 page/)
    await expect(runPdfTool('pdf_pages', { path: a, ops: [{ op: 'insert_blank', before: 9 }] }, env())).rejects.toThrow(/the PDF has 2 pages/)
    await expect(runPdfTool('pdf_pages', { path: a, ops: [{ op: 'insert_from', before: 1, path: join(dir(), 'none.pdf') }] }, env())).rejects.toThrow(/There is no file at/)
  })
})

describe('pdf_fill_form', () => {
  it('fills text, check box and dropdown fields, and can flatten', async () => {
    const d = dir()
    const p = fileOf('form.pdf')
    const r = await json('pdf_fill_form', { path: p, values: { 'Full Name': 'A. Smith', Agree: true, Country: 'France' }, out_path: join(d, 'filled.pdf') })
    expect(r.filled).toBe(3)
    const fields = (await json('pdf_info', { path: join(d, 'filled.pdf') })).formFields as { name: string; value: unknown }[]
    const by = Object.fromEntries(fields.map((f) => [f.name, f.value]))
    expect(by).toMatchObject({ 'Full Name': 'A. Smith', Agree: true, Country: 'France' })
    const flat = await json('pdf_fill_form', { path: p, values: { 'Full Name': 'Flat' }, flatten: true, out_path: join(d, 'flat.pdf') })
    expect(flat.flattened).toBe(true)
    expect((await json('pdf_info', { path: join(d, 'flat.pdf') })).formFields).toEqual([])
    expect((await pageTexts(bytesOf(join(d, 'flat.pdf'))))[0]).toContain('Flat')
  })

  it('with unknown fields, the error lists the real ones', async () => {
    const p = fileOf('form.pdf')
    const e = (await runPdfTool('pdf_fill_form', { path: p, values: { Nmae: 'x', Colour2: 'red' } }, env()).catch((x: unknown) => x)) as PdfError
    expect(e).toBeInstanceOf(PdfError)
    expect(e.message).toContain('"Nmae", "Colour2"')
    expect(e.message).toContain('Full Name, Notes, Agree, Colour, Country, Skills')
    const none = await pdfOf(join(dir(), 'plain.pdf'), 1)
    await expect(runPdfTool('pdf_fill_form', { path: none, values: { Name: 'x' } }, env())).rejects.toThrow(/has no form fields/)
  })

  it('fills non-Latin values with the fonts main hands the PDF tools', async () => {
    // As main sets it at start: the Windows font folders (none off Windows) and resources/fonts.
    const fonts = nodeFontSource(join(__dirname, '../../../resources'))
    setFontSource(fonts)
    try {
      const d = dir()
      const cjk = (await fonts.faces()).some((f) => /^(Microsoft YaHei|Yu Gothic|Malgun Gothic|Microsoft JhengHei)$/.test(f.family))
      const value = cjk ? 'Ωmega Жанна 東京' : 'Ωmega Жанна'
      const r = await json('pdf_fill_form', { path: fileOf('form.pdf'), values: { 'Full Name': value }, out_path: join(d, 'filled.pdf') })
      expect(r.filled).toBe(1)
      const fields = (await json('pdf_info', { path: join(d, 'filled.pdf') })).formFields as { name: string; value: unknown }[]
      expect(fields.find((f) => f.name === 'Full Name')?.value).toBe(value)
      await json('pdf_fill_form', { path: fileOf('form.pdf'), values: { 'Full Name': value }, flatten: true, out_path: join(d, 'flat.pdf') })
      expect((await pageTexts(bytesOf(join(d, 'flat.pdf'))))[0]).toContain(value)
    } finally {
      setFontSource(null)
    }
  }, 60_000)
})

describe('pdf_annotate and pdf_mark_redactions', () => {
  const annots = async (p: string, page: number): Promise<string[]> => {
    const list = (await PDFDocument.load(bytesOf(p))).getPage(page).node.Annots()
    return Array.from({ length: list?.size() ?? 0 }, (_, i) => String(list!.lookup(i, PDFDict).get(PDFName.of('Subtype'))))
  }

  it('adds highlights, notes and free text as the agent, placing a quote by its text', async () => {
    const d = dir()
    const p = await pdfOf(join(d, 'a.pdf'), 2)
    const r = await json('pdf_annotate', {
      path: p,
      out_path: join(d, 'marked.pdf'),
      items: [
        { kind: 'highlight', quote: 'Doc page 2', color: '#ffee00' },
        { kind: 'note', page: 1, rect: [72, 600, 100, 620], text: 'Check this.' },
        { kind: 'free_text', page: 1, rect: [72, 500, 300, 540], text: 'Added text' }
      ]
    })
    expect(r.added).toBe(3)
    expect(await annots(r.path, 0)).toEqual(['/Text', '/FreeText'])
    expect(await annots(r.path, 1)).toEqual(['/Highlight'])
    const doc = await PDFDocument.load(bytesOf(r.path))
    const by = doc.getPage(0).node.Annots()!.lookup(0, PDFDict).lookup(PDFName.of('T'), PDFString, PDFHexString)
    expect(by.decodeText()).toBe('Test agent')
  })

  it('a quote that is not on the page, or a page that does not exist, is a plain error', async () => {
    const p = await pdfOf(join(dir(), 'a.pdf'), 1)
    await expect(runPdfTool('pdf_annotate', { path: p, items: [{ kind: 'highlight', quote: 'never written' }] }, env())).rejects.toThrow(/never written/)
    await expect(runPdfTool('pdf_annotate', { path: p, items: [{ kind: 'note', page: 9, rect: [0, 0, 10, 10], text: 'x' }] }, env())).rejects.toThrow(/Page 9 doesn't exist/)
  })

  it('redactions are marks only: the text is still in the file', async () => {
    const d = dir()
    const p = await pdfOf(join(d, 'a.pdf'), 1)
    const r = await json('pdf_mark_redactions', { path: p, out_path: join(d, 'red.pdf'), items: [{ quote: 'Doc page 1', reason: 'Names a person' }] })
    expect(r.marked).toBe(1)
    expect(r.note).toMatch(/marks only/)
    expect(await annots(r.path, 0)).toEqual(['/Redact'])
    expect((await pageTexts(bytesOf(r.path)))[0]).toContain('Doc page 1')
  })
})

describe('the tools never change their input, and name their output', () => {
  it('without out_path every pdf-write tool writes "<name> (edited).pdf" beside the input; the input hash is the same', async () => {
    const d = dir()
    const a = await pdfOf(join(d, 'a.pdf'), 3)
    const b = await pdfOf(join(d, 'b.pdf'), 1)
    const form = put(join(d, 'form.pdf'), pdfFixture('form.pdf'))
    const hashes = { a: sha(a), b: sha(b), form: sha(form) }
    const calls: [string, Record<string, unknown>][] = [
      ['pdf_merge', { inputs: [{ path: a }, { path: b }] }],
      ['pdf_pages', { path: a, ops: [{ op: 'rotate', pages: '1', degrees: 180 }] }],
      ['pdf_fill_form', { path: form, values: { Notes: 'x' } }],
      ['pdf_annotate', { path: a, items: [{ kind: 'note', page: 1, rect: [0, 0, 20, 20], text: 'n' }] }],
      ['pdf_mark_redactions', { path: a, items: [{ page: 1, rect: [0, 0, 20, 20], reason: 'r' }] }]
    ]
    const made: string[] = []
    for (const [tool, args] of calls) made.push((await json(tool, args)).path)
    expect(made.map(baseName)).toEqual(['a (edited).pdf', 'a (edited 2).pdf', 'form (edited).pdf', 'a (edited 3).pdf', 'a (edited 4).pdf'])
    expect({ a: sha(a), b: sha(b), form: sha(form) }).toEqual(hashes)
    expect(readdirSync(d).filter((f) => f.includes('edited'))).toHaveLength(5)
  })

  it('calls that run at the same time never pick the same name', async () => {
    const d = dir()
    const a = await pdfOf(join(d, 'a.pdf'), 2)
    const made = await Promise.all([1, 2, 3, 4].map(() => json('pdf_pages', { path: a, ops: [{ op: 'rotate', pages: '1', degrees: 90 }] })))
    expect(new Set(made.map((m) => m.path)).size).toBe(4)
  })

  it('refuses an out_path that is the input, one that exists (an agent never overwrites), or one with the wrong ending', async () => {
    const d = dir()
    const a = await pdfOf(join(d, 'a.pdf'), 2)
    const before = sha(a)
    const ops = [{ op: 'delete', pages: '1' }]
    await expect(runPdfTool('pdf_pages', { path: a, ops, out_path: a }, env())).rejects.toThrow(/out_path is an input file/)
    await expect(runPdfTool('pdf_pages', { path: a, ops, out_path: join(d, 'A.PDF') }, env())).rejects.toThrow(/out_path is an input file/)
    const other = await pdfOf(join(d, 'other.pdf'), 1)
    await expect(runPdfTool('pdf_pages', { path: a, ops, out_path: other }, env())).rejects.toThrow(/already exists/)
    await expect(runPdfTool('pdf_pages', { path: a, ops, out_path: join(d, 'x.txt') }, env())).rejects.toThrow(/must end in \.pdf/)
    expect(sha(a)).toBe(before)
    expect(existsSync(join(d, 'x.txt'))).toBe(false)
    // The merge cannot overwrite one of its own inputs either, not even from the command line.
    await expect(runPdfTool('pdf_merge', { inputs: [{ path: a }, { path: other }], out_path: other }, env(d, 'cli'))).rejects.toThrow(/input/)
  })

  it('the command line may replace a file that is not the input', async () => {
    const d = dir()
    const a = await pdfOf(join(d, 'a.pdf'), 2)
    const target = await pdfOf(join(d, 'target.pdf'), 1)
    const r = await json('pdf_pages', { path: a, ops: [{ op: 'delete', pages: '1' }], out_path: target }, env(d, 'cli'))
    expect(r.path).toBe(target)
    expect(await pagesOf(target)).toBe(1)
  })

  it('a failed split leaves no part files behind', async () => {
    const d = dir()
    const a = await pdfOf(join(d, 'a.pdf'), 2)
    await expect(runPdfTool('pdf_split', { path: a, ranges: ['1', '5'] }, env())).rejects.toThrow(/Page 5/)
    expect(readdirSync(d)).toEqual(['a.pdf'])
  })
})

describe('pdf_to_document', () => {
  it('writes a TG Markdown draft at out_path and never overwrites one', async () => {
    const d = dir()
    const p = put(join(d, 'guide.pdf'), pdfFixture('text.pdf'))
    const r = await json('pdf_to_document', { path: p, out_path: join(d, 'draft.md') })
    const md = readFileSync(r.path, 'utf8')
    expect(md).toContain('title: Text fixture')
    expect(r.pages).toBe(3)
    expect(r.note).toMatch(/draft/i)
    await expect(runPdfTool('pdf_to_document', { path: p, out_path: join(d, 'draft.md') }, env())).rejects.toThrow(/already exists/)
    await expect(runPdfTool('pdf_to_document', { path: p }, env())).rejects.toThrow(/Give out_path/)
    await expect(runPdfTool('pdf_to_document', { path: p, out_path: join(d, 'draft.pdf') }, env())).rejects.toThrow(/must end in \.md/)
  })
})

describe('other tools', () => {
  it('pdf_render_page needs the render window, and passes the bytes and scale to it', async () => {
    const p = await pdfOf(join(dir(), 'a.pdf'), 2)
    await expect(runPdfTool('pdf_render_page', { path: p, page: 1 }, env())).rejects.toThrow(/window that LeafWorks renders in/)
    let seen: [number, number, number] | null = null
    const r = await runPdfTool('pdf_render_page', { path: p, page: 2, scale: 1.5 }, {
      ...env(),
      renderPage: async (bytes, page, scale) => {
        seen = [bytes.length > 100 ? 1 : 0, page, scale]
        return { png: Buffer.from([1]), width: 1, height: 1, pages: 2 }
      }
    })
    expect(seen).toEqual([1, 2, 1.5])
    expect('image' in r && r.image.pages).toBe(2)
    await expect(runPdfTool('pdf_nothing', {}, env())).rejects.toThrow(/not a PDF tool/)
  })
})

describe('an edited copy of a PDF/A file stays PDF/A, or the result says why not', () => {
  beforeAll(() => setFontSource(memorySource(BUNDLED)))
  afterAll(() => setFontSource(null))
  const claimedFile = async (name: string, fixture = 'text.pdf'): Promise<string> => put(join(dir(), name), await withClaim(pdfFixture(fixture)))

  it('pdf_pages, pdf_fill_form, pdf_annotate, pdf_mark_redactions and pdf_import_comments write PDF/A-2b and say so', async () => {
    const d = dir()
    const text = await claimedFile('text.pdf')
    const pages = await json('pdf_pages', { path: text, out_path: join(d, 'pages.pdf'), ops: [{ op: 'rotate', pages: 'all', degrees: 90 }] })
    const form = await json('pdf_fill_form', { path: await claimedFile('form.pdf', 'form.pdf'), values: { 'Full Name': 'A. Smith' }, out_path: join(d, 'form.pdf') })
    const notes = await json('pdf_annotate', { path: text, out_path: join(d, 'notes.pdf'), items: [{ kind: 'note', page: 1, rect: [72, 600, 100, 620], text: 'Check this.' }] })
    const marks = await json('pdf_mark_redactions', { path: text, out_path: join(d, 'marks.pdf'), items: [{ page: 1, rect: [72, 600, 200, 620], reason: 'Test' }] })
    const xfdf = await json('pdf_export_comments', { path: notes.path, out_path: join(d, 'notes.xfdf') })
    const imported = await json('pdf_import_comments', { path: text, from: xfdf.path, out_path: join(d, 'imported.pdf') })
    expect(imported.added).toBe(1)
    for (const [name, r] of Object.entries({ pages, form, notes, marks, imported })) {
      expect(r.pdfa, name).toBe('It is PDF/A-2b.')
      await expectPdfA(bytesOf(r.path), `agent-${name}.pdf`)
    }
  })

  it('a file that can not stay PDF/A is written without its claim and the result says why; a file with no claim gets no pdfa', async () => {
    const d = dir()
    const doc = await PDFDocument.create({ updateMetadata: false })
    const page = doc.addPage([400, 400])
    page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream('BT /F1 14 Tf 40 300 Td (Rare font) Tj ET')))
    page.node.set(PDFName.of('Resources'), doc.context.obj({ Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'ZzRareDisplay' } } }))
    const rare = put(join(d, 'rare.pdf'), await withClaim(await doc.save()))
    const r = await json('pdf_annotate', { path: rare, out_path: join(d, 'rare-notes.pdf'), items: [{ kind: 'note', page: 1, rect: [72, 300, 100, 320], text: 'x' }] })
    expect(r.pdfa).toMatch(/^It is no longer PDF\/A: the font Zz Rare Display isn't in the file/)
    await expectNoClaim(bytesOf(r.path))
    const plain = await json('pdf_pages', { path: fileOf('text.pdf'), out_path: join(d, 'plain.pdf'), ops: [{ op: 'rotate', pages: 'all', degrees: 90 }] })
    expect(plain).not.toHaveProperty('pdfa')
  })
})

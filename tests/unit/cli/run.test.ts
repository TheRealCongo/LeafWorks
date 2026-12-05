// The pdf commands of the command line, run the way main/cli.ts runs them: arguments in, files out, an exit code.
// Rendering and BaseWorks are not involved, so these run without Electron.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setFontSource } from '@shared/pdf/fonts'
import { readOutline } from '@shared/pdf/outline'
import { setOutline } from '@shared/pdf/finish'
import { pdfInfo } from '@shared/pdf/info'
import { runCli, type CliEnv } from '../../../src/main/cli'
import { fileHolds, makePdf, pageTexts, pdfFixture } from '../pdf/helpers'
import { BUNDLED, memorySource } from '../pdf/fontHelpers'
import { expectNoClaim, expectPdfA, withClaim } from '../pdf/pdfaClaim'

const dir = (): string => mkdtempSync(join(tmpdir(), 'press-cli-'))
const put = (path: string, bytes: Uint8Array): string => {
  writeFileSync(path, bytes)
  return path
}
const bytes = (p: string): Uint8Array => new Uint8Array(readFileSync(p))

interface Ran {
  code: number
  out: string
  err: string
}

async function run(cwd: string, args: string[], hasDisplay = false): Promise<Ran> {
  let out = ''
  let err = ''
  const env: CliEnv = {
    cwd,
    out: (t) => void (out += t),
    err: (t) => void (err += t),
    exe: 'LeafWorks.exe',
    launch: ['LeafWorks.exe', '--background'],
    version: '9.9.9',
    resources: cwd,
    userData: cwd,
    hasDisplay,
    history: {} as CliEnv['history']
  }
  return { code: await runCli(args, env), out, err }
}

const pages = (n: number, tag: string): Promise<Uint8Array> => makePdf(Array.from({ length: n }, (_, i) => ({ lines: [`${tag} ${i + 1}`] })))

describe('exit codes', () => {
  it('2 for a command line that is wrong and a file that is missing', async () => {
    const d = dir()
    const bad = await run(d, ['pdf', 'merge', 'a.pdf'])
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('pdf merge needs at least two PDFs to join')
    const missing = await run(d, ['pdf', 'info', 'nope.pdf'])
    expect(missing.code).toBe(2)
    expect(missing.err).toMatch(/There is no file at .*nope\.pdf/)
    const pack = await run(d, ['package', 'a.md', '-o', 'a.leafworks'])
    expect(pack.code).toBe(2)
    expect(pack.err).toMatch(/There is no document at .*a\.md/)
    expect(await run(d, ['--version'])).toMatchObject({ code: 0, out: 'LeafWorks.exe 9.9.9\n' })
    expect((await run(d, ['help', 'pdf stamp'])).out).toContain('Usage: LeafWorks.exe pdf stamp')
  })

  it('export without a display (a Linux job outside xvfb-run) exits 2 and says what to run', async () => {
    const d = dir()
    writeFileSync(join(d, 'doc.md'), '---\ntitle: X\n---\n')
    const r = await run(d, ['export', 'doc.md'], false)
    expect(r.code).toBe(2)
    expect(r.err).toMatch(/needs a display.*xvfb-run/)
  })
})

describe('pdf merge', () => {
  it('joins the files, takes --pages for the file before it, and keeps or drops the outlines', async () => {
    const d = dir()
    const a = put(join(d, 'a.pdf'), await setOutline(await pages(3, 'A'), [{ title: 'Third', page: 3 }]))
    put(join(d, 'b.pdf'), await pages(4, 'B'))
    const r = await run(d, ['pdf', 'merge', 'a.pdf', 'b.pdf', '--pages', '2-3', '-o', 'm.pdf'])
    expect(r).toMatchObject({ code: 0, err: '' })
    expect(r.out).toBe(`Wrote ${join(d, 'm.pdf')} (5 pages).\n`)
    expect(await pageTexts(bytes(join(d, 'm.pdf')))).toEqual(['A 1', 'A 2', 'A 3', 'B 2', 'B 3'])
    expect(await readOutline(bytes(join(d, 'm.pdf')))).toEqual([{ title: 'a', page: 1, children: [{ title: 'Third', page: 3 }] }, { title: 'b', page: 4 }])
    await run(d, ['pdf', 'merge', 'a.pdf', 'b.pdf', '--no-outlines', '-o', 'plain.pdf'])
    expect(await readOutline(bytes(join(d, 'plain.pdf')))).toEqual([])
    expect(bytes(a).length).toBeGreaterThan(0)
  })

  it('one PDF with --pages makes a new PDF of those pages (the extract command the PDF page copies)', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(5, 'A'))
    const r = await run(d, ['pdf', 'merge', 'a.pdf', '--pages', '2-3,5', '-o', 'a (extracted).pdf'])
    expect(r.code).toBe(0)
    expect(await pageTexts(bytes(join(d, 'a (extracted).pdf')))).toEqual(['A 2', 'A 3', 'A 5'])
  })

  it('merge then info: the page count is the sum', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(3, 'A'))
    put(join(d, 'b.pdf'), await pages(4, 'B'))
    await run(d, ['pdf', 'merge', 'a.pdf', 'b.pdf', '-o', 'm.pdf'])
    const info = JSON.parse((await run(d, ['pdf', 'info', 'm.pdf', '--json'])).out)
    expect(info.pages).toBe(7)
  })

  it('replaces an output that is not an input, but never an input', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(1, 'A'))
    put(join(d, 'b.pdf'), await pages(1, 'B'))
    put(join(d, 'old.pdf'), await pages(5, 'Old'))
    expect((await run(d, ['pdf', 'merge', 'a.pdf', 'b.pdf', '-o', 'old.pdf'])).code).toBe(0)
    expect((await pdfInfo(bytes(join(d, 'old.pdf')), { skipText: true })).pageCount).toBe(2)
    const same = await run(d, ['pdf', 'merge', 'a.pdf', 'b.pdf', '-o', 'a.pdf'])
    expect(same.code).toBe(2)
    expect(same.err).toMatch(/never change their input/)
  })
})

describe('pdf stamp', () => {
  it('draws the marks into a new file and leaves the input alone', async () => {
    const d = dir()
    const a = put(join(d, 'a.pdf'), await pages(2, 'Body'))
    const before = readFileSync(a)
    const r = await run(d, ['pdf', 'stamp', 'a.pdf', '--footer-center', 'Page {page} of {pages} {file}', '--header-right', '{number}', '--number-prefix', 'TG-', '-o', 'out.pdf'])
    expect(r).toMatchObject({ code: 0, err: '', out: `Wrote ${join(d, 'out.pdf')}\n` })
    const texts = await pageTexts(bytes(join(d, 'out.pdf')))
    expect(texts[0]).toContain('Page 1 of 2 a.pdf')
    expect(texts[0]).toContain('TG-0001')
    expect(texts[1]).toContain('TG-0002')
    expect(readFileSync(a).equals(before)).toBe(true)
  })

  it('numbers on from one file into the next, into a folder', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(2, 'A'))
    put(join(d, 'b.pdf'), await pages(3, 'B'))
    const r = await run(d, ['pdf', 'stamp', 'a.pdf', 'b.pdf', '--header-left', '{number}', '--digits', '3', '--start', '10', '-o', 'marked'])
    expect(r.code).toBe(0)
    expect(readdirSync(join(d, 'marked')).sort()).toEqual(['a.pdf', 'b.pdf'])
    expect((await pageTexts(bytes(join(d, 'marked', 'a.pdf')))).map((t) => /\d{3}/.exec(t)?.[0])).toEqual(['010', '011'])
    expect((await pageTexts(bytes(join(d, 'marked', 'b.pdf')))).map((t) => /\d{3}/.exec(t)?.[0])).toEqual(['012', '013', '014'])
  })

  it('stamps only the pages asked for, and watermarks', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(3, 'A'))
    await run(d, ['pdf', 'stamp', 'a.pdf', '--footer-left', 'MARK', '--pages', '2', '-o', 'out.pdf'])
    expect((await pageTexts(bytes(join(d, 'out.pdf')))).map((t) => t.includes('MARK'))).toEqual([false, true, false])
    expect((await run(d, ['pdf', 'stamp', 'a.pdf', '--watermark', 'DRAFT', '--opacity', '0.2', '-o', 'wm.pdf'])).code).toBe(0)
    expect((await pageTexts(bytes(join(d, 'wm.pdf'))))[0]).toContain('DRAFT')
  })

  it('exits 2 when it would replace its input, or a page does not exist', async () => {
    const d = dir()
    const a = put(join(d, 'a.pdf'), await pages(2, 'A'))
    const before = readFileSync(a)
    const same = await run(d, ['pdf', 'stamp', 'a.pdf', '--footer-left', 'X', '-o', 'a.pdf'])
    expect(same.code).toBe(2)
    expect(same.err).toMatch(/would be replaced by the stamped copy/)
    const folder = await run(d, ['pdf', 'stamp', 'a.pdf', 'b.pdf', '--footer-left', 'X', '-o', '.'])
    expect(folder.code).toBe(2)
    const range = await run(d, ['pdf', 'stamp', 'a.pdf', '--footer-left', 'X', '--pages', '9', '-o', 'o.pdf'])
    expect(range.code).toBe(2)
    expect(range.err).toMatch(/Page 9 doesn't exist; the PDF has 2 pages/)
    expect(readFileSync(a).equals(before)).toBe(true)
  })
})

describe('pdf sanitize', () => {
  it('removes the document information by default, keeps it with --keep, and never writes over its input', async () => {
    const d = dir()
    const doc = await PDFDocument.create()
    doc.addPage()
    doc.setTitle('Secret title')
    doc.setAuthor('Somebody')
    put(join(d, 'a.pdf'), await doc.save())
    expect((await run(d, ['pdf', 'sanitize', 'a.pdf', '-o', 'clean.pdf'])).code).toBe(0)
    const clean = await pdfInfo(bytes(join(d, 'clean.pdf')), { skipText: true })
    expect([clean.title, clean.author]).toEqual([undefined, undefined])
    expect(await fileHolds(bytes(join(d, 'clean.pdf')), 'Secret title')).toBe(false)
    await run(d, ['pdf', 'sanitize', 'a.pdf', '--keep', 'info', '-o', 'kept.pdf'])
    expect((await pdfInfo(bytes(join(d, 'kept.pdf')), { skipText: true })).title).toBe('Secret title')
    const same = await run(d, ['pdf', 'sanitize', 'a.pdf', '-o', 'a.pdf'])
    expect(same.code).toBe(2)
    expect((await pdfInfo(bytes(join(d, 'a.pdf')), { skipText: true })).title).toBe('Secret title')
  })
})

describe('a PDF/A input to pdf stamp and pdf sanitize', () => {
  beforeAll(() => setFontSource(memorySource(BUNDLED)))
  afterAll(() => setFontSource(null))

  it('pdf stamp writes PDF/A-2b and says so', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await withClaim(pdfFixture('text.pdf')))
    const r = await run(d, ['pdf', 'stamp', 'a.pdf', '--watermark', 'DRAFT', '-o', 'out.pdf'])
    expect(r).toMatchObject({ code: 0, err: '', out: `Wrote ${join(d, 'out.pdf')}. It is PDF/A-2b.\n` })
    await expectPdfA(bytes(join(d, 'out.pdf')), 'cli-stamp.pdf')
  })

  it('pdf sanitize --keep info writes PDF/A-2b; without it the claim goes with the document information', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await withClaim(pdfFixture('text.pdf')))
    const kept = await run(d, ['pdf', 'sanitize', 'a.pdf', '--keep', 'info', '-o', 'kept.pdf'])
    expect(kept.out).toBe(`Wrote ${join(d, 'kept.pdf')}. It is PDF/A-2b.\n`)
    await expectPdfA(bytes(join(d, 'kept.pdf')), 'cli-sanitize-keep.pdf')
    const clean = await run(d, ['pdf', 'sanitize', 'a.pdf', '-o', 'clean.pdf'])
    expect(clean.out).toBe(`Wrote ${join(d, 'clean.pdf')}. It is no longer PDF/A: its document information was removed.\n`)
    await expectNoClaim(bytes(join(d, 'clean.pdf')))
  })
})

describe('pdf export-images', () => {
  it('says it needs a display when there is none (exit 2)', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(1, 'A'))
    const r = await run(d, ['pdf', 'export-images', 'a.pdf'], false)
    expect(r.code).toBe(2)
    expect(r.err).toMatch(/needs a display.*xvfb-run/)
    expect(readdirSync(d)).toEqual(['a.pdf'])
  })

  it('exits 2 for a page that does not exist or a PDF with a password, before any picture is made', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(2, 'A'))
    put(join(d, 'enc.pdf'), pdfFixture('encrypted.pdf'))
    const range = await run(d, ['pdf', 'export-images', 'a.pdf', '--pages', '3'], true)
    expect(range.code).toBe(2)
    expect(range.err).toMatch(/Page 3 doesn't exist; the PDF has 2 pages/)
    const locked = await run(d, ['pdf', 'export-images', 'enc.pdf'], true)
    expect(locked.code).toBe(2)
    expect(locked.err).toMatch(/password protected/)
  })
})

describe('pdf info, text, split, pages and fill', () => {
  it('prints the facts as lines, and the text of the pages asked for', async () => {
    const d = dir()
    put(join(d, 'text.pdf'), pdfFixture('text.pdf'))
    put(join(d, 'form.pdf'), pdfFixture('form.pdf'))
    const info = (await run(d, ['pdf', 'info', 'text.pdf'])).out
    expect(info).toContain('Pages: 3')
    expect(info).toContain('Title: Text fixture')
    expect(info).toContain('Text layer: all pages')
    expect(info).toContain('Form fields: none')
    expect((await run(d, ['pdf', 'info', 'form.pdf'])).out).toContain('Full Name (text)')
    const text = (await run(d, ['pdf', 'text', 'text.pdf', '--pages', '2'])).out
    expect(text.startsWith('--- Page 2 ---\n')).toBe(true)
    expect(text).not.toContain('--- Page 1 ---')
  })

  it('splits into a folder, pages from a list of edits, and fills a form from a values file', async () => {
    const d = dir()
    put(join(d, 'a.pdf'), await pages(5, 'A'))
    const split = await run(d, ['pdf', 'split', 'a.pdf', '--ranges', '1-2,3-5', '-o', 'parts'])
    expect(split.code).toBe(0)
    expect(readdirSync(join(d, 'parts')).sort()).toEqual(['a (pages 1-2).pdf', 'a (pages 3-5).pdf'])
    writeFileSync(join(d, 'ops.json'), JSON.stringify([{ op: 'delete', pages: '1' }, { op: 'rotate', pages: '1', degrees: 90 }]))
    expect((await run(d, ['pdf', 'pages', 'a.pdf', '--ops', 'ops.json', '-o', 'e.pdf'])).out).toBe(`Wrote ${join(d, 'e.pdf')} (4 pages).\n`)
    put(join(d, 'form.pdf'), pdfFixture('form.pdf'))
    writeFileSync(join(d, 'values.json'), JSON.stringify({ 'Full Name': 'A. Smith', Agree: true }))
    expect((await run(d, ['pdf', 'fill', 'form.pdf', '--values', 'values.json', '-o', 'filled.pdf'])).code).toBe(0)
    writeFileSync(join(d, 'bad.json'), JSON.stringify({ Nmae: 'x' }))
    const unknown = await run(d, ['pdf', 'fill', 'form.pdf', '--values', 'bad.json', '-o', 'f2.pdf'])
    expect(unknown.code).toBe(2)
    expect(unknown.err).toContain('the fields in this PDF are: Full Name')
    writeFileSync(join(d, 'broken.json'), '{ nope')
    expect((await run(d, ['pdf', 'fill', 'form.pdf', '--values', 'broken.json', '-o', 'f3.pdf'])).err).toMatch(/is not valid JSON/)
  })
})

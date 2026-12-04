// AI agents and Word documents: the document tools on a .docx that isn't open (read and written without a tab) and on one
// open on the Write page, tracked changes in Suggest mode, and the PDF tools that make files (comments, PDF to Word).
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib'
import { agentEndpoint, callTool, type Endpoint, type ToolReply } from './agent'
import { ROOT } from './docs'
import { launch, settingsSaved, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

const AS = { 'X-Works-Client': 'Claude Code' }
const call = (e: Endpoint, name: string, args: Record<string, unknown> = {}): Promise<ToolReply> => callTool(e, name, args, AS)

async function start(mode: 'off' | 'suggest' | 'edit'): Promise<{ l: Launched; e: Endpoint }> {
  const l = await launch()
  launched = l
  await l.page.locator(`[data-agents="${mode}"]`).click()
  await settingsSaved(l.page)
  return { l, e: await agentEndpoint(l.userData) }
}

const BODY = '# Situation\n\nThe convoy moves at dawn.\n\n# Mission\n\nSecure the bridge by noon.'
const bodyXml = (path: string): string => strFromU8(unzipSync(new Uint8Array(readFileSync(path)))['word/document.xml'])

test('Edit: a .docx that is not open is read and changed without a tab; open, it is edited in its window and saved', async () => {
  const { l, e } = await start('edit')
  const path = join(tmpDir('press-e2e-agent-word-'), 'Orders.docx')
  const made = await call(e, 'create_document', { path, template: 'blank', title: 'Field orders', markdown: BODY })
  expect(made.isError, made.text).toBe(false)
  expect(existsSync(path)).toBe(true)
  expect((await call(e, 'create_document', { path, template: 'blank', title: 'Again' })).text).toContain('already exists')

  const read = await call(e, 'read_document', { doc: path, with_ids: true })
  expect(read.text).toContain('<!-- id: w1 -->\n<!-- style: Title -->\nField orders')
  expect(read.text).toContain('<!-- id: w2 -->\n# Situation')
  expect((await call(e, 'get_outline', { doc: path })).data).toMatchObject({ kind: 'word', headings: [{ id: 'w2', text: 'Situation' }, { id: 'w4', text: 'Mission' }] })

  // Changed without a tab, written at once, with the file as it was kept in History.
  const r = await call(e, 'replace_text', { doc: path, find: 'dawn', replace: 'first light' })
  expect(r.data).toMatchObject({ ok: true, replaced: 1, opened: 'headless' })
  expect(bodyXml(path)).toContain('first light')
  const kept = readdirSync(join(l.userData, 'history'), { recursive: true }) as string[]
  expect(kept.some((f) => f.endsWith('.docx'))).toBe(true)
  const fig = await call(e, 'insert_figure', { doc: path, at: { heading: 'Mission' }, where: 'before', image_path: join(ROOT, 'tests/fixtures/word/square.png'), caption: 'Route map' })
  expect(fig.isError, fig.text).toBe(false)
  expect((await call(e, 'get_outline', { doc: path })).data).toMatchObject({ pictures: 1 })
  const c = await call(e, 'add_comment', { doc: path, at: { quote: 'bridge' }, text: 'Which bridge?' })
  expect(c.isError, c.text).toBe(false)
  const comments = await call(e, 'get_comments', { doc: path })
  expect(comments.data.threads[0]).toMatchObject({ text: 'Which bridge?', quote: 'bridge' })
  expect(comments.data.threads[0].author).toContain('Claude Code')
  expect((await call(e, 'preflight', { doc: path })).text).toContain('TG documents')

  // PDF, as an archive file, and a picture of a page.
  const pdf = await call(e, 'export_pdf', { doc: path, pdfa: true })
  expect(pdf.data).toMatchObject({ pdfa: '2u' })
  const doc = await PDFDocument.load(readFileSync(pdf.data.path), { updateMetadata: false })
  const xmp = new TextDecoder().decode(decodePDFRawStream(doc.catalog.lookup(PDFName.of('Metadata')) as PDFRawStream).decode())
  expect(xmp).toMatch(/pdfaid:part(="|>)2/)
  const page = await fetch(`http://127.0.0.1:${e.port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${e.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'render_page', arguments: { doc: path, page: 1 } } })
  }).then((x) => x.json() as Promise<{ result: { content: { type: string }[] } }>)
  expect(page.result.content.map((x) => x.type)).toEqual(['image', 'text'])

  // Open: it is in front, edits go to the window (unsaved) until save.
  const opened = await call(e, 'open_document', { path })
  expect(opened.isError, opened.text).toBe(false)
  const ctx = (await call(e, 'get_context')).data
  expect(ctx.documents).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'word', path, focused: true })]))
  expect((await call(e, 'insert_markdown', { at: 'end', where: 'after', markdown: '- Radio check at 0600' })).data).toMatchObject({ ok: true })
  expect(bodyXml(path)).not.toContain('Radio check')
  expect((await call(e, 'get_context')).data.documents.find((d: { path: string }) => d.path === path).dirty).toBe(true)
  await expect(l.page.locator('.lw-word-page')).toContainText('Radio check at 0600')
  expect((await call(e, 'save')).data).toMatchObject({ ok: true, path })
  expect(bodyXml(path)).toContain('Radio check')
})

test('Suggest: edits to an open Word document become tracked changes by the agent; deciding them and saving are the user\'s', async () => {
  const { l, e } = await start('suggest')
  const path = join(tmpDir('press-e2e-agent-word-'), 'Orders.docx')
  expect((await call(e, 'create_document', { path, template: 'blank', title: 'Field orders', markdown: BODY })).isError).toBe(false)
  await call(e, 'open_document', { path })
  const r = await call(e, 'replace_text', { find: 'dawn', replace: 'first light' })
  expect(r.data).toMatchObject({ tracked: true })
  expect((await call(e, 'insert_markdown', { at: 'end', where: 'after', markdown: 'Radio silence until H-hour.' })).data).toMatchObject({ tracked: true })
  expect((await call(e, 'read_document')).text).toContain('The convoy moves at {--dawn--}{++first light++}.')
  const changes = (await call(e, 'get_comments')).data.trackedChanges as { kind: string; author: string }[]
  expect(changes.length).toBeGreaterThanOrEqual(3)
  expect(changes.every((ch) => ch.author.includes('Claude Code'))).toBe(true)
  // The page shows them as Word does, for the user to accept or reject.
  await expect(l.page.locator('.lw-word-page ins.lw-wins').first()).toBeVisible()
  await expect(l.page.locator('.lw-word-page del.lw-wdel')).toHaveCount(1)
  expect((await call(e, 'decide_changes', { accept: true })).text).toContain('the user decides')
  expect((await call(e, 'save')).text).toContain('In Suggest mode the user decides when to save')
  expect((await call(e, 'insert_table', { at: 'end', where: 'after', rows: [['a']] })).text).toContain("can't track adding a table")
})

test('PDF tools that make files: shapes and stamps, comments out and back in, and a PDF turned into a Word document; a PDF in front is for the pdf_ tools', async () => {
  const { e } = await start('edit')
  const dir = tmpDir('press-e2e-agent-pdf-')
  const d = await PDFDocument.create()
  const font = await d.embedFont(StandardFonts.Helvetica)
  d.addPage([612, 792]).drawText('Operation order for the convoy', { x: 72, y: 700, size: 18, font })
  d.getPage(0).drawText('The convoy moves at dawn along route blue.', { x: 72, y: 660, size: 12, font })
  const src = join(dir, 'Order.pdf')
  writeFileSync(src, await d.save())

  const marked = await call(e, 'pdf_annotate', {
    path: src,
    items: [
      { kind: 'highlight', quote: 'route blue', text: 'Check the route' },
      { kind: 'shape', shape: 'arrow', page: 1, from: [72, 500], to: [200, 450] },
      { kind: 'stamp', page: 1, rect: [300, 560, 500, 620], label: 'APPROVED' }
    ]
  })
  expect(marked.isError, marked.text).toBe(false)
  const out = join(dir, 'Order.xfdf')
  const exported = await call(e, 'pdf_export_comments', { path: marked.data.path, format: 'xfdf', out_path: out })
  expect(exported.data).toMatchObject({ comments: 3 })
  expect(readFileSync(out, 'utf8')).toContain('<highlight ')
  const back = await call(e, 'pdf_import_comments', { path: src, from: out })
  expect(back.data).toMatchObject({ added: 3, skipped: 0 })
  expect((await call(e, 'pdf_export_comments', { path: marked.data.path, format: 'summary' })).data.pages).toBe(1)

  const word = await call(e, 'pdf_to_word', { path: src, out_path: join(dir, 'Order.docx') })
  expect(word.isError, word.text).toBe(false)
  expect((await call(e, 'read_document', { doc: join(dir, 'Order.docx') })).text).toContain('The convoy moves at dawn along route blue.')

  await call(e, 'open_document', { path: src })
  const ctx = (await call(e, 'get_context')).data
  expect(ctx.documents).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'pdf', path: src, focused: true })]))
  expect((await call(e, 'read_document')).text).toContain('pdf_ tools')
})

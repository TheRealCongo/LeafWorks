// Brief 05: tools on files that are not open in a window (the document is parsed, changed and written in main), and the
// tools that need the render window.
import { createHash } from 'crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { expect, test } from '@playwright/test'
import { PDFDocument } from 'pdf-lib'
import { agentEndpoint, callTool, type Endpoint, type ToolReply } from './agent'
import { GUIDE, copyFixture } from './docs'
import { launch, settingsSaved, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function start(mode: 'off' | 'suggest' | 'edit'): Promise<{ l: Launched; e: Endpoint }> {
  const l = await launch()
  launched = l
  await l.page.locator(`[data-agents="${mode}"]`).click()
  await settingsSaved(l.page)
  return { l, e: await agentEndpoint(l.userData) }
}

const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex')
const NEW_PARA = '0-0. **Added headless.** A paragraph inserted into a file that is not open.'

function pngSize(image: { data: string }): { width: number; height: number } {
  const png = Buffer.from(image.data, 'base64')
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

/** Like callTool, but also returns the image the tool sent. */
async function callWithImage(e: Endpoint, name: string, args: Record<string, unknown>): Promise<ToolReply & { image: { data: string; mimeType: string } | null }> {
  const r = await fetch(`http://127.0.0.1:${e.port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${e.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const j = (await r.json()) as { result: { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[] } }
  const content = j.result.content
  const text = content.find((c) => c.type === 'text')?.text ?? ''
  return { isError: j.result.isError === true, text, data: text.startsWith('{') ? JSON.parse(text) : null, image: (content.find((c) => c.type === 'image') as { data: string; mimeType: string }) ?? null }
}

test('Edit: a document that is not open is changed headless, with a before-agent snapshot', async () => {
  const { l, e } = await start('edit')
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  const r = await callTool(e, 'insert_markdown', { doc: path, at: { label: '2-4' }, where: 'after', markdown: NEW_PARA })
  expect(r.isError, r.text).toBe(false)
  expect(r.data.opened).toBe('headless')
  const after = readFileSync(path, 'utf8')
  expect(after).toContain('2-5. **Added headless.**')
  expect(after).toContain('2-6. **Viewer.**')
  expect(existsSync(path.replace(/\.md$/, '.press.json'))).toBe(false)
  // The snapshot of the file as it was lives in the history folder of the user-data folder.
  const history = join(l.userData, 'history')
  const files = readdirSync(history, { recursive: true }) as string[]
  expect(files.some((f) => f.endsWith('.gz'))).toBe(true)
  // The same call again with a bad anchor says what to do.
  const bad = await callTool(e, 'insert_markdown', { doc: path, at: { label: '99-99' }, where: 'after', markdown: NEW_PARA })
  expect(bad.isError).toBe(true)
  expect(bad.text.length).toBeGreaterThan(20)
  expect(readFileSync(path, 'utf8')).toBe(after)
  expect(after).not.toBe(src)
})

test('Suggest: a headless write becomes a suggestion in the sidecar and the document is not touched', async () => {
  const { e } = await start('suggest')
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  const r = await callTool(e, 'insert_markdown', { doc: path, at: { label: '2-4' }, where: 'after', markdown: NEW_PARA })
  expect(r.isError, r.text).toBe(false)
  expect(r.data.suggested).toBe(true)
  expect(readFileSync(path, 'utf8')).toBe(src)
  const sidecar = JSON.parse(readFileSync(path.replace(/\.md$/, '.press.json'), 'utf8'))
  expect(sidecar.suggestions).toHaveLength(1)
  expect(sidecar.suggestions[0].markdown).toContain('Added headless')
  // Comments are kept in the same sidecar and survive a second write.
  const c = await callTool(e, 'add_comment', { doc: path, at: { label: '2-4' }, text: 'Check this paragraph.' })
  expect(c.isError, c.text).toBe(false)
  const again = JSON.parse(readFileSync(path.replace(/\.md$/, '.press.json'), 'utf8'))
  expect(again.suggestions).toHaveLength(1)
  expect(again.threads).toHaveLength(1)
})

test('create_document never overwrites; export_pdf and render_page work on a file that is not open', async () => {
  test.setTimeout(240_000)
  const { e } = await start('suggest')
  const dir = tmpDir('press-agent-files-')
  const path = join(dir, 'Notes.md')
  const made = await callTool(e, 'create_document', { path, template: 'memo', title: 'Notes for the test' })
  expect(made.isError, made.text).toBe(false)
  expect(readFileSync(path, 'utf8')).toContain('title: Notes for the test')
  const twice = await callTool(e, 'create_document', { path, template: 'memo', title: 'Other' })
  expect(twice.isError).toBe(true)
  expect(twice.text).toContain('already exists')

  const guide = copyFixture(GUIDE)
  const ex = await callTool(e, 'export_pdf', { doc: guide })
  expect(ex.isError, ex.text).toBe(false)
  expect(ex.data.path).toBe(join(dirname(guide), 'ClipWorks User Guide.pdf'))
  expect(ex.data.preflight.errors).toBe(0)

  const shot = await callWithImage(e, 'render_page', { doc: guide, page: 1 })
  expect(shot.isError, shot.text).toBe(false)
  expect(shot.image?.mimeType).toBe('image/png')
  const { width, height } = pngSize(shot.image!)
  expect(Math.max(width, height)).toBeLessThanOrEqual(1600)
  expect(Math.max(width, height)).toBeGreaterThan(500)
  const past = await callTool(e, 'render_page', { doc: guide, page: 999 })
  expect(past.isError).toBe(true)
  expect(past.text).toContain('999')
})

test('the PDF tools: render a page, never change the input, and obey the Agents switch', async () => {
  const { l, e } = await start('suggest')
  const dir = tmpDir('press-agent-pdf-')
  const a = join(dir, 'a.pdf')
  const b = join(dir, 'b.pdf')
  for (const [p, n] of [[a, 3], [b, 2]] as const) {
    const doc = await PDFDocument.create()
    for (let i = 0; i < n; i++) doc.addPage([612, 792]).drawText(`Page ${i + 1} of ${p}`, { x: 72, y: 700 })
    writeFileSync(p, await doc.save())
  }
  const before = sha(a)
  const shot = await callWithImage(e, 'pdf_render_page', { path: a, page: 2, scale: 4 })
  expect(shot.isError, shot.text).toBe(false)
  const { width, height } = pngSize(shot.image!)
  expect(Math.max(width, height)).toBeLessThanOrEqual(1600)
  expect(Math.max(width, height)).toBeGreaterThan(1000)

  // pdf-write runs in Suggest mode, makes a new file beside the input and never touches the input.
  const merged = await callTool(e, 'pdf_merge', { inputs: [{ path: a }, { path: b }] })
  expect(merged.isError, merged.text).toBe(false)
  expect(merged.data.path).toBe(join(dir, 'a (edited).pdf'))
  expect(merged.data.pages).toBe(5)
  expect(sha(a)).toBe(before)
  const again = await callTool(e, 'pdf_merge', { inputs: [{ path: a }, { path: b }] })
  expect(again.data.path).toBe(join(dir, 'a (edited 2).pdf'))
  const info = await callTool(e, 'pdf_info', { path: merged.data.path })
  expect(info.data.pages).toBe(5)

  // Off: pdf-write is refused with the spec's text, pdf-read still runs.
  await l.page.locator('[data-agents="off"]').click()
  await settingsSaved(l.page)
  const refused = await callTool(e, 'pdf_merge', { inputs: [{ path: a }, { path: b }] })
  expect(refused.isError).toBe(true)
  expect(refused.text).toBe('Agents are off in LeafWorks (status bar). Ask the user to switch them to Suggest or Edit.')
  expect((await callTool(e, 'pdf_info', { path: a })).isError).toBe(false)
})

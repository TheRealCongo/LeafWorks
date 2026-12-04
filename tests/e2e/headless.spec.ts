// Brief 05: the command line, run as a separate process of the built app, and the stdio shim (`LeafWorks.exe mcp`).
// Nothing here shows a window: the commands render in a hidden window and the app of the shim tests is a test run.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { PDFDocument } from 'pdf-lib'
import { TOOLS } from '../../src/shared/agent/tools'
import { agentEndpoint } from './agent'
import { GUIDE, ROOT, copyFixture, openDoc } from './docs'
import { closeLikeUser, launch, settingsSaved, tmpDir, type Launched } from './helpers'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const electronPath = require('electron') as unknown as string

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

interface Ran {
  status: number | null
  stdout: string
  stderr: string
}

/** Runs one command in a process of its own, as `LeafWorks.exe <args>` does. */
function press(args: string[], userData: string): Ran {
  const r = spawnSync(electronPath, [ROOT, ...args, `--user-data-dir=${userData}`], { encoding: 'utf8', windowsHide: true, timeout: 180_000 })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

async function pdfWithPages(path: string, pages: number): Promise<void> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]).drawText(`Page ${i + 1}`, { x: 72, y: 700 })
  writeFileSync(path, await doc.save())
}

test('export and check --json on the guide exit 0, and the PDF checks out', async () => {
  test.setTimeout(240_000)
  const ud = tmpDir('press-cli-ud-')
  const doc = copyFixture(GUIDE)
  const out = join(tmpDir('press-cli-out-'), 'guide.pdf')

  const check = press(['check', doc, '--json'], ud)
  expect(check.status, check.stderr).toBe(0)
  expect(JSON.parse(check.stdout)).toEqual({ ok: true, errors: 0, warnings: 0, issues: [] })

  const exp = press(['export', doc, '-o', out, '--json'], ud)
  expect(exp.status, exp.stdout + exp.stderr).toBe(0)
  const result = JSON.parse(exp.stdout)
  expect(result).toMatchObject({ ok: true, path: out, errors: 0 })
  expect(result.pages).toBeGreaterThan(40)
  expect(existsSync(out)).toBe(true)

  // Plain text, and check on the PDF.
  const text = press(['check', out], ud)
  expect(text.status, text.stdout + text.stderr).toBe(0)
  expect(text.stdout).toContain('0 errors')
  const pdfCheck = press(['check', out, '--json'], ud)
  expect(pdfCheck.status, pdfCheck.stdout + pdfCheck.stderr).toBe(0)
  expect(JSON.parse(pdfCheck.stdout).ok).toBe(true)
})

test('a broken reference makes check exit 1 and names the paragraph and the line', () => {
  const ud = tmpDir('press-cli-ud-')
  const doc = copyFixture(GUIDE)
  const src = readFileSync(doc, 'utf8')
  expect(src).toContain('paragraph 2-14')
  writeFileSync(doc, src.replace('paragraph 2-14', 'paragraph 2-99'))
  const line = readFileSync(doc, 'utf8').split(/\r?\n/).findIndex((l) => l.includes('paragraph 2-99')) + 1

  const json = press(['check', doc, '--json'], ud)
  expect(json.status).toBe(1)
  const r = JSON.parse(json.stdout)
  expect(r.ok).toBe(false)
  expect(r.errors).toBeGreaterThanOrEqual(1)
  const issue = r.issues.find((i: { code: string }) => i.code === 'broken-reference')
  expect(issue).toMatchObject({ severity: 'error', at: { label: '2-6', line } })
  expect(issue.message).toContain('2-99')

  const text = press(['check', doc], ud)
  expect(text.status).toBe(1)
  expect(text.stdout).toContain(`line ${line}`)
  expect(text.stdout).toContain('2-6')

  // export stops on source errors and writes nothing; --force exports anyway.
  const out = join(tmpDir('press-cli-out-'), 'broken.pdf')
  const blocked = press(['export', doc, '-o', out], ud)
  expect(blocked.status).toBe(1)
  expect(existsSync(out)).toBe(false)
})

test('pdf merge, then pdf info --json: the page count is the sum', async () => {
  const ud = tmpDir('press-cli-ud-')
  const dir = tmpDir('press-cli-pdf-')
  await pdfWithPages(join(dir, 'a.pdf'), 3)
  await pdfWithPages(join(dir, 'b.pdf'), 4)
  const merged = join(dir, 'merged.pdf')
  const m = press(['pdf', 'merge', join(dir, 'a.pdf'), join(dir, 'b.pdf'), '-o', merged], ud)
  expect(m.status, m.stdout + m.stderr).toBe(0)
  const info = press(['pdf', 'info', merged, '--json'], ud)
  expect(info.status).toBe(0)
  expect(JSON.parse(info.stdout).pages).toBe(7)

  // One file with --pages is "extract these pages".
  const extracted = press(['pdf', 'merge', join(dir, 'b.pdf'), '--pages', '2-3', '-o', join(dir, 'extract.pdf')], ud)
  expect(extracted.status, extracted.stdout + extracted.stderr).toBe(0)
  expect(JSON.parse(press(['pdf', 'info', join(dir, 'extract.pdf'), '--json'], ud).stdout).pages).toBe(2)

  // split, text, pages
  const s = press(['pdf', 'split', merged, '--ranges', '1-2,3-7', '-o', join(dir, 'parts')], ud)
  expect(s.status, s.stdout + s.stderr).toBe(0)
  expect(existsSync(join(dir, 'parts', 'merged (pages 1-2).pdf'))).toBe(true)
  const t = press(['pdf', 'text', merged, '--pages', '4'], ud)
  expect(t.status).toBe(0)
  expect(t.stdout).toContain('Page 1')
  writeFileSync(join(dir, 'ops.json'), JSON.stringify([{ op: 'delete', pages: '1-2' }]))
  const p = press(['pdf', 'pages', merged, '--ops', join(dir, 'ops.json'), '-o', join(dir, 'less.pdf')], ud)
  expect(p.status, p.stdout + p.stderr).toBe(0)
  expect(JSON.parse(press(['pdf', 'info', join(dir, 'less.pdf'), '--json'], ud).stdout).pages).toBe(5)

  // A missing file is a failure to run, with a sentence that says what to do.
  const bad = press(['pdf', 'info', join(dir, 'missing.pdf')], ud)
  expect(bad.status).toBe(2)
  expect(bad.stderr).toContain('There is no file at')
})

test('pdf stamp, sanitize and export-images: new files, exit 0, and the input is left alone', async () => {
  test.setTimeout(240_000)
  const ud = tmpDir('press-cli-ud-')
  const dir = tmpDir('press-cli-pdf-')
  const doc = await PDFDocument.create()
  doc.setTitle('Hidden title')
  for (let i = 0; i < 3; i++) doc.addPage([612, 792]).drawText(`Body ${i + 1}`, { x: 72, y: 700 })
  const input = join(dir, 'in.pdf')
  writeFileSync(input, await doc.save())
  const before = readFileSync(input)

  const stamped = join(dir, 'stamped.pdf')
  const st = press(['pdf', 'stamp', input, '--footer-center', 'Page {page} of {pages}', '--watermark', 'DRAFT', '-o', stamped], ud)
  expect(st.status, st.stdout + st.stderr).toBe(0)
  const text = press(['pdf', 'text', stamped, '--pages', '2'], ud)
  expect(text.stdout).toContain('Page 2 of 3')
  expect(text.stdout).toContain('DRAFT')
  const same = press(['pdf', 'stamp', input, '--footer-center', 'x', '-o', input], ud)
  expect(same.status).toBe(2)

  const clean = join(dir, 'clean.pdf')
  const sa = press(['pdf', 'sanitize', input, '-o', clean], ud)
  expect(sa.status, sa.stdout + sa.stderr).toBe(0)
  expect(JSON.parse(press(['pdf', 'info', input, '--json'], ud).stdout).title).toBe('Hidden title')
  expect(JSON.parse(press(['pdf', 'info', clean, '--json'], ud).stdout).title).toBeUndefined()

  const pics = join(dir, 'pics')
  const im = press(['pdf', 'export-images', input, '--pages', '1,3', '--dpi', '100', '-o', pics], ud)
  expect(im.status, im.stdout + im.stderr).toBe(0)
  for (const n of [1, 3]) {
    const png = readFileSync(join(pics, `in (page ${n}).png`))
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([850, 1100])
  }
  expect(existsSync(join(pics, 'in (page 2).png'))).toBe(false)
  const bad = press(['pdf', 'export-images', input, '--pages', '4', '-o', pics], ud)
  expect(bad.status).toBe(2)
  expect(bad.stderr).toContain("Page 4 doesn't exist")
  expect(readFileSync(input).equals(before)).toBe(true)
})

test('renumber --dry-run prints the label map and changes nothing; renumber writes the file', () => {
  const ud = tmpDir('press-cli-ud-')
  const doc = copyFixture(GUIDE)
  // Take paragraph 2-5 out of the numbering by hand: the rest of the chapter is then one behind.
  const src = readFileSync(doc, 'utf8')
  const skewed = src.replace('2-6. **Metadata.**', '2-9. **Metadata.**')
  expect(skewed).not.toBe(src)
  writeFileSync(doc, skewed)
  const dry = press(['renumber', doc, '--dry-run'], ud)
  expect(dry.status, dry.stderr).toBe(0)
  expect(dry.stdout).toContain('2-9 -> 2-6')
  expect(readFileSync(doc, 'utf8')).toBe(skewed)
  const real = press(['renumber', doc], ud)
  expect(real.status, real.stderr).toBe(0)
  expect(readFileSync(doc, 'utf8')).toBe(src)
})

test('help, version and bad arguments', () => {
  const ud = tmpDir('press-cli-ud-')
  const v = press(['--version'], ud)
  expect(v.status).toBe(0)
  expect(v.stdout).toMatch(/LeafWorks\.exe \d+\.\d+\.\d+/)
  const h = press(['help', 'export'], ud)
  expect(h.status).toBe(0)
  expect(h.stdout).toContain('export')
  const bad = press(['export'], ud)
  expect(bad.status).toBe(2)
  expect(bad.stderr.length).toBeGreaterThan(20)
})

test('package packs the guide and its figures into a .leafworks (exit 0), lists a missing figure (exit 1), and a missing document exits 2', () => {
  const ud = tmpDir('press-cli-ud-')
  const doc = copyFixture(GUIDE)
  const out = join(tmpDir('press-cli-out-'), 'guide.leafworks')
  const ok = press(['package', doc, '-o', out], ud)
  expect(ok.status, ok.stdout + ok.stderr).toBe(0)
  expect(ok.stdout).toContain(`Wrote ${out} (10 files, 8 figures).`)
  const zip = unzipSync(new Uint8Array(readFileSync(out)))
  expect(Object.keys(zip).sort()).toEqual([
    'ClipWorks User Guide.md',
    ...['audio', 'color', 'cut', 'deliver', 'edit', 'graphics', 'media', 'photo'].map((n) => `figures/page-${n}.png`),
    'press-package.json'
  ])
  expect(Buffer.from(zip['ClipWorks User Guide.md']).equals(readFileSync(doc))).toBe(true)
  expect(JSON.parse(strFromU8(zip['press-package.json']))).toMatchObject({ format: 'press-package', version: 1, document: 'ClipWorks User Guide.md', createdBy: 'Command line' })

  // A figure that is gone: the package is still written, it says which figure, and the exit code is 1.
  const lonely = join(tmpDir('press-cli-doc-'), 'lonely.md')
  writeFileSync(lonely, '![Figure 1-1. Gone.](figures/gone.png)\n')
  const incomplete = press(['package', lonely, '-o', join(tmpDir('press-cli-out-'), 'lonely.leafworks')], ud)
  expect(incomplete.status).toBe(1)
  expect(incomplete.stderr).toContain('figures/gone.png')

  const missing = press(['package', join(tmpDir('press-cli-doc-'), 'nope.md'), '-o', out], ud)
  expect(missing.status).toBe(2)
  expect(missing.stderr).toContain('There is no document at')
})

// ---------------------------------------------------------------- the stdio shim

class Shim {
  private buf = ''
  private waiting = new Map<number, (m: any) => void>()
  private seen = new Map<number, any>()
  constructor(readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (c: string) => {
      this.buf += c
      let i: number
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim()
        this.buf = this.buf.slice(i + 1)
        if (!line) continue
        const m = JSON.parse(line)
        const w = this.waiting.get(m.id)
        if (w) w(m)
        else this.seen.set(m.id, m)
      }
    })
  }

  call(id: number, method: string, params?: unknown, timeoutMs = 120_000): Promise<any> {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return new Promise((resolve, reject) => {
      const got = this.seen.get(id)
      if (got) return resolve(got)
      const t = setTimeout(() => reject(new Error(`no answer to ${method} in ${timeoutMs} ms`)), timeoutMs)
      this.waiting.set(id, (m) => (clearTimeout(t), resolve(m)))
    })
  }

  notify(method: string): void {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  }

  async tool(id: number, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string; data: any; image: any }> {
    const m = await this.call(id, 'tools/call', { name, arguments: args })
    const content = m.result.content as { type: string; text?: string; data?: string; mimeType?: string }[]
    const text = content.find((c) => c.type === 'text')?.text ?? ''
    let data: unknown = null
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
    return { isError: m.result.isError === true, text, data, image: content.find((c) => c.type === 'image') ?? null }
  }

  end(): void {
    this.child.stdin.end()
  }
}

function startShim(userData: string, env: Record<string, string> = {}): Shim {
  const child = spawn(electronPath, [ROOT, 'mcp', `--user-data-dir=${userData}`], { windowsHide: true, env: { ...process.env, PRESS_TEST: '1', PRESS_MCP_PORT: '0', ...env } })
  return new Shim(child)
}

test('through the stdio shim: outline, insert, preflight, render a page and export on the guide', async () => {
  test.setTimeout(240_000)
  launched = await launch()
  const { page, userData } = launched
  const path = copyFixture(GUIDE)
  await openDoc(page, path)
  await page.locator('[data-agents="edit"]').click()
  await settingsSaved(page)
  await agentEndpoint(userData)

  const shim = startShim(userData)
  try {
    const init = await shim.call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'shim-test', version: '1' } })
    expect(init.result.serverInfo.name).toBe('leafworks')
    shim.notify('notifications/initialized')
    const list = await shim.call(2, 'tools/list')
    expect(list.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort())
    console.log(`shim: initialize -> ${init.result.serverInfo.name} ${init.result.serverInfo.version}; tools/list -> ${list.result.tools.length} tools`)

    const ctx = await shim.tool(3, 'get_context')
    expect(ctx.isError, ctx.text).toBe(false)
    expect(ctx.data.documents).toHaveLength(1)
    expect(ctx.data.agents).toBe('edit')

    const outline = await shim.tool(4, 'get_outline')
    expect(outline.isError, outline.text).toBe(false)
    const ins = await shim.tool(5, 'insert_markdown', { at: { label: '2-4' }, where: 'after', markdown: '0-0. **Through the shim.** A new paragraph.' })
    expect(ins.isError, ins.text).toBe(false)
    expect(ins.data.labels).toBeTruthy()
    const pre = await shim.tool(6, 'preflight')
    expect(pre.isError, pre.text).toBe(false)
    expect(pre.data.errors).toBe(0)
    console.log(`shim: get_outline ok; insert_markdown -> ${Object.values(ins.data.labels).join(', ')}; preflight -> ${pre.data.errors} errors, ${pre.data.warnings} warnings`)

    const rendered = await shim.tool(7, 'render_page', { page: 2 })
    expect(rendered.isError, rendered.text).toBe(false)
    expect(rendered.image.mimeType).toBe('image/png')
    const png = Buffer.from(rendered.image.data, 'base64')
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG')
    const width = png.readUInt32BE(16)
    const height = png.readUInt32BE(20)
    expect(Math.max(width, height)).toBeLessThanOrEqual(1600)
    expect(Math.max(width, height)).toBeGreaterThan(500)
    expect(rendered.data.pages).toBeGreaterThan(40)

    const out = join(tmpDir('press-shim-out-'), 'via-shim.pdf')
    const ex = await shim.tool(8, 'export_pdf', { out_path: out })
    expect(ex.isError, ex.text).toBe(false)
    expect(existsSync(out)).toBe(true)
    console.log(`shim: render_page 2 -> PNG ${width}x${height} of ${rendered.data.pages} pages; export_pdf -> ${ex.data.pages} pages`)

    // A Word document through the same bridge: made, then read back as Markdown.
    const docx = join(tmpDir('press-shim-word-'), 'Via shim.docx')
    const made = await shim.tool(9, 'create_document', { path: docx, template: 'blank', title: 'Via the shim', markdown: '# Part one\n\n- First point' })
    expect(made.isError, made.text).toBe(false)
    const read = await shim.tool(10, 'read_document', { doc: docx })
    expect(read.text).toBe('<!-- style: Title -->\nVia the shim\n\n# Part one\n\n- First point')
  } finally {
    shim.end()
  }
})

test('the shim answers the handshake from agent-tools.json while LeafWorks is closed, and a tool call starts LeafWorks hidden', async () => {
  test.setTimeout(240_000)
  // One run of Press leaves agent-tools.json behind.
  launched = await launch()
  const { app, userData } = launched
  await agentEndpoint(userData)
  await closeLikeUser(app)
  launched = null
  await expect.poll(() => existsSync(join(userData, 'agent.json'))).toBe(false)

  const shim = startShim(userData)
  let pid = 0
  try {
    const init = await shim.call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'shim-test', version: '1' } })
    expect(init.result.serverInfo.name).toBe('leafworks')
    expect(typeof init.result.instructions).toBe('string')
    const list = await shim.call(2, 'tools/list')
    expect(list.result.tools).toHaveLength(TOOLS.length)
    // Still closed: the handshake started nothing.
    expect(existsSync(join(userData, 'agent.json'))).toBe(false)

    // A tool call starts Press (--background) and relays to it.
    const ctx = await shim.tool(3, 'get_context')
    expect(ctx.isError, ctx.text).toBe(false)
    expect(ctx.data.documents).toEqual([])
    const e = JSON.parse(readFileSync(join(userData, 'agent.json'), 'utf8')) as { pid: number }
    pid = e.pid
    expect(pid).toBeGreaterThan(0)
  } finally {
    shim.end()
    if (pid) spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
  }
})

// Brief 05: an agent works on the guide over HTTP with the token, and the Agents switch decides what happens.
import { existsSync, readFileSync, statSync } from 'fs'
import { dirname, join } from 'path'
import { expect, test } from '@playwright/test'
import { agentEndpoint, callTool, rpc, type Endpoint } from './agent'
import { GUIDE, copyFixture, cursorAtEnd, docInfo, docText, openDoc } from './docs'
import { closeLikeUser, launch, settingsSaved, type Launched } from './helpers'

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

async function setAgents(page: Launched['page'], mode: 'off' | 'suggest' | 'edit'): Promise<void> {
  await page.locator(`[data-agents="${mode}"]`).click()
  await settingsSaved(page)
}

const NEW_PARA = '0-0. **Added by the test.** A paragraph an agent inserted after 2-4.'

test('Edit: outline, insert after 2-4 (it renumbers), export, then one Ctrl+Z undoes the insert', async () => {
  test.setTimeout(240_000)
  launched = await launch()
  const { page, userData } = launched
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  await openDoc(page, path)
  await setAgents(page, 'edit')
  const e = await agentEndpoint(userData)

  const outline = await callTool(e, 'get_outline')
  expect(outline.isError, outline.text).toBe(false)
  expect(outline.data.title).toBe('Bifrost Studio User Guide')
  expect(JSON.stringify(outline.data.parts)).toContain('2-4')
  console.log(`http: get_outline -> "${outline.data.title}", ${outline.data.parts.length} parts, ${outline.data.words} words`)

  // The insert renumbers: the old 2-5 becomes 2-6 and references to it follow.
  await cursorAtEnd(page, '1-1')
  const ins = await callTool(e, 'insert_markdown', { at: { label: '2-4' }, where: 'after', markdown: NEW_PARA })
  expect(ins.isError, ins.text).toBe(false)
  expect(ins.data.ok).toBe(true)
  const after = (await docText(page))!
  expect(after).toContain('2-5. **Added by the test.**')
  expect(after).toContain('2-6. **Viewer.**')
  expect(after).not.toBe(src)
  console.log(`http: insert_markdown after 2-4 -> new paragraph ${Object.values(ins.data.labels).join(', ')}, ${Object.keys(ins.data.renumbered).length} labels renumbered, preflight ${JSON.stringify(ins.data.preflight)}`)
  // The file on disk is not touched until the user saves.
  expect(readFileSync(path, 'utf8')).toBe(src)
  expect((await docInfo(page))?.dirty).toBe(true)

  // Preflight sees the unsaved change; render_page draws a page of what the window shows.
  const pre = await callTool(e, 'preflight')
  expect(pre.isError, pre.text).toBe(false)
  expect(pre.data.errors).toBe(0)
  const shot = await rpc(e, 'tools/call', { name: 'render_page', arguments: { page: 2 } })
  const image = shot.json.result.content.find((c: { type: string }) => c.type === 'image')
  expect(image.mimeType).toBe('image/png')
  const png = Buffer.from(image.data, 'base64')
  expect(Math.max(png.readUInt32BE(16), png.readUInt32BE(20))).toBeLessThanOrEqual(1600)
  expect(JSON.parse(shot.json.result.content.find((c: { type: string }) => c.type === 'text').text).pages).toBeGreaterThan(40)
  console.log(`http: preflight -> ${pre.data.errors} errors, ${pre.data.warnings} warnings; render_page 2 -> PNG ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`)

  // Export builds the PDF from what the window shows, and checks it.
  const ex = await callTool(e, 'export_pdf')
  expect(ex.isError, ex.text).toBe(false)
  expect(ex.data.path).toBe(join(dirname(path), 'ClipWorks User Guide.pdf'))
  expect(existsSync(ex.data.path)).toBe(true)
  expect(statSync(ex.data.path).size).toBeGreaterThan(100_000)
  expect(ex.data.pages).toBeGreaterThan(40)
  console.log(`http: export_pdf -> ${ex.data.pages} pages, ${statSync(ex.data.path).size} bytes, PDF checks ${JSON.stringify({ errors: ex.data.preflight.errors, warnings: ex.data.preflight.warnings })}`)

  // One Ctrl+Z removes the insert and restores the labels.
  await cursorAtEnd(page, '1-1')
  await page.keyboard.press('Control+z')
  await expect.poll(() => docText(page)).toBe(src)
  expect((await docInfo(page))?.dirty).toBe(false)
})

test('Edit: all the writes of one run are one undo step, and Activity can undo the run', async () => {
  launched = await launch()
  const { page, userData } = launched
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  await openDoc(page, path)
  await setAgents(page, 'edit')
  const e = await agentEndpoint(userData)
  const run = { 'X-Press-Run': 'r_two_writes' }
  await cursorAtEnd(page, '1-1')
  const a = await callTool(e, 'insert_markdown', { at: { label: '2-4' }, where: 'after', markdown: NEW_PARA }, run)
  const b = await callTool(e, 'insert_markdown', { at: { label: '2-4' }, where: 'after', markdown: '0-0. **Second.** Another paragraph.' }, run)
  expect(a.isError, a.text).toBe(false)
  expect(b.isError, b.text).toBe(false)
  expect(await docText(page)).toContain('**Second.**')
  // The first write took a before-agent snapshot of the original; the second did not take another.
  const snaps = await page.evaluate(() => (globalThis as any).__press.store.history())
  expect(snaps.filter((s: { reason: string }) => s.reason === 'before-agent')).toHaveLength(1)
  // Review > Activity lists the calls and offers Undo run.
  await page.evaluate(() => (globalThis as any).__press.page('review'))
  await expect(page.locator('[data-activity="insert_markdown"]')).toHaveCount(2)
  await page.locator('[data-activity-undo]').click()
  await expect.poll(() => docText(page)).toBe(src)
})

test('Off refuses a write with the spec text; Suggest makes a suggestion and leaves the file alone', async () => {
  launched = await launch()
  const { page, userData } = launched
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  await openDoc(page, path)
  const e = await agentEndpoint(userData)

  await setAgents(page, 'off')
  const refused = await callTool(e, 'insert_markdown', { at: { label: '2-4' }, where: 'after', markdown: NEW_PARA })
  expect(refused.isError).toBe(true)
  expect(refused.text).toBe('Agents are off in LeafWorks (status bar). Ask the user to switch them to Suggest or Edit.')
  expect(await docText(page)).toBe(src)
  // Reading still works with the switch Off.
  expect((await callTool(e, 'get_outline')).isError).toBe(false)

  await setAgents(page, 'suggest')
  const sug = await callTool(e, 'insert_markdown', { at: { label: '2-4' }, where: 'after', markdown: NEW_PARA })
  expect(sug.isError, sug.text).toBe(false)
  expect(sug.data.suggested).toBe(true)
  expect(sug.data.suggestions).toHaveLength(1)
  expect(sug.data.preview).toContain('Added by the test')
  expect(await docText(page)).toBe(src)
  expect(readFileSync(path, 'utf8')).toBe(src)
  const sidecar = JSON.parse(readFileSync(path.replace(/\.md$/, '.press.json'), 'utf8'))
  expect(sidecar.suggestions).toHaveLength(1)
  expect(sidecar.suggestions[0]).toMatchObject({ kind: 'insert', status: 'open', author: { kind: 'agent' } })

  // Review lists it; Accept applies it through the ops (the labels follow), as one undo step.
  await page.evaluate(() => (globalThis as any).__press.page('review'))
  await expect(page.locator('[data-suggestion]')).toHaveCount(1)
  await page.locator('[data-suggestion-accept]').click()
  await expect.poll(async () => (await docText(page))!.includes('2-5. **Added by the test.**')).toBe(true)
  await expect.poll(() => JSON.parse(readFileSync(path.replace(/\.md$/, '.press.json'), 'utf8')).suggestions[0].status).toBe('accepted')
  // save is refused in Suggest mode.
  const saved = await callTool(e, 'save')
  expect(saved.isError).toBe(true)
  expect(saved.text).toBe('In Suggest mode the user decides when to save.')
})

test('the server answers this PC only, with the token', async () => {
  launched = await launch()
  const { userData } = launched
  const e: Endpoint = await agentEndpoint(userData)
  const base = `http://127.0.0.1:${e.port}`
  expect(e.token.length).toBeGreaterThanOrEqual(32)
  expect(e.pid).toBeGreaterThan(0)
  expect(e.launch).toContain('--background')
  const health = await fetch(`${base}/health`)
  expect(health.status).toBe(200)
  expect(await health.json()).toMatchObject({ ok: true, name: 'leafworks' })
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  const post = (headers: Record<string, string>) => fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })
  expect((await post({})).status).toBe(401)
  expect((await post({ Authorization: 'Bearer wrong' })).status).toBe(401)
  expect((await post({ Authorization: `Bearer ${e.token}`, Origin: 'http://example.com' })).status).toBe(403)
  expect((await post({ Authorization: `Bearer ${e.token}` })).status).toBe(200)
  // The tools list matches the file BaseWorks' connector answers from.
  const list = await rpc(e, 'tools/list')
  const file = JSON.parse(readFileSync(join(userData, 'agent-tools.json'), 'utf8'))
  expect(file.name).toBe('leafworks')
  expect(list.json.result.tools).toEqual(file.tools)
})

test('quitting removes agent.json; agent-tools.json stays', async () => {
  launched = await launch()
  const { app, userData } = launched
  await agentEndpoint(userData)
  expect(existsSync(join(userData, 'agent-tools.json'))).toBe(true)
  await closeLikeUser(app)
  launched = null
  await expect.poll(() => existsSync(join(userData, 'agent.json'))).toBe(false)
  expect(existsSync(join(userData, 'agent-tools.json'))).toBe(true)
})

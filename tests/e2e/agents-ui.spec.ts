// Brief 05: Settings › Agents (status only), the Agent panel (Ctrl+J) with its runners, and the Agents switch.
import { createServer, type Server } from 'http'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { expect, test } from '@playwright/test'
import { agentEndpoint } from './agent'
import { GUIDE, copyFixture, docText, openDoc } from './docs'
import { launch, settingsSaved, shellState, tmpDir, type Launched } from './helpers'

let launched: Launched | null = null
let server: Server | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
  server?.close()
  server = null
})

/** LeafWorks.settings.json in a temp folder, which the app reads when PRESS_SUITE_SETTINGS names it (test runs only). */
function suiteFile(content: Record<string, string> | null): string {
  const p = join(tmpDir('press-suite-'), 'LeafWorks.settings.json')
  if (content) writeFileSync(p, JSON.stringify(content))
  return p
}

async function openAgentsTab(page: Launched['page']): Promise<void> {
  await page.locator('[data-gear]').click()
  await page.locator('[data-settings-tab="agents"]').click()
  await page.locator('[data-agents-tab]').waitFor()
}

test('Settings › Agents with BaseWorks and its connector: a Connect button, no setup to copy', async () => {
  const file = suiteFile({ ConnectorPath: 'C:\\Suite\\WorksConnector.exe', SuitePath: process.execPath })
  launched = await launch(undefined, { env: { PRESS_SUITE_SETTINGS: file } })
  const { page, userData } = launched
  const e = await agentEndpoint(userData)
  await openAgentsTab(page)
  await expect(page.locator('[data-agents-listening="true"]')).toHaveText('Listening')
  await expect(page.locator('[data-agents-server]')).toContainText(`127.0.0.1:${e.port}`)
  await expect(page.locator('[data-agents-mode="suggest"]')).toBeVisible()
  await expect(page.locator('[data-agents-connect]')).toBeVisible()
  // The setups for an AI app BaseWorks doesn't list are there, folded away until asked for.
  await expect(page.locator('[data-snippet]').first()).toBeHidden()
  await page.locator('[data-agents-other] summary').click()
  await expect(page.locator('[data-snippet]')).toHaveCount(3)
  await expect(page.locator('[data-snippet]').first()).toBeVisible()
  // In a test run the button starts nothing; it must not report a problem either.
  await page.locator('[data-agents-connect]').click()
  await page.waitForTimeout(300)
  await expect(page.locator('.toast.error')).toHaveCount(0)
  // The mode follows the switch.
  await page.keyboard.press('Escape')
  await page.locator('[data-agents="edit"]').click()
  await openAgentsTab(page)
  await expect(page.locator('[data-agents-mode="edit"]')).toBeVisible()
})

test('Settings › Agents with a connector but an old Suite: it says to update BaseWorks', async () => {
  launched = await launch(undefined, { env: { PRESS_SUITE_SETTINGS: suiteFile({ ConnectorPath: 'C:\\Suite\\WorksConnector.exe' }) } })
  await agentEndpoint(launched.userData)
  await openAgentsTab(launched.page)
  await expect(launched.page.locator('[data-agents-update]')).toContainText('Update BaseWorks to connect AI apps')
  await expect(launched.page.locator('[data-agents-connect]')).toHaveCount(0)
})

test('Settings › Agents without BaseWorks: JSON, TOML and HTTP setups for leafworks that run LeafWorks.exe mcp', async () => {
  launched = await launch(undefined, { env: { PRESS_SUITE_SETTINGS: suiteFile(null) } })
  const { page, userData } = launched
  const e = await agentEndpoint(userData)
  await openAgentsTab(page)
  await expect(page.locator('[data-agents-setup]')).toBeVisible()
  await expect(page.locator('[data-snippet]')).toHaveCount(3)
  const text = await page.locator('[data-snippet] pre').allInnerTexts()
  expect(text[0]).toContain('"leafworks"')
  expect(text[0]).toContain('"mcp"')
  expect(text[1]).toContain('[mcp_servers.leafworks]')
  expect(text[1]).toContain('args = ["mcp"]')
  expect(text[2]).toContain(`http://127.0.0.1:${e.port}/mcp`)
  expect(text[2]).not.toContain(e.token)
  await expect(page.locator('[data-agents-connect]')).toHaveCount(0)
})

test('Ctrl+J opens the Agent panel; the endpoint runner keeps its key out of settings', async () => {
  launched = await launch()
  const { page, userData } = launched
  await expect(page.locator('[data-agent-panel]')).toHaveCount(0)
  await page.keyboard.press('Control+j')
  await expect(page.locator('[data-agent-panel]')).toBeVisible()
  await page.locator('select[aria-label="Agent"]').selectOption('endpoint')
  await page.locator('input[aria-label="Address"]').fill('http://127.0.0.1:9/v1')
  await page.locator('input[aria-label="Model"]').fill('test-model')
  await page.locator('input[aria-label="Key"]').fill('sk-test-secret-123')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('input[aria-label="Key"]')).toHaveAttribute('placeholder', /Saved/)
  await settingsSaved(page)
  const settings = (await shellState(page)).settings.agents.runner
  expect(settings.kind).toBe('endpoint')
  expect(settings.endpoint.baseUrl).toBe('http://127.0.0.1:9/v1')
  expect(JSON.stringify(settings)).not.toContain('sk-test-secret-123')
  const onDisk = readFileSync(join(userData, 'settings.json'), 'utf8')
  expect(onDisk).not.toContain('sk-test-secret-123')
  const secrets = readFileSync(join(userData, 'secrets.json'), 'utf8')
  expect(secrets).toContain('"endpoint"')
  expect(secrets).not.toContain('sk-test-secret-123')
  await page.keyboard.press('Control+j')
  await expect(page.locator('[data-agent-panel]')).toHaveCount(0)
})

test('an endpoint run calls the tools through the server, shows them live, and Undo run undoes the edit', async () => {
  test.setTimeout(120_000)
  // A stand-in for an OpenAI-compatible endpoint: it asks for the outline, inserts a paragraph, then says it is done.
  const steps = [
    { name: 'get_outline', arguments: {} },
    { name: 'insert_markdown', arguments: { at: { label: '2-4' }, where: 'after', markdown: '0-0. **From the panel.** Inserted by a run.' } }
  ]
  let n = 0
  server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const step = steps[n++]
      const message = step
        ? { role: 'assistant', content: null, tool_calls: [{ id: `call_${n}`, type: 'function', function: { name: step.name, arguments: JSON.stringify(step.arguments) } }] }
        : { role: 'assistant', content: 'Inserted one paragraph after 2-4.' }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message }] }))
    })
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port

  launched = await launch()
  const { page, userData } = launched
  const path = copyFixture(GUIDE)
  const src = readFileSync(path, 'utf8')
  await openDoc(page, path)
  await page.locator('[data-agents="edit"]').click()
  await settingsSaved(page)
  await agentEndpoint(userData)

  await page.keyboard.press('Control+j')
  await page.locator('select[aria-label="Agent"]').selectOption('endpoint')
  await page.locator('select[aria-label="API"]').selectOption('openai')
  await page.locator('input[aria-label="Address"]').fill(`http://127.0.0.1:${port}`)
  await page.locator('input[aria-label="Model"]').fill('stand-in')
  await page.locator('input[aria-label="Name"]').fill('Stand-in')
  await page.locator('textarea[aria-label="Prompt"]').fill('Add a paragraph after 2-4.')
  await page.locator('[data-agent-run]').click()

  await expect(page.locator('.agent-run.ok')).toHaveCount(1, { timeout: 60_000 })
  await expect(page.locator('[data-run-tools]')).toContainText('get_outline')
  await expect(page.locator('[data-run-tools]')).toContainText('insert_markdown')
  await expect(page.locator('.agent-run-text')).toContainText('Inserted one paragraph after 2-4.')
  expect(await docText(page)).toContain('2-5. **From the panel.**')

  // The calls are in Review › Activity under the endpoint's name.
  await page.evaluate(() => (globalThis as any).__press.page('review'))
  await expect(page.locator('[data-activity="insert_markdown"]')).toContainText('Stand-in')

  // Undo run, in the panel: one step removes everything the run changed.
  await expect(page.locator('[data-agent-undo]')).toBeVisible()
  await page.locator('[data-agent-undo]').click()
  await expect.poll(() => docText(page)).toBe(src)
  expect(existsSync(path.replace(/\.md$/, '.press.json'))).toBe(false)
})

test('a custom command runs with the connection file, and Stop ends it', async () => {
  test.setTimeout(120_000)
  const dir = tmpDir('press-custom-runner-')
  const script = join(dir, 'wait.cjs')
  writeFileSync(script, "console.log('started'); setTimeout(() => {}, 120000)\n")
  launched = await launch()
  const { page, userData } = launched
  await agentEndpoint(userData)
  await page.keyboard.press('Control+j')
  await page.locator('select[aria-label="Agent"]').selectOption('custom')
  await page.locator('textarea[aria-label="Command"]').fill(`"${process.execPath}" "${script}" {mcp_config}`)
  await settingsSaved(page)
  await page.locator('textarea[aria-label="Prompt"]').fill('Wait.')
  await page.locator('[data-agent-run]').click()
  await expect(page.locator('.agent-run.busy')).toHaveCount(1)
  await expect(page.locator('.agent-run-text')).toContainText('started', { timeout: 30_000 })
  await page.locator('[data-agent-stop]').click()
  await expect(page.locator('.agent-run.failed')).toHaveCount(1, { timeout: 30_000 })
})

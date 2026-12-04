import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentStatus, connectorState, setupSnippets } from '../../../src/main/agent/status'
import { parseSuiteSettings, readSuiteSettings, suiteSettingsPath } from '../../../src/main/suite/suiteSettings'

describe('LeafWorks.settings.json', () => {
  it('keeps the paths it knows and ignores the rest', () => {
    expect(parseSuiteSettings('{"DataFolder":"D:\\\\LeafWorks","ConnectorPath":"C:\\\\S\\\\WorksConnector.exe","SuitePath":"C:\\\\S\\\\BaseWorks.exe","Other":1}')).toEqual({
      DataFolder: 'D:\\LeafWorks',
      ConnectorPath: 'C:\\S\\WorksConnector.exe',
      SuitePath: 'C:\\S\\BaseWorks.exe'
    })
  })

  it('treats a missing, empty or broken file as nothing, and reads past a BOM', async () => {
    expect(parseSuiteSettings('')).toEqual({})
    expect(parseSuiteSettings('{ nope')).toEqual({})
    expect(parseSuiteSettings('[1]')).toEqual({})
    expect(parseSuiteSettings('{"ConnectorPath": "  ", "SuitePath": 5}')).toEqual({})
    expect(parseSuiteSettings('\uFEFF{"SuitePath":"x"}')).toEqual({ SuitePath: 'x' })
    expect(await readSuiteSettings(join(tmpdir(), 'press-no-such-folder', 'LeafWorks.settings.json'))).toEqual({})
    const d = mkdtempSync(join(tmpdir(), 'press-suite-'))
    writeFileSync(join(d, 'LeafWorks.settings.json'), '{"ConnectorPath":"c"}')
    expect(await readSuiteSettings(join(d, 'LeafWorks.settings.json'))).toEqual({ ConnectorPath: 'c' })
  })

  it('is read beside the program; only a test run may point elsewhere', () => {
    // Paths built with the platform's separator, so the checks mean the same on the Linux CI runner.
    expect(suiteSettingsPath(join('C:', 'Program Files', 'LeafWorks', 'LeafWorks.exe'), {})).toBe(join('C:', 'Program Files', 'LeafWorks', 'LeafWorks.settings.json'))
    expect(suiteSettingsPath(join('C:', 'P', 'LeafWorks.exe'), { PRESS_SUITE_SETTINGS: 'X:\\other.json' })).toBe(join('C:', 'P', 'LeafWorks.settings.json'))
    expect(suiteSettingsPath(join('C:', 'P', 'LeafWorks.exe'), { PRESS_TEST: '1', PRESS_SUITE_SETTINGS: 'X:\\other.json' })).toBe('X:\\other.json')
  })
})

describe("Settings › Agents has three states, from BaseWorks' file", () => {
  it('ConnectorPath and SuitePath: a Connect in BaseWorks button', () => {
    const s = agentStatus({ port: 47841, mode: 'suggest', suite: { ConnectorPath: 'c', SuitePath: 's' }, exe: 'LeafWorks.exe', agentFile: 'agent.json' })
    expect(connectorState({ ConnectorPath: 'c', SuitePath: 's' })).toBe('connect')
    expect(s).toMatchObject({ connector: 'connect', suitePath: 's', mode: 'suggest', server: { listening: true, port: 47841, agentFile: 'agent.json' } })
    // An AI app BaseWorks doesn't list still gets a setup to copy.
    expect(JSON.parse(s.setup!.json).mcpServers.leafworks).toEqual({ command: 'LeafWorks.exe', args: ['mcp'] })
  })

  it('ConnectorPath without SuitePath: update BaseWorks', () => {
    const s = agentStatus({ port: 47841, mode: 'edit', suite: { ConnectorPath: 'c' }, exe: 'LeafWorks.exe', agentFile: 'agent.json' })
    expect(s).toMatchObject({ connector: 'update-suite', suitePath: null })
    expect(s.setup).not.toBeNull()
  })

  it('neither: a setup to copy, as JSON, TOML and HTTP, for leafworks running LeafWorks.exe mcp', () => {
    const s = agentStatus({ port: 47841, mode: 'off', suite: {}, exe: 'C:\\LeafWorks\\LeafWorks.exe', agentFile: 'C:\\ud\\agent.json' })
    expect(s.connector).toBe('setup')
    const { json, toml, http } = s.setup!
    expect(JSON.parse(json)).toEqual({ mcpServers: { 'leafworks': { command: 'C:\\LeafWorks\\LeafWorks.exe', args: ['mcp'] } } })
    expect(toml).toContain('[mcp_servers.leafworks]')
    expect(toml).toContain('command = "C:\\\\LeafWorks\\\\LeafWorks.exe"')
    expect(toml).toContain('args = ["mcp"]')
    expect(JSON.parse(http).mcpServers['leafworks']).toMatchObject({ type: 'http', url: 'http://127.0.0.1:47841/mcp' })
  })

  it('SuitePath alone is not enough to connect; the connector does the work', () => {
    expect(connectorState({ SuitePath: 's' })).toBe('setup')
    expect(connectorState({})).toBe('setup')
  })

  it('reports the server as not listening when it has no port, and never puts the token in the HTTP setup', () => {
    const s = agentStatus({ port: null, mode: 'suggest', suite: {}, exe: 'p', agentFile: 'agent.json' })
    expect(s.server).toEqual({ listening: false, port: null, agentFile: 'agent.json' })
    expect(setupSnippets('p', null, 'agent.json').http).toContain('47841')
    expect(setupSnippets('p', 5, 'agent.json').http).toContain('Bearer <the token in agent.json>')
  })
})

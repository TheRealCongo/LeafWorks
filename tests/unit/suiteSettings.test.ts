/**
 * LeafWorks.settings.json, the file BaseWorks writes beside the program. LeafWorks reads it, never writes it, and a
 * missing or broken file only means LeafWorks was not installed by BaseWorks.
 */
import { promises as fsp } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { parseSuiteSettings, readSuiteSettings, suiteSettingsPath } from '../../src/main/suite/suiteSettings'
import { tmpRoot } from './main/tmp'

const COMPLETE = {
  ManagedBy: 'BaseWorks',
  DataFolder: 'C:\\Users\\Sam\\Documents\\Works\\LeafWorks',
  ConnectorPath: 'C:\\Works AppData\\BaseWorks\\WorksConnector.exe',
  SuitePath: 'C:\\Works AppData\\BaseWorks\\BaseWorks.exe'
}

describe('parseSuiteSettings', () => {
  it('reads a complete file; fields it does not know are ignored', () => {
    expect(parseSuiteSettings(JSON.stringify({ ...COMPLETE, FieldForLater: ['x'], Later: 1 }))).toEqual({
      DataFolder: COMPLETE.DataFolder,
      ConnectorPath: COMPLETE.ConnectorPath,
      SuitePath: COMPLETE.SuitePath
    })
  })

  it('reads a partial file: only the fields that are there', () => {
    expect(parseSuiteSettings(JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: 'D:\\Work\\LeafWorks' }))).toEqual({ DataFolder: 'D:\\Work\\LeafWorks' })
    expect(parseSuiteSettings(JSON.stringify({ SuitePath: 'C:\\Suite\\BaseWorks.exe' }))).toEqual({ SuitePath: 'C:\\Suite\\BaseWorks.exe' })
  })

  it('keeps nothing from a field of the wrong type, an empty field or a blank one', () => {
    expect(parseSuiteSettings(JSON.stringify({ DataFolder: 7, ConnectorPath: '', SuitePath: '   ' }))).toEqual({})
    expect(parseSuiteSettings(JSON.stringify({ DataFolder: null, SuitePath: { path: 'x' } }))).toEqual({})
  })

  it('trims the text of a field', () => {
    expect(parseSuiteSettings(JSON.stringify({ DataFolder: '  C:\\Work  ' }))).toEqual({ DataFolder: 'C:\\Work' })
  })

  it('reads a file that starts with a byte order mark, as Windows PowerShell writes it', () => {
    expect(parseSuiteSettings(`\uFEFF${JSON.stringify(COMPLETE)}`).DataFolder).toBe(COMPLETE.DataFolder)
  })

  it('gives an empty result, never an error, for text that is not a JSON object', () => {
    for (const text of ['', '   ', '{', '{"DataFolder":', 'not json', '[]', '["DataFolder"]', 'null', '42', '"C:\\\\Work"', 'true']) {
      expect(parseSuiteSettings(text), JSON.stringify(text)).toEqual({})
    }
  })
})

describe('readSuiteSettings', () => {
  it('reads the file on disk', async () => {
    const file = join(tmpRoot(), 'LeafWorks.settings.json')
    await fsp.writeFile(file, JSON.stringify(COMPLETE))
    expect(await readSuiteSettings(file)).toMatchObject({ DataFolder: COMPLETE.DataFolder, SuitePath: COMPLETE.SuitePath })
  })

  it('gives an empty result when the file is missing, is a folder or is broken', async () => {
    const dir = tmpRoot()
    expect(await readSuiteSettings(join(dir, 'LeafWorks.settings.json'))).toEqual({})
    expect(await readSuiteSettings(dir)).toEqual({})
    const broken = join(dir, 'broken.json')
    await fsp.writeFile(broken, '{"DataFolder": "C:\\\\Work"')
    expect(await readSuiteSettings(broken)).toEqual({})
  })

  it('never changes the file', async () => {
    const file = join(tmpRoot(), 'LeafWorks.settings.json')
    const text = `\uFEFF${JSON.stringify(COMPLETE, null, 2)}`
    await fsp.writeFile(file, text)
    const before = await fsp.stat(file)
    await readSuiteSettings(file)
    expect(await fsp.readFile(file, 'utf8')).toBe(text)
    expect((await fsp.stat(file)).mtimeMs).toBe(before.mtimeMs)
  })
})

describe('suiteSettingsPath', () => {
  it('is beside the program', () => {
    // The program path is built with the platform's separator, so the check means the same on the Linux CI runner.
    expect(suiteSettingsPath(join('C:', 'Works AppData', 'LeafWorks', 'LeafWorks.exe'), {})).toBe(join('C:', 'Works AppData', 'LeafWorks', 'LeafWorks.settings.json'))
  })

  it('may be pointed elsewhere, in test runs only', () => {
    expect(suiteSettingsPath('C:\\Apps\\LeafWorks.exe', { PRESS_TEST: '1', PRESS_SUITE_SETTINGS: 'D:\\t\\s.json' })).toBe('D:\\t\\s.json')
    expect(suiteSettingsPath('C:\\Apps\\LeafWorks.exe', { PRESS_SUITE_SETTINGS: 'D:\\t\\s.json' })).toMatch(/LeafWorks\.settings\.json$/)
  })
})

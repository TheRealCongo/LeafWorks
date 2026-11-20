// LeafWorks.settings.json beside the program: written by BaseWorks when it installs LeafWorks, read here and never
// written (docs/spec/files.md). A missing or broken file means LeafWorks was not installed by BaseWorks. Never throws.
import { promises as fsp } from 'fs'
import { dirname, join } from 'path'

export interface SuiteSettings {
  /** LeafWorks' work folder: new documents, the sample guide, imported packages. */
  DataFolder?: string
  /** WorksConnector.exe, for the status-only Agents tab. */
  ConnectorPath?: string
  /** BaseWorks.exe; the Agents tab opens `--ai-apps` with it. */
  SuitePath?: string
}

const KEYS: (keyof SuiteSettings)[] = ['DataFolder', 'ConnectorPath', 'SuitePath']

/** The known fields of the file's text that hold a non-empty string; unknown fields are ignored. */
export function parseSuiteSettings(text: string): SuiteSettings {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return {}
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: SuiteSettings = {}
  for (const k of KEYS) {
    const v = (raw as Record<string, unknown>)[k]
    if (typeof v === 'string' && v.trim()) out[k] = v.trim()
  }
  return out
}

/** Where BaseWorks' file is: beside the program. Test runs may point elsewhere with PRESS_SUITE_SETTINGS. */
export function suiteSettingsPath(exe: string = process.execPath, env: NodeJS.ProcessEnv = process.env): string {
  if (env['PRESS_TEST'] === '1' && env['PRESS_SUITE_SETTINGS']) return env['PRESS_SUITE_SETTINGS']
  return join(dirname(exe), 'LeafWorks.settings.json')
}

export async function readSuiteSettings(file: string = suiteSettingsPath()): Promise<SuiteSettings> {
  try {
    return parseSuiteSettings(await fsp.readFile(file, 'utf8'))
  } catch {
    return {}
  }
}

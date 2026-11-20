// Small secrets (the Agent panel's endpoint key) encrypted with the OS keychain through safeStorage (DPAPI on Windows)
// in userData/secrets.json, as RoadWorks does. Never written beside a document.
import { safeStorage } from 'electron'
import { promises as fsp } from 'fs'
import { join } from 'path'
import { writeAtomic } from '../fsAtomic'

export class Secrets {
  private readonly file: string
  constructor(dir: string) {
    this.file = join(dir, 'secrets.json')
  }

  private async readAll(): Promise<Record<string, string>> {
    try {
      const j: unknown = JSON.parse(await fsp.readFile(this.file, 'utf8'))
      return typeof j === 'object' && j !== null ? (j as Record<string, string>) : {}
    } catch {
      return {}
    }
  }

  async set(name: string, value: string | null): Promise<void> {
    const all = await this.readAll()
    if (!value) delete all[name]
    else if (safeStorage.isEncryptionAvailable()) all[name] = 'enc:' + safeStorage.encryptString(value).toString('base64')
    // Without an OS keychain (some Linux setups) keep it obfuscated rather than refuse.
    else all[name] = 'b64:' + Buffer.from(value, 'utf8').toString('base64')
    await writeAtomic(this.file, JSON.stringify(all, null, 2) + '\n')
  }

  async get(name: string): Promise<string | null> {
    const v = (await this.readAll())[name]
    if (!v) return null
    try {
      if (v.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(v.slice(4), 'base64'))
      if (v.startsWith('b64:')) return Buffer.from(v.slice(4), 'base64').toString('utf8')
    } catch {
      return null
    }
    return null
  }

  async has(name: string): Promise<boolean> {
    return !!(await this.readAll())[name]
  }
}

// Saved signatures (brief 07): the pictures a person drew, typed or loaded, kept in the user-data folder and
// encrypted with the operating system's key (Electron's safeStorage). The store takes the encrypt and decrypt
// functions as arguments, so tests can load it without Electron.
import { promises as fsp } from 'fs'
import type { SavedSignature } from '@shared/api'
import { newId } from '@shared/ids'
import { writeAtomic } from './fsAtomic'

export interface Crypto {
  available(): boolean
  encrypt(text: string): Uint8Array
  decrypt(data: Uint8Array): string
}

interface Stored {
  id: string
  name: string
  kind: 'signature' | 'initials'
  /** PNG, base64. */
  png: string
  createdAt: string
}

const MAX_BYTES = 2_000_000
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47]

/** The file holds one encrypted block: the whole list as JSON. */
export class SignatureStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly file: string,
    private readonly crypto: Crypto
  ) {}

  private async read(): Promise<Stored[]> {
    let data: Buffer
    try {
      data = await fsp.readFile(this.file)
    } catch {
      return []
    }
    try {
      const parsed: unknown = JSON.parse(this.crypto.decrypt(new Uint8Array(data)))
      return Array.isArray(parsed) ? parsed.filter((s): s is Stored => typeof s?.id === 'string' && typeof s?.png === 'string') : []
    } catch {
      // The key changed (another Windows account) or the file is damaged: keep it for the user and start empty.
      await fsp.copyFile(this.file, `${this.file}.unreadable`).catch(() => {})
      return []
    }
  }

  private write(list: Stored[]): Promise<void> {
    return writeAtomic(this.file, this.crypto.encrypt(JSON.stringify(list)))
  }

  /** One change at a time, so two quick saves never lose one. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.catch(() => {}).then(fn)
    this.chain = run
    return run
  }

  async list(): Promise<SavedSignature[]> {
    return this.serial(async () =>
      (await this.read()).map((s) => ({ id: s.id, name: s.name, kind: s.kind, png: new Uint8Array(Buffer.from(s.png, 'base64')), createdAt: s.createdAt }))
    )
  }

  async save(name: string, kind: 'signature' | 'initials', png: Uint8Array): Promise<SavedSignature> {
    return this.serial(async () => {
      if (!this.crypto.available()) {
        throw new Error("Windows can't encrypt the signature on this account, so LeafWorks didn't save it. Place it without saving, or sign in to Windows normally.")
      }
      if (!(png instanceof Uint8Array) || png.length < 8 || !PNG_MAGIC.every((b, i) => png[i] === b)) throw new Error('The signature must be a PNG picture.')
      if (png.length > MAX_BYTES) throw new Error('That signature picture is over 2 MB; use a smaller one.')
      const list = await this.read()
      const entry: Stored = {
        id: newId('sig_'),
        name: name.trim().slice(0, 60) || (kind === 'initials' ? 'Initials' : 'Signature'),
        kind: kind === 'initials' ? 'initials' : 'signature',
        png: Buffer.from(png).toString('base64'),
        createdAt: new Date().toISOString()
      }
      await this.write([...list, entry])
      return { id: entry.id, name: entry.name, kind: entry.kind, png, createdAt: entry.createdAt }
    })
  }

  async remove(id: string): Promise<void> {
    return this.serial(async () => {
      const list = await this.read()
      if (list.some((s) => s.id === id)) await this.write(list.filter((s) => s.id !== id))
    })
  }
}

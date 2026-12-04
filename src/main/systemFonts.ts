// The fonts on this PC and the ones LeafWorks ships, for the font layer (src/shared/pdf/fonts.ts). The index reads
// only what it needs from each file's headers (the table directory, and the name, OS/2 and head tables), never the
// glyphs, and it is built on the first request. Font folders: %WINDIR%\Fonts, the user's own
// %LOCALAPPDATA%\Microsoft\Windows\Fonts, and resources/fonts. Elsewhere than Windows only the shipped fonts are there.

import { promises as fsp } from 'fs'
import path from 'path'
import type { FaceInfo, FontSource } from '@shared/pdf/fonts'

export interface FontFolder {
  dir: string
  source: 'system' | 'user'
}

/** The Windows font folders: the system's and the user's own. None when the environment names neither. */
export function fontFolders(env: NodeJS.ProcessEnv = process.env): FontFolder[] {
  const out: FontFolder[] = []
  const win = env['WINDIR'] ?? env['windir'] ?? env['SystemRoot']
  if (win) out.push({ dir: path.join(win, 'Fonts'), source: 'system' })
  if (env['LOCALAPPDATA']) out.push({ dir: path.join(env['LOCALAPPDATA'], 'Microsoft', 'Windows', 'Fonts'), source: 'user' })
  return out
}

const FONT_FILE = /\.(ttf|otf|ttc|otc)$/i

type Face = Omit<FaceInfo, 'id' | 'source' | 'file'>

const u16 = (b: Uint8Array, at: number): number => (b[at] << 8) | b[at + 1]
const u32 = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
const tag = (b: Uint8Array, at: number): string => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])

/** UTF-16BE, as Windows name records are stored. */
function utf16be(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(u16(b, i))
  return s
}

/** The English (or failing that, the first Windows, then Mac) string of each name id asked for. */
function names(table: Uint8Array, ids: number[]): Map<number, string> {
  const count = u16(table, 2)
  const strings = u16(table, 4)
  const rank = new Map<number, number>()
  const out = new Map<number, string>()
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12
    if (r + 12 > table.length) break
    const [platform, encoding, language, id, length, offset] = [0, 2, 4, 6, 8, 10].map((k) => u16(table, r + k))
    if (!ids.includes(id)) continue
    let score = 0
    if (platform === 3 && (encoding === 1 || encoding === 10)) score = language === 0x409 ? 3 : 2
    else if (platform === 1 && encoding === 0) score = language === 0 ? 1 : 0
    if (score === 0 || score <= (rank.get(id) ?? 0)) continue
    const bytes = table.subarray(strings + offset, strings + offset + length)
    out.set(id, platform === 3 ? utf16be(bytes) : String.fromCharCode(...bytes))
    rank.set(id, score)
  }
  return out
}

/**
 * The faces of one font file, read from its headers. `bytesRead` is how much of the file was read. A file that isn't
 * a TrueType or OpenType font, or a face with no outlines (bitmaps only), gives nothing.
 */
export async function readFaces(file: string): Promise<{ faces: Face[]; bytesRead: number }> {
  const fh = await fsp.open(file, 'r')
  let bytesRead = 0
  const read = async (at: number, length: number): Promise<Uint8Array> => {
    const buf = new Uint8Array(length)
    const { bytesRead: n } = await fh.read(buf, 0, length, at)
    bytesRead += n
    return buf.subarray(0, n)
  }
  try {
    const top = await read(0, 12)
    if (top.length < 12) return { faces: [], bytesRead }
    let starts = [0]
    const collection = tag(top, 0) === 'ttcf'
    if (collection) {
      const n = u32(top, 8)
      const offsets = await read(12, n * 4)
      starts = Array.from({ length: n }, (_, i) => u32(offsets, i * 4))
    }
    const faces: Face[] = []
    for (let index = 0; index < starts.length; index++) {
      const head = collection ? await read(starts[index], 12) : top
      const version = tag(head, 0)
      if (version !== '\x00\x01\x00\x00' && version !== 'true' && version !== 'OTTO') continue
      const count = u16(head, 4)
      const dir = await read(starts[index] + 12, count * 16)
      const tables = new Map<string, { at: number; length: number }>()
      for (let i = 0; i * 16 + 16 <= dir.length; i++) tables.set(tag(dir, i * 16), { at: u32(dir, i * 16 + 8), length: u32(dir, i * 16 + 12) })
      const outlines = tables.has('CFF ') || tables.has('CFF2') ? 'cff' : tables.has('glyf') ? 'truetype' : null
      const nameT = tables.get('name')
      if (!outlines || !nameT) continue
      const os2T = tables.get('OS/2')
      const headT = tables.get('head')
      const os2 = os2T ? await read(os2T.at, Math.min(os2T.length, 64)) : null
      const macStyle = headT && headT.length >= 46 ? u16(await read(headT.at + 44, 2), 0) : 0
      const n = names(await read(nameT.at, nameT.length), [1, 2, 6, 16, 17])
      const family = (n.get(16) ?? n.get(1) ?? '').trim()
      if (!family) continue
      const style = (n.get(17) ?? n.get(2) ?? 'Regular').trim()
      const weight = os2 && os2.length >= 6 ? u16(os2, 4) : macStyle & 1 ? 700 : 400
      const italic = os2 && os2.length >= 64 ? (u16(os2, 62) & 1) === 1 : (macStyle & 2) === 2
      faces.push({
        index,
        postscriptName: (n.get(6) ?? `${family}-${style}`).replace(/\s+/g, ''),
        family,
        style,
        weight: weight || 400,
        italic,
        fsType: os2 && os2.length >= 10 ? u16(os2, 8) : 0,
        outlines,
        collection
      })
    }
    return { faces, bytesRead }
  } finally {
    await fh.close()
  }
}

/** Every face in the folders, then in the shipped fonts folder. Files that can't be read are left out. */
export async function indexFaces(folders: FontFolder[], bundledDir: string): Promise<FaceInfo[]> {
  const all = [...folders, { dir: bundledDir, source: 'bundled' as const }]
  const out: FaceInfo[] = []
  for (const { dir, source } of all) {
    let files: string[]
    try {
      files = (await fsp.readdir(dir)).filter((f) => FONT_FILE.test(f)).sort()
    } catch {
      continue
    }
    // A few files at a time: the system folder holds hundreds.
    const found: FaceInfo[][] = new Array(files.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < files.length) {
        const i = next++
        const file = path.join(dir, files[i])
        try {
          found[i] = (await readFaces(file)).faces.map((f) => ({ ...f, id: `${source}:${files[i]}#${f.index}`, source, file }))
        } catch {
          found[i] = []
        }
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker))
    for (const f of found) out.push(...f)
  }
  return out
}

/**
 * The font source for the main process (and the window, over IPC): the Windows font folders and resources/fonts.
 * `read` takes only an id the index gave out, never a path.
 */
export function nodeFontSource(resourcesDir: string, folders: FontFolder[] = fontFolders()): FontSource {
  let index: Promise<FaceInfo[]> | null = null
  const faces = (): Promise<FaceInfo[]> => (index ??= indexFaces(folders, path.join(resourcesDir, 'fonts')))
  return {
    faces,
    async read(id: string): Promise<Uint8Array> {
      const face = typeof id === 'string' ? (await faces()).find((f) => f.id === id) : undefined
      if (!face) throw new Error(`There is no font "${String(id)}" in the font list.`)
      return new Uint8Array(await fsp.readFile(face.file))
    }
  }
}

// Font sources for the font layer's tests: the shipped Liberation fonts in memory (with their fsType changed when a
// test needs a restricted font), and the node source main uses, over resources/fonts alone or with this PC's fonts.
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import type { FaceInfo, FontSource } from '@shared/pdf/fonts'
import { fontFolders, nodeFontSource } from '../../../src/main/systemFonts'

export const RESOURCES = join(__dirname, '../../../resources')
export const FONTS = join(RESOURCES, 'fonts')

/** C:\Windows\Fonts is there (the tests that need installed fonts skip elsewhere, as on CI). */
export const WINDOWS_FONTS = process.platform === 'win32' && existsSync(join(process.env['WINDIR'] ?? 'C:\\Windows', 'Fonts'))

export const liberation = (file: string): Uint8Array => new Uint8Array(readFileSync(join(FONTS, file)))

/** A copy of a font file with its OS/2 fsType set to `fsType`. */
export function withFsType(bytes: Uint8Array, fsType: number): Uint8Array {
  const out = bytes.slice()
  const view = new DataView(out.buffer)
  const tables = view.getUint16(4)
  for (let i = 0; i < tables; i++) {
    const rec = 12 + i * 16
    if (String.fromCharCode(...out.subarray(rec, rec + 4)) === 'OS/2') {
      view.setUint16(view.getUint32(rec + 8) + 8, fsType)
      return out
    }
  }
  throw new Error('no OS/2 table')
}

export interface MemoryFace {
  family: string
  file: string
  bold?: boolean
  italic?: boolean
  source?: FaceInfo['source']
  fsType?: number
}

/** A font source in memory: each face is a shipped Liberation file, under the family and fsType the test gives it. */
export function memorySource(list: MemoryFace[]): FontSource & { reads: string[] } {
  const bytes = new Map<string, Uint8Array>()
  const faces: FaceInfo[] = list.map((m, i) => {
    const id = `${m.source ?? 'system'}:${m.family}-${i}#0`
    const data = m.fsType === undefined ? liberation(m.file) : withFsType(liberation(m.file), m.fsType)
    bytes.set(id, data)
    return {
      id,
      source: m.source ?? 'system',
      file: join(FONTS, m.file),
      index: 0,
      postscriptName: m.file.replace(/\.ttf$/, ''),
      family: m.family,
      style: `${m.bold ? 'Bold' : ''}${m.italic ? ' Italic' : ''}`.trim() || 'Regular',
      weight: m.bold ? 700 : 400,
      italic: !!m.italic,
      fsType: m.fsType ?? 0,
      outlines: 'truetype',
      collection: false
    }
  })
  const reads: string[] = []
  return {
    reads,
    faces: async () => faces,
    read: async (id) => {
      reads.push(id)
      const b = bytes.get(id)
      if (!b) throw new Error(`no face ${id}`)
      return b
    }
  }
}

/** The shipped Liberation Sans, Serif and Mono faces, as resources/fonts holds them. */
export const BUNDLED: MemoryFace[] = (['Sans', 'Serif', 'Mono'] as const).flatMap((k) =>
  (['Regular', 'Bold', 'Italic', 'BoldItalic'] as const).map((s) => ({
    family: `Liberation ${k}`,
    file: `Liberation${k}-${s}.ttf`,
    bold: s.startsWith('Bold'),
    italic: s.endsWith('Italic'),
    source: 'bundled' as const
  }))
)

/** The source main sets: this PC's font folders (none off Windows) and resources/fonts. */
export const mainFontSource = (): FontSource => nodeFontSource(RESOURCES, WINDOWS_FONTS ? fontFolders() : [])

/** Whether a face of any CJK family the font layer looks for is installed. */
export async function hasCjkFont(src: FontSource): Promise<boolean> {
  const cjk = new Set(['microsoftyahei', 'microsoftjhenghei', 'yugothic', 'malgungothic'])
  return (await src.faces()).some((f) => cjk.has(f.family.toLowerCase().replace(/[^a-z0-9]/g, '')))
}

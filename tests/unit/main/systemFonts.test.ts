import { statSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { fontFolders, indexFaces, nodeFontSource, readFaces } from '../../../src/main/systemFonts'
import { FONTS, RESOURCES, WINDOWS_FONTS } from '../pdf/fontHelpers'

const WIN_FONTS = join(process.env['WINDIR'] ?? 'C:\\Windows', 'Fonts')
/** A full Windows desktop has a CJK collection; a build server's Windows image may have neither. */
const HAS_CJK = ['msyh.ttc', 'YuGothR.ttc'].some((f) => statSync(join(WIN_FONTS, f), { throwIfNoEntry: false }))

describe('fontFolders', () => {
  it('names the system and the user font folders from the environment, and none without them', () => {
    expect(fontFolders({ WINDIR: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' })).toEqual([
      { dir: join('C:\\Windows', 'Fonts'), source: 'system' },
      { dir: join('C:\\Users\\a\\AppData\\Local', 'Microsoft', 'Windows', 'Fonts'), source: 'user' }
    ])
    expect(fontFolders({})).toEqual([])
  })
})

describe('readFaces', () => {
  it('reads only the headers of a font file', async () => {
    const file = join(FONTS, 'LiberationSerif-Bold.ttf')
    const { faces, bytesRead } = await readFaces(file)
    expect(faces).toEqual([
      { index: 0, postscriptName: 'LiberationSerif-Bold', family: 'Liberation Serif', style: 'Bold', weight: 700, italic: false, fsType: 0, outlines: 'truetype', collection: false }
    ])
    expect(bytesRead).toBeLessThan(statSync(file).size / 20)
  })

  it.skipIf(!WINDOWS_FONTS)('reads Arial and a face of a collection from their headers', async () => {
    const arial = await readFaces(join(WIN_FONTS, 'arial.ttf'))
    expect(arial.faces[0]).toMatchObject({ family: 'Arial', style: 'Regular', weight: 400, italic: false, collection: false })
    expect(arial.bytesRead).toBeLessThan(statSync(join(WIN_FONTS, 'arial.ttf')).size / 20)
    const cjk = ['msyh.ttc', 'YuGothR.ttc'].map((f) => join(WIN_FONTS, f)).find((f) => statSync(f, { throwIfNoEntry: false }))
    if (!cjk) return
    const ttc = await readFaces(cjk)
    expect(ttc.faces.length).toBeGreaterThan(1)
    expect(ttc.faces.every((f) => f.collection)).toBe(true)
    expect(ttc.faces.map((f) => f.family)).toContain(cjk.endsWith('msyh.ttc') ? 'Microsoft YaHei' : 'Yu Gothic')
    expect(ttc.bytesRead).toBeLessThan(statSync(cjk).size / 20)
  })
})

describe('indexFaces and nodeFontSource', () => {
  it('lists the shipped fonts and reads a face by its id only', async () => {
    const src = nodeFontSource(RESOURCES, [])
    const faces = await src.faces()
    expect(faces.every((f) => f.source === 'bundled')).toBe(true)
    const families = new Set(faces.map((f) => f.family))
    for (const f of ['Liberation Sans', 'Liberation Serif', 'Liberation Mono', 'Liberation Sans Narrow']) expect(families).toContain(f)
    expect(faces.filter((f) => f.family === 'Liberation Serif' || f.family === 'Liberation Mono')).toHaveLength(8)
    const sans = faces.find((f) => f.postscriptName === 'LiberationSans')!
    expect(sans.id).toBe('bundled:LiberationSans-Regular.ttf#0')
    expect((await src.read(sans.id)).length).toBe(statSync(join(FONTS, 'LiberationSans-Regular.ttf')).size)
    await expect(src.read('bundled:../../package.json#0')).rejects.toThrow(/no font/)
    await expect(src.read(join(FONTS, 'LiberationSans-Regular.ttf'))).rejects.toThrow(/no font/)
    await expect(src.read(undefined as unknown as string)).rejects.toThrow(/no font/)
  })

  it.skipIf(!WINDOWS_FONTS)('indexes the Windows fonts with Arial and, on a full desktop, a CJK collection', async () => {
    const faces = await indexFaces(fontFolders(), FONTS)
    expect(faces.find((f) => f.id === 'system:arial.ttf#0')).toMatchObject({ family: 'Arial', source: 'system' })
    expect(faces.filter((f) => f.source === 'bundled')).toHaveLength(14)
    if (!HAS_CJK) return
    expect(faces.some((f) => /^system:(msyh|YuGothR)\.ttc#\d+$/.test(f.id) && f.collection)).toBe(true)
    expect(faces.filter((f) => f.source === 'system').length).toBeGreaterThan(100)
  }, 60_000)
})

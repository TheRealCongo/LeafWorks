import { promises as fsp } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { copySampleGuide, SAMPLE_FILE } from '../../../src/main/sample'
import { preflightSource } from '@shared/preflight/source'
import { styleForDoc } from '@shared/styles/manifest'
import { parseTg } from '@shared/tg/parse'
import { tmpRoot } from './tmp'

const GUIDE_DIR = join(__dirname, '../../../resources/sample')

describe('copySampleGuide', () => {
  it('copies the sample guide and its figures into <work folder>\\Sample, byte for byte', async () => {
    const work = tmpRoot()
    const path = await copySampleGuide(GUIDE_DIR, work)
    expect(path).toBe(join(work, 'Sample', SAMPLE_FILE))
    expect((await fsp.readFile(path)).equals(await fsp.readFile(join(GUIDE_DIR, SAMPLE_FILE)))).toBe(true)
    const figures = await fsp.readdir(join(GUIDE_DIR, 'figures'))
    expect(figures.length).toBeGreaterThan(0)
    expect((await fsp.readdir(join(work, 'Sample', 'figures'))).sort()).toEqual(figures.sort())
    expect((await fsp.readdir(join(work, 'Sample'))).sort()).toEqual([SAMPLE_FILE, 'figures'].sort())
  })

  it('leaves files that are already there, so a guide the user changed is kept', async () => {
    const work = tmpRoot()
    const path = await copySampleGuide(GUIDE_DIR, work)
    await fsp.writeFile(path, 'My own version.\n')
    await fsp.rm(join(work, 'Sample', 'figures', 'leafworks.png'))
    await copySampleGuide(GUIDE_DIR, work)
    expect(await fsp.readFile(path, 'utf8')).toBe('My own version.\n')
    // A figure that was removed comes back.
    await expect(fsp.access(join(work, 'Sample', 'figures', 'leafworks.png'))).resolves.toBeUndefined()
  })

  it('leaves no temporary files behind', async () => {
    const work = tmpRoot()
    await copySampleGuide(GUIDE_DIR, work)
    const all = [...(await fsp.readdir(join(work, 'Sample'))), ...(await fsp.readdir(join(work, 'Sample', 'figures')))]
    expect(all.filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('is a finished guide in the Guide style, with no issue for preflight to list', async () => {
    const doc = parseTg(await fsp.readFile(join(GUIDE_DIR, SAMPLE_FILE), 'utf8'))
    expect(styleForDoc(doc).id).toBe('guide')
    expect(preflightSource(doc).issues).toEqual([])
  })

  it('says what to do when the sample is missing', async () => {
    await expect(copySampleGuide(join(tmpRoot(), 'nothing'), tmpRoot())).rejects.toThrow(/sample guide.*Reinstall LeafWorks/)
  })
})

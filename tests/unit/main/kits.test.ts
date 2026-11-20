import { promises as fsp } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { listKits, readKitFolder, testKitsDir } from '../../../src/main/kits'
import { tmpRoot } from './tmp'

const FIXTURES = path.join(__dirname, '../../fixtures/kits')

async function put(root: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await fsp.mkdir(path.dirname(path.join(root, rel)), { recursive: true })
    await fsp.writeFile(path.join(root, rel), text)
  }
}

const KIT = (id: string): string =>
  JSON.stringify({
    id,
    unit: { name: 'Unit', short: 'U' },
    types: [{ id: 't', label: 'Thing', group: 'Doctrine', template: 'templates/t.md', parts: [{ id: 'a', question: 'A?', kind: 'line' }] }]
  })
const TEMPLATE = '---\ntitle: {{title}}\n---\n\n{{a}}\n'

describe('reading a kit folder', () => {
  it('reads the markdown and JSON files, with paths relative to the folder written with /', async () => {
    const files = await readKitFolder(path.join(FIXTURES, 'test'))
    expect(Object.keys(files).sort()).toEqual(['examples/Another guide.md', 'examples/Finished guide.md', 'kit.json', 'templates/guide.md', 'templates/memo.md'])
    expect(files['templates/guide.md']).toContain('{{steps}}')
  })

  it('leaves out other files, hidden files and files that are too big', async () => {
    const root = tmpRoot()
    await put(root, { 'kit.json': '{}', 'terms.json': '{}', 'notes.txt': 'x', '.hidden.md': 'x', 'big.md': 'x'.repeat(1024 * 1024 + 1), 'sub/deep/a.md': 'a' })
    expect(Object.keys(await readKitFolder(root)).sort()).toEqual(['kit.json', 'sub/deep/a.md', 'terms.json'])
  })
})

describe('listing the kits', () => {
  it('loads the kits in <resources>/kits', async () => {
    const resources = tmpRoot()
    await put(path.join(resources, 'kits', 'one'), { 'kit.json': KIT('one'), 'templates/t.md': TEMPLATE })
    await put(path.join(resources, 'kits', 'two'), { 'kit.json': KIT('two'), 'templates/t.md': TEMPLATE })
    const r = await listKits(resources)
    expect(r.kits.map((k) => k.id)).toEqual(['one', 'two'])
    expect(r.problems).toEqual([])
  })

  it('gives nothing, and no error, when there is no kits folder', async () => {
    expect(await listKits(tmpRoot())).toEqual({ kits: [], problems: [] })
  })

  it('refuses a broken kit with a message that names the file and the field, and still loads the others', async () => {
    const resources = tmpRoot()
    await put(path.join(resources, 'kits', 'good'), { 'kit.json': KIT('good'), 'templates/t.md': TEMPLATE })
    await put(path.join(resources, 'kits', 'bad'), { 'kit.json': KIT('bad').replace('"line"', '"lines"'), 'templates/t.md': TEMPLATE })
    await put(path.join(resources, 'kits', 'empty'), { 'readme.md': 'no kit.json here' })
    const r = await listKits(resources)
    expect(r.kits.map((k) => k.id)).toEqual(['good'])
    expect(r.problems.map((p) => p.folder)).toEqual(['bad', 'empty'])
    expect(r.problems[0].message).toContain('kit.json, types[0].parts[0].kind')
    expect(r.problems[0].message).toContain('"lines"')
    expect(r.problems[1].message).toContain("kit.json, the file: isn't in the kit folder")
  })

  it('also loads PRESS_KITS_DIR: a folder of kits, or a kit folder itself', async () => {
    const resources = tmpRoot()
    const parent = await listKits(resources, FIXTURES)
    expect(parent.kits.map((k) => k.id)).toEqual(['test'])
    const single = await listKits(resources, path.join(FIXTURES, 'test'))
    expect(single.kits.map((k) => k.id)).toEqual(['test'])
    expect(single.kits[0].types.map((t) => t.id)).toEqual(['guide', 'memo'])
  })

  it('lets the extra folder stand in for a shipped kit with the same id', async () => {
    const resources = tmpRoot()
    await put(path.join(resources, 'kits', 'test'), { 'kit.json': KIT('test'), 'templates/t.md': TEMPLATE })
    const r = await listKits(resources, path.join(FIXTURES, 'test'))
    expect(r.kits).toHaveLength(1)
    expect(r.kits[0].types.map((t) => t.id)).toEqual(['guide', 'memo'])
  })
})

describe('PRESS_KITS_DIR', () => {
  it('is honoured only when PRESS_TEST is 1', () => {
    expect(testKitsDir({ PRESS_KITS_DIR: 'C:\\kits' })).toBeUndefined()
    expect(testKitsDir({ PRESS_TEST: '0', PRESS_KITS_DIR: 'C:\\kits' })).toBeUndefined()
    expect(testKitsDir({ PRESS_TEST: '1' })).toBeUndefined()
    expect(testKitsDir({ PRESS_TEST: '1', PRESS_KITS_DIR: '' })).toBeUndefined()
    expect(testKitsDir({ PRESS_TEST: '1', PRESS_KITS_DIR: FIXTURES })).toBe(path.resolve(FIXTURES))
  })
})

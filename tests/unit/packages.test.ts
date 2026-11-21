// .leafworks packages (docs/spec/files.md, Packages): what the shared helpers decide, and making and importing packages on
// real files: figures inside and outside the document's folder, the sidecar, "Leave out review threads", unsafe
// entries refused, and import that never overwrites.
import { createHash } from 'node:crypto'
import { promises as fsp, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  MAX_ENTRY_BYTES,
  PACKAGE_MANIFEST,
  assetName,
  badEntryName,
  fileReferences,
  isFileReference,
  manifestText,
  numberedFolder,
  parseManifest,
  rewriteReferences,
  sourceText
} from '@shared/packages'
import { parseTg } from '@shared/tg/parse'
import { importPackage, inspectPackage, makePackage, planFolder, unpackPackage, writePackage } from '../../src/main/packages'
import { SidecarStore } from '../../src/main/review'
import { tmpRoot } from './main/tmp'

const ROOT = path.join(__dirname, '../..')
const TG = path.join(ROOT, 'tests/fixtures/tg')
const GUIDE_DIR = path.join(ROOT, 'tests/fixtures/studio-guide')

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex')
const bytesOf = async (p: string): Promise<Buffer> => fsp.readFile(p)
const exists = (p: string): Promise<boolean> => fsp.access(p).then(() => true, () => false)

// ---------------------------------------------------------------- the helpers

describe('names inside a package', () => {
  it('accepts plain relative names', () => {
    for (const ok of ['Guide.md', 'Guide.press.json', 'figures/page-media.png', 'assets/' + 'a'.repeat(64) + '.png', 'figures/', 'Ünïcode/ñ.png', 'a b/c d.png']) {
      expect(badEntryName(ok), ok).toBeNull()
    }
  })

  it('refuses absolute paths, .., backslashes and names Windows would read as something else', () => {
    const bad: [string, RegExp][] = [
      ['', /no name/],
      ['../evil.txt', /leads out/],
      ['figures/../../evil.txt', /leads out/],
      ['/etc/passwd', /absolute/],
      ['C:/Windows/x.dll', /absolute/],
      ['c:evil.txt', /absolute/],
      ['..\\evil.txt', /backslash/],
      ['figures\\a.png', /backslash/],
      ['a//b.png', /empty part/],
      ['./a.png', /plain relative/],
      ['Guide.md:stream', /character Windows/],
      ['a<b>.png', /character Windows/],
      ['trailing.', /dot or a space/],
      ['figures/space ', /dot or a space/],
      ['CON', /device/],
      ['figures/nul.png', /device/],
      ['LPT1.txt', /device/],
      ['bad\u0000.png', /character Windows/]
    ]
    for (const [name, why] of bad) expect(badEntryName(name), JSON.stringify(name)).toMatch(why)
  })
})

describe('the manifest', () => {
  const m = { format: 'press-package' as const, version: 1 as const, document: 'Guide.md', createdAt: '2026-10-18T10:00:00.000Z', createdBy: 'Alex', app: '0.3.0' }

  it('is compact JSON with the spec’s keys in order', () => {
    expect(manifestText(m)).toBe('{"format":"press-package","version":1,"document":"Guide.md","createdAt":"2026-10-18T10:00:00.000Z","createdBy":"Alex","app":"0.3.0"}')
    expect(parseManifest(manifestText(m))).toEqual({ ok: true, manifest: m })
  })

  it('says why a file is not a package in plain words', () => {
    const err = (text: string): string => {
      const r = parseManifest(text)
      if (r.ok) throw new Error('should not parse')
      return r.error
    }
    expect(err('not json')).toBe('This file is not a LeafWorks package.')
    expect(err('[]')).toBe('This file is not a LeafWorks package.')
    expect(err(JSON.stringify({ ...m, format: 'planboard-package' }))).toBe('This file is not a LeafWorks package.')
    expect(err(JSON.stringify({ ...m, version: 2 }))).toMatch(/newer version of LeafWorks/)
    for (const document of ['../Guide.md', 'sub/Guide.md', 'Guide.txt', '', 7]) expect(err(JSON.stringify({ ...m, document })), String(document)).toMatch(/doesn't say which document/)
  })

  it('fills the fields it can live without', () => {
    expect(parseManifest('{"format":"press-package","version":1,"document":"A.md"}')).toEqual({ ok: true, manifest: { ...m, document: 'A.md', createdAt: '', createdBy: '', app: '' } })
  })
})

describe('the files a document refers to', () => {
  const text = [
    '---',
    'title: Refs',
    'cover_logo: logo/mark.png',
    '---',
    '',
    '# Chapter 1 - Refs',
    '',
    '1-1. **One.** Text.',
    '',
    '![Figure 1-1. Inside.](figures/a.png)',
    '',
    '![Figure 1-2. Again.](figures/a.png){width=50}',
    '',
    '![Figure 1-3. Web.](https://example.org/x.png)',
    '',
    '![Figure 1-4. Drive.](C:\\Pictures\\b.png)',
    ''
  ].join('\n')

  it('lists figures once each, then the cover logo, and leaves web addresses out', () => {
    expect(fileReferences(parseTg(text))).toEqual(['figures/a.png', 'C:\\Pictures\\b.png', 'logo/mark.png'])
    expect(isFileReference('https://x.org/a.png')).toBe(false)
    expect(isFileReference('data:image/png;base64,AAAA')).toBe(false)
    expect(isFileReference('C:\\a.png')).toBe(true)
    expect(isFileReference('figures/a.png')).toBe(true)
    expect(isFileReference('')).toBe(false)
  })

  it('rewrites only the path, in figures and the cover logo, and keeps every other character', () => {
    const out = rewriteReferences(parseTg(text), new Map([['figures/a.png', 'img/z.png'], ['C:\\Pictures\\b.png', 'assets/' + 'b'.repeat(64) + '.png'], ['logo/mark.png', 'assets/m.png']]))
    expect(out).toBe(
      text
        .replace(/figures\/a\.png/g, 'img/z.png')
        .replace('C:\\Pictures\\b.png', 'assets/' + 'b'.repeat(64) + '.png')
        .replace('logo/mark.png', 'assets/m.png')
    )
  })

  it('finds the path even when the caption holds the same text', () => {
    const t = '![Figure 1-1. See (a.png) and (a.png).](a.png){width=40}\n'
    expect(rewriteReferences(parseTg(t), new Map([['a.png', 'assets/q.png']]))).toBe('![Figure 1-1. See (a.png) and (a.png).](assets/q.png){width=40}\n')
  })

  it('leaves the front matter alone when its key only looks like the logo', () => {
    const t = '---\ntitle: x\ncover_logo_note: logo/mark.png\n---\n'
    expect(rewriteReferences(parseTg(t), new Map([['logo/mark.png', 'assets/m.png']]))).toBe(t)
  })

  it('puts back every fixture document exactly as it was read (CRLF, BOM, no final newline and all)', () => {
    const files = [...readdirSync(TG).filter((f) => f.endsWith('.md')).map((f) => path.join(TG, f)), path.join(GUIDE_DIR, 'ClipWorks User Guide.md')]
    expect(files.length).toBeGreaterThan(10)
    for (const f of files) {
      const t = readFileSync(f, 'utf8')
      expect(sourceText(parseTg(t)), path.basename(f)).toBe(t)
      expect(rewriteReferences(parseTg(t), new Map()), path.basename(f)).toBe(t)
    }
  })

  it('names assets by hash and keeps a lower-case extension', () => {
    expect(assetName('ab', 'C:\\x\\Photo.PNG')).toBe('assets/ab.png')
    expect(assetName('ab', '/x/noext')).toBe('assets/ab')
    expect(numberedFolder('Guide', 1)).toBe('Guide')
    expect(numberedFolder('v1.2 Guide', 3)).toBe('v1.2 Guide (3)')
  })
})

// ---------------------------------------------------------------- real files

const PNG_A = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const PNG_B = Buffer.concat([PNG_A, Buffer.from('b')])
const PNG_C = Buffer.concat([PNG_A, Buffer.from('c')])
const alice = { id: 'a1', name: 'Alice', color: '#336699', kind: 'person' }

interface Made {
  base: string
  dir: string
  doc: string
  sidecar: string
  outsideRel: string
  outsideAbs: string
  text: string
}

/** A document with a figure beside it, one in a folder above it (written relative), one in another place (written absolute), and a sidecar. */
async function makeDoc(): Promise<Made> {
  const base = path.dirname(tmpRoot())
  const dir = path.join(base, 'Work', 'Guide folder')
  const elsewhere = path.join(base, 'Elsewhere')
  await fsp.mkdir(path.join(dir, 'figures'), { recursive: true })
  await fsp.mkdir(elsewhere, { recursive: true })
  await fsp.writeFile(path.join(dir, 'figures', 'inside.png'), PNG_A)
  await fsp.writeFile(path.join(base, 'Work', 'above.png'), PNG_B)
  const outsideAbs = path.join(elsewhere, 'Far Away.PNG')
  await fsp.writeFile(outsideAbs, PNG_C)
  const outsideRel = '../above.png'
  const text = [
    '---',
    'title: Packed guide',
    '---',
    '',
    '# Chapter 1 - Packed',
    '<!-- header: Packed -->',
    '',
    '1-1. **Body.** The text.',
    '',
    '![Figure 1-1. Inside.](figures/inside.png)',
    '',
    `![Figure 1-2. Above.](${outsideRel}){width=50}`,
    '',
    `![Figure 1-3. Far.](${outsideAbs.replace(/\\/g, '/')})`,
    '',
    '![Figure 1-4. Missing.](figures/gone.png)',
    ''
  ].join('\r\n')
  const doc = path.join(dir, 'Packed guide.md')
  await fsp.writeFile(doc, text)
  const sidecar = path.join(dir, 'Packed guide.press.json')
  const raw = {
    format: 'press-sidecar',
    version: 1,
    threads: [{ id: 't1', anchor: { quote: 'The text', prefix: 'Body. ', suffix: '.' }, comments: [{ id: 'c1', author: alice, text: 'Check this', createdAt: '2026-10-18T10:00:00.000Z', mentions: [] }] }],
    suggestions: [{ id: 's1', author: alice, kind: 'text', anchor: { quote: 'The text', prefix: '', suffix: '' }, markdown: 'A better text', createdAt: '2026-10-18T10:00:00.000Z', status: 'open' }],
    figures: {
      'figures/inside.png': { app: 'planner', board: 'b1', frame: 'f1' },
      [outsideRel]: { app: 'studio', project: 'p1', timecode: '00:00:01:00' }
    },
    alt: { 'figures/inside.png': 'A tiny picture', [outsideRel]: 'Above the folder' },
    export: { style: 'guide' },
    note: 'a field a later version added'
  }
  await fsp.writeFile(sidecar, JSON.stringify(raw, null, 2) + '\n')
  return { base, dir, doc, sidecar, outsideRel, outsideAbs, text }
}

const opts = (m: Made, more: Record<string, unknown> = {}) => ({ docPath: m.doc, createdBy: 'Alex', app: '0.3.0', now: new Date('2026-10-18T10:00:00Z'), ...more })

describe('making a package', () => {
  it('holds the document, its sidecar, the figures inside at their own paths and the ones outside under assets/', async () => {
    const m = await makeDoc()
    const made = await makePackage(opts(m))
    const zip = unzipSync(made.bytes)
    const assetB = `assets/${sha(PNG_B)}.png`
    const assetC = `assets/${sha(PNG_C)}.png`
    expect(Object.keys(zip).sort()).toEqual([PACKAGE_MANIFEST, 'Packed guide.md', 'Packed guide.press.json', 'figures/inside.png', assetB, assetC].sort())
    expect(strFromU8(zip[PACKAGE_MANIFEST])).toBe(manifestText({ format: 'press-package', version: 1, document: 'Packed guide.md', createdAt: '2026-10-18T10:00:00.000Z', createdBy: 'Alex', app: '0.3.0' }))
    expect(Buffer.from(zip['figures/inside.png'])).toEqual(PNG_A)
    expect(Buffer.from(zip[assetB])).toEqual(PNG_B)
    expect(Buffer.from(zip[assetC])).toEqual(PNG_C)
    expect(made).toMatchObject({ document: 'Packed guide.md', files: 6, figures: 3, outside: 2, missing: ['figures/gone.png'], leftOut: { threads: 0, suggestions: 0 } })

    // Only the two paths that left the folder changed; the CRLF line ends and everything else stay.
    expect(strFromU8(zip['Packed guide.md'])).toBe(m.text.replace(m.outsideRel, assetB).replace(m.outsideAbs.replace(/\\/g, '/'), assetC))

    // The sidecar follows the figures to their new paths, and keeps what it does not know.
    const side = JSON.parse(strFromU8(zip['Packed guide.press.json']))
    expect(Object.keys(side.figures)).toEqual(['figures/inside.png', assetB])
    expect(Object.keys(side.alt)).toEqual(['figures/inside.png', assetB])
    expect(side.note).toBe('a field a later version added')
    expect(side.threads).toHaveLength(1)
    expect(side.suggestions).toHaveLength(1)
  })

  it('changes nothing it reads', async () => {
    const m = await makeDoc()
    const before = [m.doc, m.sidecar, path.join(m.dir, 'figures', 'inside.png'), m.outsideAbs].map((p) => readFileSync(p))
    await writePackage(opts(m), path.join(m.base, 'out', 'p.leafworks'))
    expect([m.doc, m.sidecar, path.join(m.dir, 'figures', 'inside.png'), m.outsideAbs].map((p) => readFileSync(p))).toEqual(before)
    expect(readdirSync(m.dir).sort()).toEqual(['Packed guide.md', 'Packed guide.press.json', 'figures'])
  })

  it('keeps the document and the sidecar byte for byte when no figure moves', async () => {
    const dir = path.join(path.dirname(tmpRoot()), 'plain')
    await fsp.mkdir(path.join(dir, 'figures'), { recursive: true })
    await fsp.writeFile(path.join(dir, 'figures', 'a.png'), PNG_A)
    const doc = path.join(dir, 'Plain.md')
    const text = '\uFEFF---\r\ntitle: Plain\r\n---\r\n\r\n![Figure 1-1. A.](figures/a.png)'
    await fsp.writeFile(doc, text)
    const side = '{"format":"press-sidecar","version":1,"threads":[],"suggestions":[],"figures":{"figures/a.png":{"app":"planner","board":"b","frame":"f"}}}'
    await fsp.writeFile(path.join(dir, 'Plain.press.json'), side)
    const zip = unzipSync((await makePackage({ docPath: doc, createdBy: 'x', app: '1' })).bytes)
    expect(Buffer.from(zip['Plain.md'])).toEqual(await bytesOf(doc))
    expect(strFromU8(zip['Plain.press.json'])).toBe(side)
  })

  it('packs the text of the window when it is given, and the file on disk when it is not', async () => {
    const m = await makeDoc()
    const edited = m.text.replace('The text.', 'The edited text.')
    expect(strFromU8(unzipSync((await makePackage(opts(m, { text: edited }))).bytes)['Packed guide.md'])).toContain('The edited text.')
    expect(strFromU8(unzipSync((await makePackage(opts(m))).bytes)['Packed guide.md'])).not.toContain('edited')
  })

  it('writes the file atomically with a .leafworks name, and says so when the name is wrong', async () => {
    const m = await makeDoc()
    const out = path.join(m.base, 'out', 'Packed.leafworks')
    const w = await writePackage(opts(m), out)
    expect(w.path).toBe(out)
    expect(w.bytes).toBe((await bytesOf(out)).length)
    expect(readdirSync(path.dirname(out))).toEqual(['Packed.leafworks'])
    await expect(writePackage(opts(m), path.join(m.base, 'out', 'Packed.zip'))).rejects.toThrow('must end in .leafworks')
    await expect(makePackage({ docPath: path.join(m.dir, 'nope.md'), createdBy: 'x', app: '1' })).rejects.toThrow(/There is no document at/)
  })
})

describe('Leave out review threads', () => {
  it('writes the sidecar without threads and without suggestions, and keeps the rest', async () => {
    const m = await makeDoc()
    const made = await makePackage(opts(m, { leaveOutReview: true }))
    const side = JSON.parse(strFromU8(unzipSync(made.bytes)['Packed guide.press.json']))
    expect(side.threads).toEqual([])
    expect(side.suggestions).toEqual([])
    expect(Object.keys(side.figures)).toHaveLength(2)
    expect(side.export).toEqual({ style: 'guide' })
    expect(made.leftOut).toEqual({ threads: 1, suggestions: 1 })
    // The review the writer keeps is untouched.
    expect(JSON.parse(readFileSync(m.sidecar, 'utf8')).threads).toHaveLength(1)
  })

  it('leaves no sidecar at all when the review was all it held', async () => {
    const m = await makeDoc()
    const only = { format: 'press-sidecar', version: 1, threads: [{ id: 't', anchor: { document: true }, comments: [] }], suggestions: [], figures: {} }
    await fsp.writeFile(m.sidecar, JSON.stringify(only))
    const zip = unzipSync((await makePackage(opts(m, { leaveOutReview: true }))).bytes)
    expect(Object.keys(zip)).not.toContain('Packed guide.press.json')
    // Without the option the same sidecar goes in as it is.
    expect(strFromU8(unzipSync((await makePackage(opts(m))).bytes)['Packed guide.press.json'])).toBe(JSON.stringify(only))
  })

  it('does nothing when there is no sidecar, and warns about one that is not JSON', async () => {
    const m = await makeDoc()
    await fsp.rm(m.sidecar)
    expect((await makePackage(opts(m, { leaveOutReview: true }))).leftOut).toEqual({ threads: 0, suggestions: 0 })
    await fsp.writeFile(m.sidecar, '{ broken')
    const broken = await makePackage(opts(m))
    expect(Object.keys(unzipSync(broken.bytes))).not.toContain('Packed guide.press.json')
    expect(broken.warnings[0]).toMatch(/not valid JSON/)
  })
})

describe('importing a package', () => {
  it('round trip: the document, the sidecar and every figure arrive, and the packaged document opens on its figures', async () => {
    const m = await makeDoc()
    const pkg = path.join(m.base, 'out', 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const target = path.join(m.base, 'Received')
    const got = await importPackage(pkg, target, new SidecarStore())
    expect(got).toMatchObject({ folder: path.join(target, 'Packed guide'), document: path.join(target, 'Packed guide', 'Packed guide.md'), files: 5 })
    const assetB = `assets/${sha(PNG_B)}.png`
    const assetC = `assets/${sha(PNG_C)}.png`
    expect(await bytesOf(path.join(got.folder, 'figures', 'inside.png'))).toEqual(PNG_A)
    expect(await bytesOf(path.join(got.folder, ...assetB.split('/')))).toEqual(PNG_B)
    expect(await bytesOf(path.join(got.folder, ...assetC.split('/')))).toEqual(PNG_C)
    const text = readFileSync(got.document, 'utf8')
    expect(text).toBe(m.text.replace(m.outsideRel, assetB).replace(m.outsideAbs.replace(/\\/g, '/'), assetC))
    expect(JSON.parse(readFileSync(path.join(got.folder, 'Packed guide.press.json'), 'utf8')).threads).toHaveLength(1)
    // Every figure the packaged document names is on disk, except the one that was missing to begin with.
    for (const ref of fileReferences(parseTg(text))) expect(await exists(path.join(got.folder, ...ref.split('/'))), ref).toBe(ref === 'figures/gone.png' ? false : true)
  })

  it('writes the sidecar through the store and keeps what LeafWorks does not read in it', async () => {
    const m = await makeDoc()
    const raw = JSON.parse(readFileSync(m.sidecar, 'utf8'))
    await fsp.writeFile(m.sidecar, JSON.stringify({ ...raw, alt: { 'figures/inside.png': 'A map' }, future: { anything: [1, 2] } }))
    const pkg = path.join(m.base, 'out', 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const changed: string[] = []
    const got = await importPackage(pkg, path.join(m.base, 'Received'), new SidecarStore((p) => changed.push(p)))
    const side = JSON.parse(readFileSync(path.join(got.folder, 'Packed guide.press.json'), 'utf8'))
    expect(side.threads).toHaveLength(1)
    expect(side.suggestions).toHaveLength(1)
    expect(side.alt).toEqual({ 'figures/inside.png': 'A map' })
    expect(side.future).toEqual({ anything: [1, 2] })
    expect(side.export).toEqual({ style: 'guide' })
    expect(changed).toEqual([path.join(got.folder, 'Packed guide.md')])
  })

  it('unpacks a sidecar that is not a JSON object as it is', async () => {
    const m = await makeDoc()
    const pkg = path.join(m.base, 'out', 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const zip = unzipSync(new Uint8Array(readFileSync(pkg)))
    const broken = path.join(m.base, 'out', 'Broken.leafworks')
    await fsp.writeFile(broken, zipSync({ ...zip, 'Packed guide.press.json': strToU8('{ broken') }))
    const got = await importPackage(broken, path.join(m.base, 'Received'), new SidecarStore())
    expect(readFileSync(path.join(got.folder, 'Packed guide.press.json'), 'utf8')).toBe('{ broken')
  })

  it('imports a package with the old .press name, as made before the rename', async () => {
    const m = await makeDoc()
    const pkg = path.join(m.base, 'out', 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const old = path.join(m.base, 'out', 'Old.press')
    await fsp.copyFile(pkg, old)
    const got = await importPackage(old, path.join(m.base, 'Received'), new SidecarStore())
    expect(readFileSync(got.document, 'utf8')).toContain('Packed guide')
  })

  it('a second import of the same package gets a folder of its own, and the first is untouched', async () => {
    const m = await makeDoc()
    const pkg = path.join(m.base, 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const target = path.join(m.base, 'Received')
    const first = await importPackage(pkg, target, new SidecarStore())
    await fsp.writeFile(path.join(first.folder, 'Packed guide.md'), 'EDITED AFTER IMPORT')
    const second = await importPackage(pkg, target, new SidecarStore())
    const third = await importPackage(pkg, target, new SidecarStore())
    expect([first.folder, second.folder, third.folder].map((f) => path.basename(f))).toEqual(['Packed guide', 'Packed guide (2)', 'Packed guide (3)'])
    expect(readFileSync(path.join(first.folder, 'Packed guide.md'), 'utf8')).toBe('EDITED AFTER IMPORT')
    expect(readFileSync(second.document, 'utf8')).toContain('Packed guide')
    expect(await planFolder(target, 'Packed guide')).toBe(path.join(target, 'Packed guide (4)'))
  })

  it('never uses a folder that is there, even an empty one or one that is a file', async () => {
    const m = await makeDoc()
    const pkg = path.join(m.base, 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const target = path.join(m.base, 'Received')
    await fsp.mkdir(path.join(target, 'Packed guide'), { recursive: true })
    await fsp.writeFile(path.join(target, 'Packed guide (2)'), 'a file with the name of the next folder')
    const got = await importPackage(pkg, target, new SidecarStore())
    expect(path.basename(got.folder)).toBe('Packed guide (3)')
    expect(readdirSync(path.join(target, 'Packed guide'))).toEqual([])
    expect(readFileSync(path.join(target, 'Packed guide (2)'), 'utf8')).toBe('a file with the name of the next folder')
  })

  it('makes the target folder when it does not exist, and names the new folder after the title', async () => {
    const m = await makeDoc()
    await fsp.writeFile(m.doc, m.text.replace('title: Packed guide', 'title: Order: 5 <draft>?'))
    const pkg = path.join(m.base, 'T.leafworks')
    await writePackage(opts(m), pkg)
    const got = await importPackage(pkg, path.join(m.base, 'a', 'b', 'c'), new SidecarStore())
    expect(path.basename(got.folder)).toBe('Order 5 draft')
    expect(await exists(got.document)).toBe(true)
  })

  it('leaves nothing behind when it fails half way', async () => {
    const dir = path.dirname(tmpRoot())
    const pkg = path.join(dir, 'Clash.leafworks')
    // "docs" is a file and also the folder of docs/b.txt: the second write can't be made.
    await fsp.writeFile(pkg, zipSync({ [PACKAGE_MANIFEST]: strToU8(manifestText({ format: 'press-package', version: 1, document: 'Clash.md', createdAt: '', createdBy: '', app: '' })), 'Clash.md': strToU8('# Preface\n'), docs: strToU8('a'), 'docs/b.txt': strToU8('b') }))
    const target = path.join(dir, 'Received')
    await expect(importPackage(pkg, target, new SidecarStore())).rejects.toThrow(/Nothing was left behind/)
    expect(readdirSync(target)).toEqual([])
  })

  it('says so when the folder to put it in cannot be made', async () => {
    const m = await makeDoc()
    const pkg = path.join(m.base, 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const inTheWay = path.join(m.base, 'a file')
    await fsp.writeFile(inTheWay, 'x')
    await expect(importPackage(pkg, inTheWay, new SidecarStore())).rejects.toThrow(/LeafWorks couldn't make the folder .*a file.*a file is in the way\. Pick another folder/)
    expect(readFileSync(inTheWay, 'utf8')).toBe('x')
  })

  it('tells what a package holds and where it would go, without unpacking it', async () => {
    const m = await makeDoc()
    const pkg = path.join(m.base, 'Packed.leafworks')
    await writePackage(opts(m), pkg)
    const target = path.join(m.base, 'Received')
    await fsp.mkdir(path.join(target, 'Packed guide'), { recursive: true })
    const info = await inspectPackage(pkg, target)
    expect(info).toMatchObject({ title: 'Packed guide', files: 5, threads: 1, suggestions: 1, folder: path.join(target, 'Packed guide (2)') })
    expect(info.manifest).toMatchObject({ document: 'Packed guide.md', createdBy: 'Alex', app: '0.3.0' })
    expect(info.bytes).toBeGreaterThan(PNG_A.length + PNG_B.length + PNG_C.length)
    expect(readdirSync(target)).toEqual(['Packed guide'])
  })
})

describe('a package that is not safe to unpack', () => {
  const manifest = strToU8(manifestText({ format: 'press-package', version: 1, document: 'Evil.md', createdAt: '', createdBy: '', app: '' }))
  const pack = (extra: Record<string, Uint8Array>): Uint8Array => zipSync({ [PACKAGE_MANIFEST]: manifest, 'Evil.md': strToU8('# Preface\n'), ...extra })

  it('refuses a name that leaves the folder, before it writes anything', async () => {
    const dir = path.dirname(tmpRoot())
    const target = path.join(dir, 'Received')
    for (const name of ['../evil.txt', 'figures/../../evil.txt', '/evil.txt', 'C:/evil.txt', '..\\evil.txt', 'a/../../evil.txt']) {
      const pkg = path.join(dir, 'evil.leafworks')
      await fsp.writeFile(pkg, pack({ [name]: strToU8('x') }))
      await expect(importPackage(pkg, target, new SidecarStore()), name).rejects.toThrow(/can't be unpacked/)
      expect(await exists(target), name).toBe(false)
      expect(await exists(path.join(dir, 'evil.txt')), name).toBe(false)
      expect(await exists(path.join(path.dirname(dir), 'evil.txt')), name).toBe(false)
    }
  })

  it('names the entry and what is wrong with it', () => {
    expect(() => unpackPackage(pack({ '../x.txt': strToU8('x') }))).toThrow('it holds a file named "../x.txt" and its name leads out of the folder')
    expect(() => unpackPackage(pack({ 'dir/../x.txt': strToU8('x') }))).toThrow(/leads out of the folder/)
  })

  it('refuses an entry over 200 MB without inflating it', () => {
    const bytes = pack({ 'big.bin': strToU8('small') })
    // Raise the size the central directory declares for big.bin to 201 MB.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    let at = -1
    for (let i = 0; i + 46 < bytes.length; i++) {
      if (view.getUint32(i, true) !== 0x02014b50) continue
      const len = view.getUint16(i + 28, true)
      if (strFromU8(bytes.subarray(i + 46, i + 46 + len)) === 'big.bin') at = i
    }
    expect(at).toBeGreaterThan(0)
    view.setUint32(at + 24, MAX_ENTRY_BYTES + 1024 * 1024, true)
    expect(() => unpackPackage(bytes)).toThrow(/big\.bin is 201 MB, more than the 200 MB/)
  })

  it('refuses two names that differ only by letter case, and a file that is not a package', () => {
    expect(() => unpackPackage(pack({ 'figures/A.png': strToU8('1'), 'figures/a.png': strToU8('2') }))).toThrow(/twice/)
    expect(() => unpackPackage(strToU8('this is not a zip'))).toThrow('This file is not a LeafWorks package, or it is damaged.')
    expect(() => unpackPackage(zipSync({ 'Evil.md': strToU8('x') }))).toThrow('This file is not a LeafWorks package.')
    expect(() => unpackPackage(zipSync({ [PACKAGE_MANIFEST]: manifest }))).toThrow('says it holds Evil.md')
    const newer = strToU8(manifestText({ format: 'press-package', version: 2 as 1, document: 'Evil.md', createdAt: '', createdBy: '', app: '' }))
    expect(() => unpackPackage(zipSync({ [PACKAGE_MANIFEST]: newer, 'Evil.md': strToU8('x') }))).toThrow(/newer version/)
  })

  it('ignores folder entries and unpacks the files beside them', () => {
    const u = unpackPackage(pack({ 'figures/': new Uint8Array(0), 'figures/a.png': PNG_A }))
    expect([...u.files.keys()].sort()).toEqual(['Evil.md', 'figures/a.png'])
  })
})

describe('the user guide fixture', () => {
  it('packs and unpacks with the document and all eight figures byte for byte', async () => {
    const dir = path.join(path.dirname(tmpRoot()), 'guide')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.cp(path.join(GUIDE_DIR, 'figures'), path.join(dir, 'figures'), { recursive: true })
    await fsp.copyFile(path.join(GUIDE_DIR, 'ClipWorks User Guide.md'), path.join(dir, 'ClipWorks User Guide.md'))
    const doc = path.join(dir, 'ClipWorks User Guide.md')
    const pkg = path.join(dir, '..', 'Guide.leafworks')
    const w = await writePackage({ docPath: doc, createdBy: 'Alex', app: '0.3.0' }, pkg)
    expect(w).toMatchObject({ figures: 8, outside: 0, missing: [], files: 10 })
    const got = await importPackage(pkg, path.join(dir, '..', 'Elsewhere'), new SidecarStore())
    expect(sha(await bytesOf(got.document))).toBe(sha(await bytesOf(doc)))
    const figures = readdirSync(path.join(dir, 'figures'))
    expect(figures).toHaveLength(8)
    for (const f of figures) expect(sha(await bytesOf(path.join(got.folder, 'figures', f))), f).toBe(sha(await bytesOf(path.join(dir, 'figures', f))))
    // Nothing else came along: the PDF and the tools folder of the fixture are not referenced.
    expect(readdirSync(got.folder).sort()).toEqual(['ClipWorks User Guide.md', 'figures'])
  })
})

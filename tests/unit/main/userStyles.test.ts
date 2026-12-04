import { promises as fsp } from 'fs'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { getUserStyles, PAPER_STYLE, setUserStyles, styleForDoc, TRAINING_GUIDE_STYLE } from '@shared/styles/manifest'
import { parseTg } from '@shared/tg/parse'
import { thumbInput } from '../../../src/main/render/thumbInput'
import { duplicateStyle, loadUserStyles, readUserStyles, renameStyleSelectors, styleDir, userStylesDir } from '../../../src/main/userStyles'
import { tmpRoot } from './tmp'

const RESOURCES = path.join(__dirname, '../../../resources')

/** A style folder in `userData`'s styles folder with these files (`style.json` given as an object is written as JSON). */
async function styleFolder(userData: string, folder: string, files: Record<string, string | object>): Promise<string> {
  const dir = path.join(userStylesDir(userData), folder)
  await fsp.mkdir(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) {
    await fsp.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await fsp.writeFile(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return dir
}

const manifest = (id: string, more: object = {}) => ({ format: 'press-style', version: 1, id, name: id.toUpperCase(), ...more })

afterEach(() => setUserStyles([]))

describe('reading the user styles folder', () => {
  it('is %APPDATA%\\LeafWorks\\styles, and a style\'s files are there unless the style is built in', () => {
    expect(userStylesDir('C:\\U\\LeafWorks')).toBe(path.join('C:\\U\\LeafWorks', 'styles'))
    expect(styleDir('act-paper', 'C:\\R', 'C:\\U')).toBe(path.join('C:\\U', 'styles', 'act-paper'))
    expect(styleDir('paper', 'C:\\R', 'C:\\U')).toBe(path.join('C:\\R', 'styles', 'paper'))
  })

  it('finds nothing, and no problem, when there is no folder yet', async () => {
    const userData = tmpRoot()
    expect(await readUserStyles(userData)).toEqual({ user: [], problems: [], folder: userStylesDir(userData) })
  })

  it('uses a folder with a press-style style.json named for its id and a print.css, filling what it leaves out from Paper', async () => {
    const userData = tmpRoot()
    const dir = await styleFolder(userData, 'act-paper', {
      'style.json': manifest('act-paper', { name: 'ACT Paper', page: { size: 'letter', margin: { top: 54, right: 54, bottom: 54, left: 54 } } }),
      'print.css': '@page { margin: 54pt; }'
    })
    const r = await readUserStyles(userData)
    expect(r.problems).toEqual([])
    expect(r.user).toHaveLength(1)
    expect(r.user[0].dir).toBe(dir)
    const s = r.user[0].style
    expect(s).toMatchObject({ id: 'act-paper', name: 'ACT Paper', page: { size: 'letter', margin: { top: 54, right: 54, bottom: 54, left: 54 } } })
    expect(s.structure).toEqual(PAPER_STYLE.structure)
    expect(s.footer).toEqual(PAPER_STYLE.footer)
    expect(s.words).toEqual(PAPER_STYLE.words)
  })

  it('reads a style.json saved with a byte-order mark', async () => {
    const userData = tmpRoot()
    await styleFolder(userData, 'bom', { 'style.json': `\uFEFF${JSON.stringify(manifest('bom'))}`, 'print.css': '' })
    expect((await readUserStyles(userData)).user.map((e) => e.style.id)).toEqual(['bom'])
  })

  it('leaves out each folder that is not a usable style, and says why', async () => {
    const userData = tmpRoot()
    await styleFolder(userData, 'no-json', { 'print.css': '' })
    await styleFolder(userData, 'bad-json', { 'style.json': '{ nope', 'print.css': '' })
    await styleFolder(userData, 'not-a-style', { 'style.json': { id: 'not-a-style' }, 'print.css': '' })
    await styleFolder(userData, 'future', { 'style.json': manifest('future', { version: 2 }), 'print.css': '' })
    await styleFolder(userData, 'renamed', { 'style.json': manifest('other-id'), 'print.css': '' })
    await styleFolder(userData, 'paper', { 'style.json': manifest('paper'), 'print.css': '' })
    await styleFolder(userData, 'Bad_Id', { 'style.json': manifest('Bad_Id'), 'print.css': '' })
    await styleFolder(userData, 'no-print', { 'style.json': manifest('no-print'), 'screen.css': '' })
    const r = await readUserStyles(userData)
    expect(r.user).toEqual([])
    const why = Object.fromEntries(r.problems.map((p) => [p.folder, p.message]))
    expect(why['no-json']).toMatch(/no style\.json/)
    expect(why['bad-json']).toMatch(/not valid JSON/)
    expect(why['not-a-style']).toMatch(/"format" must be "press-style"/)
    expect(why['future']).toMatch(/version 2/)
    expect(why['renamed']).toMatch(/must be the folder's name/)
    expect(why['paper']).toMatch(/built-in style's id/)
    expect(why['Bad_Id']).toMatch(/2 to 40 of a-z/)
    expect(why['no-print']).toMatch(/no print\.css/)
  })

  it('uses a style whose style.json has bad fields, and lists what was replaced', async () => {
    const userData = tmpRoot()
    await styleFolder(userData, 'odd', { 'style.json': manifest('odd', { words: { public: [{ pattern: '(' }] } }), 'print.css': '' })
    const r = await readUserStyles(userData)
    expect(r.user.map((e) => e.style.id)).toEqual(['odd'])
    expect(r.problems).toEqual([{ folder: 'odd', message: expect.stringMatching(/^style\.json: words\.public\[0\] is not a valid regular expression/) }])
  })

  it('lists the styles by name', async () => {
    const userData = tmpRoot()
    await styleFolder(userData, 'b-style', { 'style.json': manifest('b-style', { name: 'Alpha' }), 'print.css': '' })
    await styleFolder(userData, 'a-style', { 'style.json': manifest('a-style', { name: 'Bravo' }), 'print.css': '' })
    expect((await readUserStyles(userData)).user.map((e) => e.style.name)).toEqual(['Alpha', 'Bravo'])
  })

  it('loading makes them the styles documents can name', async () => {
    const userData = tmpRoot()
    await styleFolder(userData, 'act-paper', { 'style.json': manifest('act-paper'), 'print.css': '' })
    await loadUserStyles(userData)
    expect(getUserStyles().map((s) => s.id)).toEqual(['act-paper'])
    expect(styleForDoc(parseTg('---\ntitle: T\nstyle: act-paper\n---\n')).id).toBe('act-paper')
  })
})

describe('the thumbnail of a document in a user style', () => {
  it('is drawn with that style\'s print.css from the user styles folder', async () => {
    const userData = tmpRoot()
    await styleFolder(userData, 'act-paper', { 'style.json': manifest('act-paper'), 'print.css': '/* act */' })
    await loadUserStyles(userData)
    const input = await thumbInput('---\ntitle: T\nstyle: act-paper\n---\n\nBody.\n', null, RESOURCES, userData)
    expect(input.styleId).toBe('act-paper')
    expect(input.html).toContain('<article class="doc" data-style="act-paper"')
    expect(input.sheets[0]).toEqual({ url: 'press-res://styles/act-paper/print.css', text: '/* act */' })
  })
})

describe('Duplicate', () => {
  it('moves a style\'s own selectors to the new id and nothing else', () => {
    const css = ".doc-surface[data-style='paper'] a {} [data-style=\"paper\"] {} [data-style=paper] {} [data-style='paper-x'] {} .paper {}"
    expect(renameStyleSelectors(css, 'paper', 'paper-copy')).toBe(
      ".doc-surface[data-style='paper-copy'] a {} [data-style=\"paper-copy\"] {} [data-style=paper-copy] {} [data-style='paper-x'] {} .paper {}"
    )
  })

  it('copies a built-in style into the user folder as "<id>-copy", with a manifest, its print.css and a renamed screen.css', async () => {
    const userData = tmpRoot()
    const copy = await duplicateStyle('paper', RESOURCES, userData)
    expect(copy).toMatchObject({ id: 'paper-copy', name: 'Paper copy', page: PAPER_STYLE.page, structure: PAPER_STYLE.structure })
    const dir = path.join(userStylesDir(userData), 'paper-copy')
    expect(JSON.parse(await fsp.readFile(path.join(dir, 'style.json'), 'utf8'))).toEqual({ ...PAPER_STYLE, id: 'paper-copy', name: 'Paper copy' })
    expect(await fsp.readFile(path.join(dir, 'print.css'), 'utf8')).toBe(await fsp.readFile(path.join(RESOURCES, 'styles', 'paper', 'print.css'), 'utf8'))
    const screen = await fsp.readFile(path.join(dir, 'screen.css'), 'utf8')
    expect(screen).toContain("[data-style='paper-copy']")
    expect(screen).not.toContain("[data-style='paper']")
    expect(getUserStyles().map((s) => s.id)).toEqual(['paper-copy'])
  })

  it('numbers a second copy, keeps a publication style\'s publication, and copies a user style\'s fonts', async () => {
    const userData = tmpRoot()
    await duplicateStyle('paper', RESOURCES, userData)
    expect((await duplicateStyle('paper', RESOURCES, userData)).id).toBe('paper-copy-2')
    expect((await duplicateStyle('training-guide', RESOURCES, userData)).publication).toBe(TRAINING_GUIDE_STYLE.publication)
    await styleFolder(userData, 'mine', { 'style.json': manifest('mine'), 'print.css': '', 'fonts/A.ttf': 'font' })
    await loadUserStyles(userData)
    const copy = await duplicateStyle('mine', RESOURCES, userData)
    expect(copy).toMatchObject({ id: 'mine-copy', name: 'MINE copy' })
    expect(await fsp.readFile(path.join(userStylesDir(userData), 'mine-copy', 'fonts', 'A.ttf'), 'utf8')).toBe('font')
  })

  it('refuses a style nobody has, and leaves nothing behind', async () => {
    const userData = tmpRoot()
    await expect(duplicateStyle('nope', RESOURCES, userData)).rejects.toThrow(/no style "nope"/)
    await expect(fsp.readdir(userStylesDir(userData)).catch(() => [])).resolves.toEqual([])
  })
})

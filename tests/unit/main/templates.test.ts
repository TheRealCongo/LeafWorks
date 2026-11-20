import { promises as fsp } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { BUILTIN_TEMPLATES, templateInfo } from '@shared/templates'
import { copyTemplateFiles, listTemplates, readTemplate, saveUserTemplate, templateId, THUMB_WIDTH, userTemplatesDir } from '../../../src/main/templates'
import { tmpRoot } from './tmp'

const RESOURCES = path.join(__dirname, '../../../resources')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const fakeRender = async (): Promise<Buffer> => PNG

async function docWithFigures(figures: string[]): Promise<string> {
  const dir = tmpRoot()
  const md = path.join(dir, 'Memo.md')
  await fsp.writeFile(md, `---\ntitle: Weekly\ndate: 1 May 2026\nauthor: Me\n---\n\n## Weekly\n\n${figures.map((f) => `![Caption](${f})\n`).join('\n')}\nBody.\n`)
  for (const f of figures) {
    if (/^figures\//.test(f)) {
      await fsp.mkdir(path.dirname(path.join(dir, f)), { recursive: true })
      await fsp.writeFile(path.join(dir, f), PNG)
    }
  }
  return md
}

describe('the built-in templates on disk', () => {
  it('are listed in the Library order, each with its name, description and style', async () => {
    const list = await listTemplates(RESOURCES, tmpRoot())
    expect(list.map((t) => t.id)).toEqual([...BUILTIN_TEMPLATES])
    expect(list.map((t) => t.name)).toEqual(['Guide', 'SOP', 'OPORD', 'Minutes', 'Memo', 'Mod readme'])
    expect(list.map((t) => t.style)).toEqual(['Guide', 'Guide', 'OPORD', 'Paper', 'Paper', 'Paper'])
    for (const t of list) {
      expect(t.kind).toBe('builtin')
      expect(t.description.length).toBeGreaterThan(10)
      expect(t.hasFiles).toBe(false)
    }
  })

  it('each has a small thumbnail of its first page: a PNG that npm run templates drew', async () => {
    for (const id of BUILTIN_TEMPLATES) {
      const png = await fsp.readFile(path.join(RESOURCES, 'templates', `${id}.png`))
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
      expect(png.readUInt32BE(16)).toBe(THUMB_WIDTH) // the width in the IHDR chunk
      expect(png.readUInt32BE(20)).toBeGreaterThan(THUMB_WIDTH) // a portrait page
      expect(png.length).toBeLessThan(90 * 1024)
      expect(png.length).toBeGreaterThan(5 * 1024)
    }
    for (const t of await listTemplates(RESOURCES, tmpRoot())) expect(t.thumb).toMatch(/^data:image\/png;base64,/)
  })

  it('can be read by kind and id, and a made-up id is refused', async () => {
    expect(templateInfo(await readTemplate(RESOURCES, tmpRoot(), 'builtin', 'memo'))?.name).toBe('Memo')
    await expect(readTemplate(RESOURCES, tmpRoot(), 'builtin', '../package')).rejects.toThrow(/isn't valid/)
    await expect(readTemplate(RESOURCES, tmpRoot(), 'user', 'nothing')).rejects.toThrow(/isn't there any more/)
  })
})

describe('Save as template', () => {
  it('writes the template with its key and placeholders, the thumbnail, and the figures beside it', async () => {
    const userData = tmpRoot()
    const md = await docWithFigures(['figures/logo.png', 'figures/deep/map.png'])
    const text = await fsp.readFile(md, 'utf8')
    const r = await saveUserTemplate(userData, { name: 'Team memo', description: 'For the team', text, docPath: md, author: 'Me' }, fakeRender)
    expect(r).toEqual({ ok: true, id: 'Team memo', figures: 2 })
    const dir = userTemplatesDir(userData)
    const saved = await fsp.readFile(path.join(dir, 'Team memo.md'), 'utf8')
    expect(saved.split('\n').slice(0, 6)).toEqual(['---', 'title: {{title}}', 'date: {{date}}', 'author: {{author}}', 'template: Team memo | For the team', '---'])
    expect(saved).toContain('![Caption](figures/logo.png)')
    expect((await fsp.readFile(path.join(dir, 'Team memo.png'))).equals(PNG)).toBe(true)
    expect((await fsp.readFile(path.join(dir, 'Team memo', 'figures', 'deep', 'map.png'))).equals(PNG)).toBe(true)
    // The source document is untouched.
    expect(await fsp.readFile(md, 'utf8')).toBe(text)

    const [entry] = await listTemplates(RESOURCES, userData).then((l) => l.filter((t) => t.kind === 'user'))
    expect(entry).toMatchObject({ id: 'Team memo', name: 'Team memo', description: 'For the team', style: 'Paper', hasFiles: true })
    expect(entry.thumb).toMatch(/^data:image\/png;base64,/)
  })

  it('keeps an existing template unless it is told to replace it, and replaces its figures along with it', async () => {
    const userData = tmpRoot()
    const md = await docWithFigures(['figures/a.png'])
    const text = await fsp.readFile(md, 'utf8')
    await saveUserTemplate(userData, { name: 'Memo two', description: 'one', text, docPath: md }, fakeRender)
    const again = await saveUserTemplate(userData, { name: 'Memo two', description: 'two', text, docPath: md }, fakeRender)
    expect(again).toEqual({ ok: false, exists: true, id: 'Memo two' })
    expect(await fsp.readFile(path.join(userTemplatesDir(userData), 'Memo two.md'), 'utf8')).toContain('| one')

    const noFigure = text.replace(/!\[Caption\]\(figures\/a\.png\)\n/, '')
    const replaced = await saveUserTemplate(userData, { name: 'Memo two', description: 'two', text: noFigure, docPath: md, replace: true }, fakeRender)
    expect(replaced).toEqual({ ok: true, id: 'Memo two', figures: 0 })
    expect(await fsp.readFile(path.join(userTemplatesDir(userData), 'Memo two.md'), 'utf8')).toContain('| two')
    await expect(fsp.stat(path.join(userTemplatesDir(userData), 'Memo two'))).rejects.toThrow()
  })

  it('copies only figures inside the document folder, never a path that climbs out or names a drive', async () => {
    const userData = tmpRoot()
    const md = await docWithFigures(['figures/ok.png', '../outside.png', 'C:/Windows/logo.png', '/etc/x.png'])
    await fsp.writeFile(path.join(path.dirname(md), '..', 'outside.png'), PNG)
    const r = await saveUserTemplate(userData, { name: 'Safe', description: '', text: await fsp.readFile(md, 'utf8'), docPath: md }, fakeRender)
    expect(r).toMatchObject({ ok: true, figures: 1 })
    const dir = path.join(userTemplatesDir(userData), 'Safe')
    expect(await fsp.readdir(dir)).toEqual(['figures'])
    await expect(fsp.stat(path.join(userTemplatesDir(userData), 'outside.png'))).rejects.toThrow()
  })

  it('works for a document that was never saved, and without a thumbnail when drawing fails', async () => {
    const userData = tmpRoot()
    const r = await saveUserTemplate(userData, { name: 'Fresh', description: 'x', text: '## Hello\n\nText.\n', docPath: null }, async () => {
      throw new Error('no render window')
    })
    expect(r).toEqual({ ok: true, id: 'Fresh', figures: 0 })
    const [entry] = (await listTemplates(RESOURCES, userData)).filter((t) => t.kind === 'user')
    expect(entry).toMatchObject({ name: 'Fresh', thumb: null, hasFiles: false })
    expect(templateInfo(await fsp.readFile(path.join(userTemplatesDir(userData), 'Fresh.md'), 'utf8'))).toEqual({ name: 'Fresh', description: 'x' })
  })

  it('needs a name, and makes the file name safe for Windows', async () => {
    await expect(saveUserTemplate(tmpRoot(), { name: '  ', description: '', text: 'x', docPath: null }, fakeRender)).rejects.toThrow(/needs a name/)
    expect(templateId('Ops: "Plan" / 2?')).toBe('Ops Plan 2')
    expect(templateId('CON')).toBe('_CON')
    expect(templateId('...')).toBe('Template')
  })

  it('ignores a .md file in the templates folder that does not declare itself a template', async () => {
    const userData = tmpRoot()
    await fsp.mkdir(userTemplatesDir(userData), { recursive: true })
    await fsp.writeFile(path.join(userTemplatesDir(userData), 'notes.md'), '# Notes\n')
    expect((await listTemplates(RESOURCES, userData)).filter((t) => t.kind === 'user')).toEqual([])
  })
})

describe('the figures of a template follow the document made from it', () => {
  it('are copied beside it when it gets a folder, and never replace a file that is there', async () => {
    const userData = tmpRoot()
    const md = await docWithFigures(['figures/logo.png', 'figures/other.png'])
    await saveUserTemplate(userData, { name: 'With figures', description: '', text: await fsp.readFile(md, 'utf8'), docPath: md }, fakeRender)
    const target = path.join(tmpRoot(), 'New.md')
    await fsp.mkdir(path.join(path.dirname(target), 'figures'), { recursive: true })
    await fsp.writeFile(path.join(path.dirname(target), 'figures', 'logo.png'), Buffer.from('mine'))
    expect(await copyTemplateFiles(userData, 'With figures', target)).toBe(1)
    expect((await fsp.readFile(path.join(path.dirname(target), 'figures', 'other.png'))).equals(PNG)).toBe(true)
    expect((await fsp.readFile(path.join(path.dirname(target), 'figures', 'logo.png'))).toString()).toBe('mine')
    expect(await copyTemplateFiles(userData, 'No such template', target)).toBe(0)
    expect(await copyTemplateFiles(userData, '../escape', target)).toBe(0)
  })
})

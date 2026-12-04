import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import {
  SAVE_FILTERS,
  saveFilters,
  addToRecent,
  baseName,
  fileExists,
  fsError,
  importFigure,
  isInside,
  numberedName,
  openFilters,
  readDocument,
  recentKey,
  trimRecent,
  requirePath,
  saveDocument
} from '../../../src/main/files'
import type { Recent } from '../../../src/main/files'
import { tmpRoot } from './tmp'

const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: low-level text, at some/stack.js:1`), { code })

describe('the open and save dialogs’ filters', () => {
  it('offers Markdown, Word, PDF, or all of them with All files', () => {
    expect(openFilters('doc')).toEqual([{ name: 'Markdown', extensions: ['md'] }, { name: 'Word document', extensions: ['docx'] }])
    expect(openFilters('pdf')).toEqual([{ name: 'PDF', extensions: ['pdf'] }])
    expect(openFilters('image')[0].extensions).toEqual(['png', 'jpg', 'jpeg', 'gif', 'bmp'])
    const any = openFilters('any')
    expect(any[0].extensions).toEqual(['md', 'docx', 'pdf'])
    expect(any.map((f) => f.name)).toEqual(['Documents and PDFs', 'Markdown', 'Word document', 'PDF', 'All files'])
    expect(any.at(-1)?.extensions).toEqual(['*'])
    expect(SAVE_FILTERS).toEqual([{ name: 'Markdown', extensions: ['md'] }])
    // Save as offers the file's own type: a Word document's is .docx.
    expect(saveFilters('C:\\Docs\\Plan.docx')).toEqual([{ name: 'Word document', extensions: ['docx'] }])
    expect(saveFilters('Untitled.md')).toEqual(SAVE_FILTERS)
  })
})

describe('error texts', () => {
  it('say what happened and what to do, with no codes or stack', () => {
    expect(fsError(errno('ENOENT'), 'open', 'C:\\Docs\\Guide.md').message).toBe(
      "Couldn't open Guide.md: the file doesn't exist. Check the path or open another file."
    )
    const all: Error[] = []
    for (const action of ['open', 'save', 'figure'] as const) {
      for (const code of ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EBUSY', 'EISDIR', 'ENOSPC', 'EROFS', 'EMFILE', '']) {
        all.push(fsError(errno(code), action, '/home/me/Guide.md'))
      }
    }
    for (const e of all) {
      expect(e.message).toMatch(/^Couldn't (open|save|add) .*: .*\.$/)
      expect(e.message).not.toMatch(/[A-Z]{4,}|stack|\.js|\bat \w/)
      expect(e.message).toContain('Guide.md')
    }
    expect(new Set(all.map((e) => e.message)).size).toBeGreaterThan(14)
  })

  it('names the file by its last part, whichever separator the path uses', () => {
    expect(baseName('C:\\Users\\Me\\Docs\\Guide.md')).toBe('Guide.md')
    expect(baseName('/home/me/Guide.md')).toBe('Guide.md')
    expect(baseName('Guide.md')).toBe('Guide.md')
  })

  it('refuses a path that is not a full path, with the next step', () => {
    for (const bad of ['Guide.md', '..\\Guide.md', '', 5, null, undefined]) {
      expect(() => requirePath(bad), String(bad)).toThrow("isn't a full path")
    }
    expect(requirePath(path.resolve('x.md'))).toBe(path.resolve('x.md'))
  })
})

describe('read', () => {
  it('returns the text exactly: BOM as U+FEFF, CRLF and mixed endings, no final newline', async () => {
    const file = path.join(tmpRoot(), 'Guide.md')
    const text = '\uFEFF---\r\ntitle: Ünï\r\n---\r\n\r\nOne.\nTwo.\r\nThree'
    writeFileSync(file, text, 'utf8')
    const r = await readDocument(file)
    expect(r.path).toBe(file)
    expect(r.text === text).toBe(true)
    expect(r.text.charCodeAt(0)).toBe(0xfeff)
    expect(r.mtimeMs).toBeGreaterThan(0)
    expect(Math.abs(r.mtimeMs - Date.now())).toBeLessThan(60_000)
  })

  it('says the file does not exist, in plain words', async () => {
    const file = path.join(tmpRoot(), 'Guide.md')
    await expect(readDocument(file)).rejects.toThrow("Couldn't open Guide.md: the file doesn't exist. Check the path or open another file.")
  })

  it('says so for a folder', async () => {
    const dir = path.join(tmpRoot(), 'Folder.md')
    mkdirSync(dir)
    const e = await readDocument(dir).catch((x: Error) => x)
    expect((e as Error).message).toMatch(/^Couldn't open Folder\.md: /)
    expect((e as Error).message).toMatch(/folder|allowed/)
  })

  it('refuses a relative path before touching the disk', async () => {
    await expect(readDocument('Guide.md')).rejects.toThrow("isn't a full path")
  })
})

describe('save', () => {
  it('writes the text byte for byte with BOM and CRLF, and returns the modified time', async () => {
    const root = tmpRoot()
    const file = path.join(root, 'Guide.md')
    const text = '\uFEFF# One\r\n\r\nÜ ✓\r\n'
    const r = await saveDocument(file, text)
    expect(readFileSync(file).equals(Buffer.from(text, 'utf8'))).toBe(true)
    expect(readFileSync(file).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true)
    expect(r.mtimeMs).toBeGreaterThan(0)
    expect(Math.abs(r.mtimeMs - Date.now())).toBeLessThan(60_000)
    expect(readdirSync(root)).toEqual(['Guide.md'])
  })

  it('replaces an existing file whole', async () => {
    const file = path.join(tmpRoot(), 'Guide.md')
    writeFileSync(file, 'old text that is longer than the new one\n')
    await saveDocument(file, 'new\n')
    expect(readFileSync(file, 'utf8')).toBe('new\n')
  })

  it('says why in plain words when it cannot save', async () => {
    const root = tmpRoot()
    const blocker = path.join(root, 'file.txt')
    writeFileSync(blocker, 'x')
    await expect(saveDocument(path.join(blocker, 'Guide.md'), 'x')).rejects.toThrow(/^Couldn't save Guide\.md: .*Save as\.$/)
    await expect(saveDocument('Guide.md', 'x')).rejects.toThrow("isn't a full path")
    await expect(saveDocument(path.join(root, 'a.md'), undefined as unknown as string)).rejects.toThrow("Couldn't save: there was no text")
    expect(existsSync(path.join(root, 'a.md'))).toBe(false)
  })

  it('exists is true for files and false for anything else', async () => {
    const root = tmpRoot()
    writeFileSync(path.join(root, 'a.md'), 'x')
    expect(await fileExists(path.join(root, 'a.md'))).toBe(true)
    expect(await fileExists(path.join(root, 'b.md'))).toBe(false)
    expect(await fileExists('a.md')).toBe(false)
  })
})

describe('recent list', () => {
  const at = (n: number): string => new Date(Date.UTC(2026, 9, 15, 18, 0, n)).toISOString()
  const item = (p: string, n: number, kind: 'doc' | 'pdf' = 'doc'): Recent[number] => ({ path: p, kind, openedAt: at(n) })

  it('puts the newest first', () => {
    const r = addToRecent([item('C:\\a.md', 1)], 'C:\\b.pdf', 'pdf', at(2), true)
    expect(r).toEqual([item('C:\\b.pdf', 2, 'pdf'), item('C:\\a.md', 1)])
  })

  it('moves a file opened again to the top, once, ignoring case and slash style on Windows', () => {
    const list = [item('C:\\Docs\\Guide.md', 1), item('C:\\Docs\\Other.md', 2)]
    for (const again of ['c:\\docs\\GUIDE.md', 'C:/Docs/Guide.md', 'C:\\Docs\\.\\Guide.md', 'C:\\Docs\\x\\..\\Guide.md']) {
      const r = addToRecent(list, again, 'doc', at(9), true)
      expect(r.map((x) => x.path), again).toEqual([again, 'C:\\Docs\\Other.md'])
      expect(r[0].openedAt).toBe(at(9))
    }
  })

  it('keeps paths that differ in case apart where case matters', () => {
    const r = addToRecent([item('/home/me/Guide.md', 1)], '/home/me/guide.md', 'doc', at(2), false)
    expect(r.map((x) => x.path)).toEqual(['/home/me/guide.md', '/home/me/Guide.md'])
    expect(recentKey('C:\\A\\B.md', true)).toBe('c:\\a\\b.md')
    expect(recentKey('/a/./b/../C.md', false)).toBe('/a/C.md')
  })

  it('keeps at most 30', () => {
    let list: Recent = []
    for (let i = 0; i < 40; i++) list = addToRecent(list, `C:\\Docs\\Doc ${i}.md`, 'doc', at(i), true)
    expect(list).toHaveLength(30)
    expect(list[0].path).toBe('C:\\Docs\\Doc 39.md')
    expect(list[29].path).toBe('C:\\Docs\\Doc 10.md')
    expect(addToRecent(list, 'C:\\Docs\\Doc 10.md', 'doc', at(50), true)).toHaveLength(30)
  })

  it('keeps a pin when the file is opened again, and drops unpinned files first when the list is full', () => {
    const pinned = { ...item('C:\\Docs\\Keep.md', 1), pinned: true }
    let list: Recent = [pinned]
    for (let i = 0; i < 40; i++) list = addToRecent(list, `C:\\Docs\\Doc ${i}.md`, 'doc', at(i + 2), true)
    expect(list).toHaveLength(30)
    expect(list.some((r) => r.path === 'C:\\Docs\\Keep.md' && r.pinned)).toBe(true)
    const again = addToRecent(list, 'c:\\docs\\KEEP.md', 'doc', at(99), true)
    expect(again[0]).toEqual({ path: 'c:\\docs\\KEEP.md', kind: 'doc', openedAt: at(99), pinned: true })
    expect(again).toHaveLength(30)
  })

  it('trims only pinned entries once every one is pinned', () => {
    const all: Recent = Array.from({ length: 32 }, (_, i) => ({ ...item(`C:\\Docs\\${i}.md`, i), pinned: true }))
    expect(trimRecent(all)).toHaveLength(30)
    expect(trimRecent(all)[0].path).toBe('C:\\Docs\\0.md')
  })

  it('does not change the list it was given, and files unknown kinds as documents', () => {
    const list = [item('C:\\a.md', 1)]
    const copy = JSON.stringify(list)
    const r = addToRecent(list, 'C:\\b.md', 'anything' as 'doc', at(2), true)
    expect(JSON.stringify(list)).toBe(copy)
    expect(r[0].kind).toBe('doc')
  })
})

describe('importFigure', () => {
  const PNG_A = Buffer.from('89504e470d0a1a0a', 'hex')
  const PNG_B = Buffer.from('89504e470d0a1a0b', 'hex')

  /** A document in one folder and pictures in another, both with spaces and Cyrillic in the path. */
  function setup(): { doc: string; dir: string; pics: string } {
    const root = tmpRoot()
    const dir = path.join(root, 'Мои документы')
    const pics = path.join(root, 'Pictures from phone')
    mkdirSync(dir)
    mkdirSync(pics)
    writeFileSync(path.join(dir, 'Guide.md'), '# Guide\n')
    return { doc: path.join(dir, 'Guide.md'), dir, pics }
  }

  it('copies an image from outside into figures/ and returns the relative path', async () => {
    const { doc, dir, pics } = setup()
    writeFileSync(path.join(pics, 'Photo 1.png'), PNG_A)
    expect(await importFigure(doc, path.join(pics, 'Photo 1.png'))).toBe('figures/Photo 1.png')
    expect(readFileSync(path.join(dir, 'figures', 'Photo 1.png')).equals(PNG_A)).toBe(true)
    expect(existsSync(path.join(pics, 'Photo 1.png'))).toBe(true)
  })

  it('leaves an image already in the document’s folder alone and names it relative to the document', async () => {
    const { doc, dir } = setup()
    mkdirSync(path.join(dir, 'art', 'big'), { recursive: true })
    writeFileSync(path.join(dir, 'top.png'), PNG_A)
    writeFileSync(path.join(dir, 'art', 'big', 'deep.jpg'), PNG_A)
    expect(await importFigure(doc, path.join(dir, 'top.png'))).toBe('top.png')
    expect(await importFigure(doc, path.join(dir, 'art', 'big', 'deep.jpg'))).toBe('art/big/deep.jpg')
    expect(existsSync(path.join(dir, 'figures'))).toBe(false)
  })

  it('does not count a sibling folder with the same start as the document’s folder', async () => {
    const { doc, dir } = setup()
    const sibling = dir + ' copy'
    mkdirSync(sibling)
    writeFileSync(path.join(sibling, 'x.png'), PNG_A)
    expect(await importFigure(doc, path.join(sibling, 'x.png'))).toBe('figures/x.png')
  })

  it('reuses an identical file already in figures/', async () => {
    const { doc, dir, pics } = setup()
    writeFileSync(path.join(pics, 'a.png'), PNG_A)
    const first = await importFigure(doc, path.join(pics, 'a.png'))
    const second = await importFigure(doc, path.join(pics, 'a.png'))
    expect([first, second]).toEqual(['figures/a.png', 'figures/a.png'])
    expect(readdirSync(path.join(dir, 'figures'))).toEqual(['a.png'])
  })

  it('never overwrites a different file: adds (2), (3), and reuses an identical numbered copy', async () => {
    const { doc, dir } = setup()
    mkdirSync(path.join(dir, 'figures'))
    writeFileSync(path.join(dir, 'figures', 'a.png'), PNG_A)
    const other = path.join(tmpRoot(), 'a.png')
    writeFileSync(other, PNG_B)
    expect(await importFigure(doc, other)).toBe('figures/a (2).png')
    const third = path.join(tmpRoot(), 'a.png')
    writeFileSync(third, Buffer.from('89504e470d0a1a0c', 'hex'))
    expect(await importFigure(doc, third)).toBe('figures/a (3).png')
    // The same picture again lands on its earlier copy.
    expect(await importFigure(doc, other)).toBe('figures/a (2).png')
    expect(readdirSync(path.join(dir, 'figures')).sort()).toEqual(['a (2).png', 'a (3).png', 'a.png'])
    expect(readFileSync(path.join(dir, 'figures', 'a.png')).equals(PNG_A)).toBe(true)
  })

  it.runIf(process.platform === 'win32')('treats names that differ only in case as the same name on Windows', async () => {
    const { doc, dir, pics } = setup()
    mkdirSync(path.join(dir, 'figures'))
    writeFileSync(path.join(dir, 'figures', 'Photo.PNG'), PNG_A)
    writeFileSync(path.join(pics, 'photo.png'), PNG_B)
    expect(await importFigure(doc, path.join(pics, 'photo.png'))).toBe('figures/photo (2).png')
  })

  it('takes only images, and says which', async () => {
    const { doc, pics } = setup()
    writeFileSync(path.join(pics, 'notes.txt'), 'x')
    await expect(importFigure(doc, path.join(pics, 'notes.txt'))).rejects.toThrow(
      "Couldn't add notes.txt as a figure: LeafWorks shows PNG, JPG, GIF, WebP, SVG and BMP images. Pick one of those."
    )
  })

  it('says when the image is missing, for an image in or out of the folder', async () => {
    const { doc, dir, pics } = setup()
    await expect(importFigure(doc, path.join(pics, 'gone.png'))).rejects.toThrow("Couldn't add gone.png as a figure: the image doesn't exist. Pick another image.")
    await expect(importFigure(doc, path.join(dir, 'gone.png'))).rejects.toThrow("Couldn't add gone.png as a figure: the image doesn't exist.")
    expect(existsSync(path.join(dir, 'figures', 'gone.png'))).toBe(false)
  })

  it('refuses paths that are not full paths', async () => {
    const { doc } = setup()
    await expect(importFigure('Guide.md', 'a.png')).rejects.toThrow("isn't a full path")
    await expect(importFigure(doc, 'a.png')).rejects.toThrow("isn't a full path")
  })
})

describe('isInside and numberedName', () => {
  it('knows what is inside a folder', () => {
    const dir = path.resolve('docs')
    expect(isInside(dir, path.join(dir, 'a.png'))).toBe(true)
    expect(isInside(dir, path.join(dir, 'b', 'a.png'))).toBe(true)
    expect(isInside(dir, path.join(dir, '..notes', 'a.png'))).toBe(true)
    expect(isInside(dir, dir)).toBe(false)
    expect(isInside(dir, path.join(dir, '..', 'a.png'))).toBe(false)
    expect(isInside(dir, dir + ' copy' + path.sep + 'a.png')).toBe(false)
  })

  it.runIf(process.platform === 'win32')('knows another drive is outside', () => {
    expect(isInside('C:\\Docs', 'D:\\Docs\\a.png')).toBe(false)
    expect(isInside('C:\\Docs', 'c:\\docs\\a.png')).toBe(true)
  })

  it('numbers a name before its extension', () => {
    expect(numberedName('a.png', 1)).toBe('a.png')
    expect(numberedName('a.png', 2)).toBe('a (2).png')
    expect(numberedName('my photo.final.JPG', 3)).toBe('my photo.final (3).JPG')
    expect(numberedName('noext', 2)).toBe('noext (2)')
  })
})

import { mkdirSync, writeFileSync } from 'fs'
import path from 'path'
import { describe, expect, it, vi } from 'vitest'
import { docUrl } from '@shared/docUrl'
import { IMAGE_MIME, docResponse, registerDocProtocol, registerDocScheme, resolveDocRequest } from '../../../src/main/docProtocol'
import { tmpRoot } from './tmp'

const WIN_DOC = 'C:\\Users\\Me\\Docs\\Guide.md'
const WIN_DIR = 'C:\\Users\\Me\\Docs'
const open = (...docs: string[]) => (p: string) => docs.includes(p)

describe('resolveDocRequest (Windows paths)', () => {
  const win = path.win32
  const ask = (rel: string, doc = WIN_DOC, isOpen = open(WIN_DOC)) => resolveDocRequest(docUrl(doc, rel), isOpen, win)

  it('serves an image beside an open document, with its content type', () => {
    expect(ask('figures/page-media.png')).toEqual({ file: `${WIN_DIR}\\figures\\page-media.png`, mime: 'image/png' })
    expect(ask('shot.JPG')).toEqual({ file: `${WIN_DIR}\\shot.JPG`, mime: 'image/jpeg' })
    expect(ask('a/b/c/deep.webp')).toEqual({ file: `${WIN_DIR}\\a\\b\\c\\deep.webp`, mime: 'image/webp' })
    expect(ask('./figures/./x.gif')).toEqual({ file: `${WIN_DIR}\\figures\\x.gif`, mime: 'image/gif' })
  })

  it('knows every image type LeafWorks shows, and no other', () => {
    expect(Object.keys(IMAGE_MIME).sort()).toEqual(['.bmp', '.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp'])
    const types = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].map((e) => (ask(`f.${e}`) as { mime: string }).mime)
    expect(types).toEqual(['image/png', 'image/jpeg', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp'])
  })

  it('takes backslashes in the relative path, spaces, Unicode and a query string', () => {
    expect(ask('figures\\Page media.png')).toEqual({ file: `${WIN_DIR}\\figures\\Page media.png`, mime: 'image/png' })
    expect(ask('Рисунок №1.png')).toEqual({ file: `${WIN_DIR}\\Рисунок №1.png`, mime: 'image/png' })
    const url = docUrl(WIN_DOC, 'figures/a.png') + '?v=2#top'
    expect(resolveDocRequest(url, open(WIN_DOC), win)).toEqual({ file: `${WIN_DIR}\\figures\\a.png`, mime: 'image/png' })
  })

  it('serves a folder whose name only starts with two dots', () => {
    expect(ask('..notes/x.png')).toEqual({ file: `${WIN_DIR}\\..notes\\x.png`, mime: 'image/png' })
  })

  it('refuses a document that is not open', () => {
    expect(ask('figures/a.png', WIN_DOC, open())).toEqual({ status: 403 })
    expect(ask('figures/a.png', 'C:\\Users\\Me\\Other\\Plan.md')).toEqual({ status: 403 })
    // The same folder with another document name is a different document.
    expect(ask('figures/a.png', 'C:\\Users\\Me\\Docs\\Other.md')).toEqual({ status: 403 })
  })

  it('refuses a document path that is not a full path', () => {
    expect(ask('a.png', 'Docs\\Guide.md', open('Docs\\Guide.md'))).toEqual({ status: 403 })
  })

  it('refuses anything that leaves the document’s folder', () => {
    for (const rel of [
      '../secret.png',
      '..\\secret.png',
      'figures/../../secret.png',
      'figures\\..\\..\\secret.png',
      '../../../../Windows/win.png',
      '..',
      'a/../..'
    ]) {
      expect(ask(rel), rel).toEqual({ status: 403 })
    }
  })

  it('refuses encoded ways to leave it', () => {
    const base = `press-doc://doc/${encodeURIComponent(WIN_DOC)}/`
    for (const tail of ['%2e%2e/x.png', '%2E%2E%2Fx.png', '..%5Cx.png', '%2e%2e%5c%2e%2e%5cx.png', 'figures%2F..%2F..%2Fx.png']) {
      expect(resolveDocRequest(base + tail, open(WIN_DOC), win), tail).toEqual({ status: 403 })
    }
  })

  it('refuses another drive and drive-relative paths', () => {
    expect(ask('C:/Windows/x.png')).toEqual({ status: 403 })
    expect(ask('D:\\Photos\\x.png')).toEqual({ status: 403 })
    expect(ask('c:x.png')).toEqual({ status: 403 })
  })

  it('reads a UNC path as a plain relative one, still under the document’s folder', () => {
    for (const rel of ['\\\\server\\share\\x.png', '//server/share/x.png']) {
      expect(ask(rel), rel).toEqual({ file: `${WIN_DIR}\\server\\share\\x.png`, mime: 'image/png' })
    }
  })

  it('refuses a document on another drive from asking for this one’s files', () => {
    const other = 'D:\\Docs\\Guide.md'
    expect(ask('x.png', other, open(WIN_DOC))).toEqual({ status: 403 })
    expect(ask('x.png', other, open(other))).toEqual({ file: 'D:\\Docs\\x.png', mime: 'image/png' })
  })

  it('refuses anything that is not an image', () => {
    for (const rel of ['notes.txt', 'Guide.md', 'Guide.press.json', 'x.exe', 'x.png.exe', 'noextension', '.png', 'x.html', 'x.pdf']) {
      expect(ask(rel), rel).toEqual({ status: 403 })
    }
  })

  it('refuses names Windows reads another way', () => {
    for (const rel of ['x.png:stream', 'x.png::$DATA', 'con.png', 'NUL', 'lpt1.svg', 'figures/aux.png', 'x.png.', 'x.png ', '... /x.png']) {
      expect(ask(rel), rel).toEqual({ status: 403 })
    }
  })

  it('answers 404 for a URL that is not a press-doc URL or names no file', () => {
    expect(resolveDocRequest('https://example.com/x.png', open(WIN_DOC), win)).toEqual({ status: 404 })
    expect(resolveDocRequest('press-doc://doc/onlydoc', open(WIN_DOC), win)).toEqual({ status: 404 })
    expect(resolveDocRequest(`press-doc://doc/${encodeURIComponent(WIN_DOC)}/`, open(WIN_DOC), win)).toEqual({ status: 404 })
    expect(ask('./.')).toEqual({ status: 404 })
  })
})

describe('resolveDocRequest (POSIX paths)', () => {
  const doc = '/home/me/docs/Guide.md'
  const ask = (rel: string) => resolveDocRequest(docUrl(doc, rel), open(doc), path.posix)

  it('serves images beside the document and refuses what leaves its folder', () => {
    expect(ask('figures/a.png')).toEqual({ file: '/home/me/docs/figures/a.png', mime: 'image/png' })
    expect(ask('../a.png')).toEqual({ status: 403 })
    expect(ask('/etc/passwd.png')).toEqual({ file: '/home/me/docs/etc/passwd.png', mime: 'image/png' })
    expect(ask('..\\a.png')).toEqual({ status: 403 })
    expect(ask('C:/a.png')).toEqual({ status: 403 })
  })
})

describe('docResponse', () => {
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

  function site(): { doc: string; dir: string } {
    const dir = tmpRoot()
    mkdirSync(path.join(dir, 'figures'))
    writeFileSync(path.join(dir, 'figures', 'Фото 1.png'), PNG)
    writeFileSync(path.join(dir, 'notes.txt'), 'private')
    const doc = path.join(dir, 'Guide.md')
    writeFileSync(doc, '# Guide\n')
    return { doc, dir }
  }

  it('sends the image with its content type', async () => {
    const { doc } = site()
    const r = await docResponse(docUrl(doc, 'figures/Фото 1.png'), open(doc))
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('image/png')
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await r.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('answers 404 when the image is missing', async () => {
    const { doc } = site()
    const r = await docResponse(docUrl(doc, 'figures/missing.png'), open(doc))
    expect(r.status).toBe(404)
    expect(await r.text()).toBe('That image is not there.')
  })

  it('answers 403 for a document that is not open, a file that is not an image and a path outside the folder', async () => {
    const { doc, dir } = site()
    writeFileSync(path.join(path.dirname(dir), 'secret.png'), PNG)
    expect((await docResponse(docUrl(doc, 'figures/Фото 1.png'), open())).status).toBe(403)
    expect((await docResponse(docUrl(doc, 'notes.txt'), open(doc))).status).toBe(403)
    expect((await docResponse(docUrl(doc, '../secret.png'), open(doc))).status).toBe(403)
    expect((await docResponse('https://example.com/a.png', open(doc))).status).toBe(404)
  })

  it('answers 404 when the file cannot be read', async () => {
    const { doc } = site()
    const read = vi.fn(async () => {
      throw new Error('EBUSY')
    })
    expect((await docResponse(docUrl(doc, 'figures/Фото 1.png'), open(doc), path, read)).status).toBe(404)
    expect(read).toHaveBeenCalledOnce()
  })

  it('does not read a refused file', async () => {
    const { doc } = site()
    const read = vi.fn(async () => PNG)
    await docResponse(docUrl(doc, '../x.png'), open(doc), path, read)
    await docResponse(docUrl(doc, 'notes.txt'), open(doc), path, read)
    expect(read).not.toHaveBeenCalled()
  })
})

describe('registering the scheme', () => {
  it('declares press-doc as standard, secure, fetch-capable and streaming, under the page’s CSP', () => {
    const registerSchemesAsPrivileged = vi.fn()
    registerDocScheme({ registerSchemesAsPrivileged })
    expect(registerSchemesAsPrivileged).toHaveBeenCalledWith([
      {
        scheme: 'press-doc',
        privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false }
      }
    ])
  })

  it('handles press-doc requests with the open-document check', async () => {
    const dir = tmpRoot()
    writeFileSync(path.join(dir, 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const doc = path.join(dir, 'Guide.md')
    const handle = vi.fn()
    registerDocProtocol({ handle }, open(doc))
    expect(handle).toHaveBeenCalledOnce()
    expect(handle.mock.calls[0][0]).toBe('press-doc')
    const serve = handle.mock.calls[0][1] as (req: { url: string }) => Promise<Response>
    const ok = await serve({ url: docUrl(doc, 'a.svg') })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('image/svg+xml')
    expect((await serve({ url: docUrl(path.join(dir, 'Other.md'), 'a.svg') })).status).toBe(403)
  })
})

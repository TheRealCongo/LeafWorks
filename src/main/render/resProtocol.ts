// press-res://: the style files and fonts Press ships (resources/), for the Pages view and the render window.
// press-res://styles/<id>/<file> and press-res://fonts/<file>. Read-only, only those two folders, only the file
// types a style uses. press-res://styles/<id>/ of a user style (an id no built-in style has) is that style's folder
// in the user's styles folder (`%APPDATA%\LeafWorks\styles\<id>\`), so a user style's sheets load the same way and
// its relative url()s (fonts/..., ../../fonts/...) still resolve. The electron objects come in as arguments, so this
// module loads in tests.
import type { Protocol } from 'electron'
import { promises as fsp } from 'fs'
import path from 'path'
import { isBuiltinStyle } from '@shared/styles/manifest'

export const RES_SCHEME = 'press-res'

export const RES_MIME: Readonly<Record<string, string>> = {
  '.css': 'text/css',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.html': 'text/html',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  // pdf.js's data files (resources/pdfjs): character maps, standard fonts, decoders and colour profiles.
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.icc': 'application/octet-stream',
  '.js': 'text/javascript',
  // Text recognition (resources/tesseract): the English model.
  '.gz': 'application/gzip'
}

const ROOTS = new Set(['styles', 'fonts', 'pdfjs', 'tesseract'])

/** The only folders whose scripts are served: what ships with LeafWorks, never a style folder a user can write to. */
const SCRIPT_ROOTS = new Set(['pdfjs', 'tesseract'])

/**
 * The file a press-res URL asks for, under `resources` (or, for a user style, under `userStyles`, the user's styles
 * folder), or a refusal. Pure.
 */
export function resolveResRequest(url: string, resources: string, p: typeof path = path, userStyles?: string): { file: string; mime: string } | { status: 403 | 404 } {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { status: 404 }
  }
  if (u.protocol !== `${RES_SCHEME}:` || !ROOTS.has(u.hostname)) return { status: 404 }
  let segs: string[]
  try {
    segs = u.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return { status: 404 }
  }
  if (!segs.length || segs.some((s) => s === '..' || s === '.' || /[\\:\0]/.test(s))) return { status: 403 }
  const ext = p.extname(segs[segs.length - 1]).toLowerCase()
  const mime = RES_MIME[ext]
  if (!mime || (ext === '.js' && !SCRIPT_ROOTS.has(u.hostname))) return { status: 403 }
  const user = !!userStyles && u.hostname === 'styles' && segs.length > 1 && !isBuiltinStyle(segs[0])
  const root = user ? (userStyles as string) : p.join(resources, u.hostname)
  const file = p.join(root, ...segs)
  const rel = p.relative(root, file)
  if (!rel || rel.startsWith('..') || p.isAbsolute(rel)) return { status: 403 }
  return { file, mime }
}

/** Serves press-res. Run after the app is ready. `userStyles` is the user's styles folder. */
export function registerResProtocol(protocol: Pick<Protocol, 'handle'>, resources: string, userStyles?: string): void {
  protocol.handle(RES_SCHEME, async (req) => {
    const r = resolveResRequest(req.url, resources, path, userStyles)
    if ('status' in r) return new Response('Not available.', { status: r.status })
    try {
      const data = await fsp.readFile(r.file)
      return new Response(data as ConstructorParameters<typeof Response>[0], { headers: { 'Content-Type': r.mime, 'Access-Control-Allow-Origin': '*' } })
    } catch {
      return new Response('Not there.', { status: 404 })
    }
  })
}

/** The privileges press-res is declared with (with press-doc, in one registerSchemesAsPrivileged call). */
export const RES_PRIVILEGES = { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }

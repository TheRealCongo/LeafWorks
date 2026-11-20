// press-doc://: how the renderer shows a figure that sits beside an open document (URLs: src/shared/docUrl.ts).
// Only images, only beside a document the window has open (the watched set), never outside its folder.
// The electron objects come in as arguments, so this module loads in tests.
import type { Protocol } from 'electron'
import { promises as fsp } from 'fs'
import path from 'path'
import { DOC_SCHEME, parseDocUrl } from '@shared/docUrl'

/** The image types Press shows, by lower-case extension. */
export const IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp'
}

type PathLib = Pick<typeof path, 'dirname' | 'join' | 'isAbsolute' | 'relative' | 'extname'>

/** What a request resolves to: a file to send, or a refusal (403: not allowed, 404: not there). */
export type DocResolution = { file: string; mime: string } | { status: 403 | 404 }

// Windows opens these names as devices, with any extension (nul.png).
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * The file a press-doc URL asks for. `isOpen(docPath)` says whether the document is one the window has open. Pure:
 * it never touches the disk, so a file that isn't there is the caller's 404. `p` is the path flavour; tests pass
 * path.win32 to check Windows paths on any OS.
 */
export function resolveDocRequest(url: string, isOpen: (docPath: string) => boolean, p: PathLib = path): DocResolution {
  const parsed = parseDocUrl(url)
  if (!parsed) return { status: 404 }
  const { docPath, rel } = parsed
  if (!p.isAbsolute(docPath) || !isOpen(docPath)) return { status: 403 }

  // A backslash or colon in a segment would be a separator or a drive on Windows, so treat both as unsafe.
  const segs = rel.split(/[\\/]/).filter((s) => s !== '' && s !== '.')
  if (segs.length === 0) return { status: 404 }
  for (const s of segs) {
    if (s.includes(':') || s.includes('\0') || /^[. ]+$/.test(s) || /[. ]$/.test(s) || DEVICE_NAME.test(s)) {
      return { status: 403 }
    }
  }
  const mime = IMAGE_MIME[p.extname(segs[segs.length - 1]).toLowerCase()]
  if (!mime) return { status: 403 }

  const dir = p.dirname(docPath)
  const file = p.join(dir, ...segs)
  const out = p.relative(dir, file)
  if (!out || out.split(/[\\/]/)[0] === '..' || p.isAbsolute(out)) return { status: 403 }
  return { file, mime }
}

const REFUSED: Record<403 | 404, string> = {
  403: 'LeafWorks only shows images that sit beside a document you have open.',
  404: 'That image is not there.'
}

/** The response for a press-doc request: the image, or a plain-text refusal. */
export async function docResponse(
  url: string,
  isOpen: (docPath: string) => boolean,
  p: PathLib = path,
  readFile: (file: string) => Promise<Uint8Array> = (f) => fsp.readFile(f)
): Promise<Response> {
  const r = resolveDocRequest(url, isOpen, p)
  if ('status' in r) return new Response(REFUSED[r.status], { status: r.status })
  try {
    const data = await readFile(r.file)
    // Figures change on disk (Update, Save as), so the page asks again each time.
    return new Response(data as ConstructorParameters<typeof Response>[0], {
      headers: { 'Content-Type': r.mime, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }
    })
  } catch {
    return new Response(REFUSED[404], { status: 404 })
  }
}

/** Declares the scheme, with any other custom schemes (Electron takes them all in one call). Must run before the app is ready. */
export function registerDocScheme(
  protocol: Pick<Protocol, 'registerSchemesAsPrivileged'>,
  others: Parameters<Protocol['registerSchemesAsPrivileged']>[0] = []
): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: DOC_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: false }
    },
    ...others
  ])
}

/** Serves the scheme. Run after the app is ready. */
export function registerDocProtocol(protocol: Pick<Protocol, 'handle'>, isOpen: (docPath: string) => boolean): void {
  protocol.handle(DOC_SCHEME, (req) => docResponse(req.url, isOpen))
}

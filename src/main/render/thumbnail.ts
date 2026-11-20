// Thumbnails: page 1 of a document drawn to a small PNG, through the hidden render window (the same page and the same
// paginate() that print the PDF). Offscreen, so nothing is drawn on the desktop. Used by `npm run templates` and by
// File > Save as template.
import { BrowserWindow } from 'electron'
import { join } from 'path'
import type { Sheet } from '@shared/styles/sheets'
import { THUMB_WIDTH } from '../templates'

const TIMEOUT_MS = 60_000

function renderUrl(): { url?: string; file?: string } {
  const dev = process.env['ELECTRON_RENDERER_URL']
  return dev ? { url: `${dev}/render.html` } : { file: join(__dirname, '../renderer/render.html') }
}

/** Where page 1 sits in the render page, in CSS pixels. */
interface Box {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Lays out `html` with `sheets` and returns page 1 as a PNG `width` pixels wide. `renderPage` overrides where the render
 * page is (the make-templates script runs from a bundle in a temporary folder).
 */
export async function renderThumbnail(html: string, sheets: Sheet[], width: number = THUMB_WIDTH, renderPage?: { file: string }): Promise<Buffer> {
  // Big enough for page 1 (816 x 1056 px) on the grey desk the render page draws, so none of it is scrolled away.
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1240,
    useContentSize: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
  })
  let timer: NodeJS.Timeout | undefined
  try {
    const target = renderPage ? { file: renderPage.file } : renderUrl()
    if (target.url) await win.loadURL(target.url)
    else await win.loadFile(target.file!)
    const job = (async (): Promise<Buffer> => {
      await win.webContents.executeJavaScript(`window.__pressRender(${JSON.stringify(html)}, ${JSON.stringify(sheets)}, [])`, true)
      const box = (await win.webContents.executeJavaScript(
        `(() => { const p = document.querySelector('.pagedjs_page'); if (!p) return null; p.scrollIntoView({ block: 'start' }); const r = p.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } })()`,
        true
      )) as Box | null
      if (!box) throw new Error('The document has no pages to draw.')
      // Offscreen windows paint on their own clock: give the last layout a frame or two to reach the bitmap.
      await new Promise((r) => setTimeout(r, 300))
      win.webContents.invalidate()
      await new Promise((r) => setTimeout(r, 200))
      const image = await win.webContents.capturePage({ x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) })
      if (image.isEmpty()) throw new Error('The page came out blank.')
      return image.resize({ width, quality: 'best' }).toPNG()
    })()
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Drawing the thumbnail took longer than a minute.')), TIMEOUT_MS)
    })
    return await Promise.race([job, timeout])
  } finally {
    if (timer) clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }
}

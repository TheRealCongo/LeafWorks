// The hidden render window: lays out a document's HTML in pages with the same paginate() the Pages view uses, then
// prints it with Chromium. Offscreen, so it is never drawn on the desktop and lays out at full speed (spike S1:
// a show:false window was ten times slower). One window per job, destroyed when the job ends; a Word document's page
// maps share one window kept warm between them (wordPageMap).
import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import type { Sheet } from '@shared/styles/sheets'
import type { WordPageStart } from '@shared/api'

/** What the render page reports (src/renderer/render.ts). */
export interface LaidOut {
  pages: number
  ms: number
  anchors: Record<string, number>
  layout: { code: string; severity: 'error' | 'warning'; page: number; id: string | null; message: string }[]
}

export interface RenderResult {
  pdf: Buffer
  pages: number
  /** The page of each requested id. */
  anchors: Record<string, number>
  layout: LaidOut['layout']
  /** Layout time in the window, and the whole job. */
  layoutMs: number
  totalMs: number
}

const TIMEOUT_MS = 120_000

function renderUrl(): { url?: string; file?: string } {
  const dev = process.env['ELECTRON_RENDERER_URL']
  return dev ? { url: `${dev}/render.html` } : { file: join(__dirname, '../renderer/render.html') }
}

function openRenderWindow(): BrowserWindow {
  return new BrowserWindow({
    show: false,
    width: 816,
    height: 1056,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false
    }
  })
}

async function loadRenderPage(win: BrowserWindow): Promise<void> {
  const target = renderUrl()
  if (target.url) await win.loadURL(target.url)
  else await win.loadFile(target.file!)
}

/**
 * Renders `html` (an <article class="doc">) with `sheets` to PDF bytes, and reports the page of each id in `ids`.
 * `signal` cancels: the window is destroyed and the promise rejects.
 */
export async function renderPdf(html: string, sheets: Sheet[], ids: string[] = [], signal?: AbortSignal): Promise<RenderResult> {
  const t0 = Date.now()
  const win = openRenderWindow()
  let timer: NodeJS.Timeout | undefined
  const onAbort = (): void => {
    if (!win.isDestroyed()) win.destroy()
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await loadRenderPage(win)
    const job = win.webContents.executeJavaScript(
      `window.__pressRender(${JSON.stringify(html)}, ${JSON.stringify(sheets)}, ${JSON.stringify(ids)})`,
      true
    ) as Promise<LaidOut>
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Laying out the pages took longer than two minutes.')), TIMEOUT_MS)
    })
    const laid = await Promise.race([job, timeout])
    if (signal?.aborted) throw new Error('Cancelled.')
    const pdf = await win.webContents.printToPDF({
      preferCSSPageSize: true,
      printBackground: true,
      // Press writes its own outline (parts and sections) when it finishes the file; Chromium's includes the cover.
      generateDocumentOutline: false,
      generateTaggedPDF: true
    })
    if (signal?.aborted) throw new Error('Cancelled.')
    return { pdf, pages: laid.pages, anchors: laid.anchors, layout: laid.layout, layoutMs: laid.ms, totalMs: Date.now() - t0 }
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (timer) clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }
}

/** How long the page-map window stays open after its last layout. */
const WARM_IDLE_MS = 60_000

/**
 * The page maps' window, kept open between layouts (a Word document is laid out again a moment after each pause in
 * typing, and loading the render page each time cost more than the layout of a short document). One window serves
 * every document: the render page lays out one job at a time. It goes when idle, after a job that timed out, when it
 * is the only window left (the app quits when its last window closes), and when the app quits.
 */
let warm: { win: BrowserWindow; ready: Promise<void>; idle: NodeJS.Timeout | null } | null = null
let watching = false

function dropWarm(): void {
  const w = warm
  warm = null
  if (w?.idle) clearTimeout(w.idle)
  if (w && !w.win.isDestroyed()) w.win.destroy()
}

function warmWindow(): NonNullable<typeof warm> {
  if (warm && !warm.win.isDestroyed()) {
    if (warm.idle) clearTimeout(warm.idle)
    warm.idle = null
    return warm
  }
  if (!watching) {
    watching = true
    const onlyWarmLeft = (): void => {
      if (warm && BrowserWindow.getAllWindows().every((w) => w === warm!.win)) dropWarm()
    }
    for (const w of BrowserWindow.getAllWindows()) w.once('closed', onlyWarmLeft)
    app.on('browser-window-created', (_, w) => w.once('closed', onlyWarmLeft))
    app.once('will-quit', dropWarm)
  }
  const win = openRenderWindow()
  const w = { win, ready: loadRenderPage(win), idle: null }
  w.ready.catch(() => {
    if (warm === w) dropWarm()
  })
  warm = w
  return w
}

/**
 * Lays a Word document out in pages and returns where each page starts (render.ts wordMap), for the page starts in
 * the editor. Nothing is printed.
 */
export async function wordPageMap(html: string, sheets: Sheet[]): Promise<{ pages: number; starts: WordPageStart[] }> {
  const w = warmWindow()
  let timer: NodeJS.Timeout | undefined
  let ok = false
  try {
    await w.ready
    const job = w.win.webContents.executeJavaScript(`window.__pressWordMap(${JSON.stringify(html)}, ${JSON.stringify(sheets)})`, true)
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Laying out the pages took longer than two minutes.')), TIMEOUT_MS)
    })
    const r = await Promise.race([job, timeout])
    ok = true
    return r
  } finally {
    if (timer) clearTimeout(timer)
    if (warm === w) {
      if (!ok) dropWarm()
      else w.idle = setTimeout(dropWarm, WARM_IDLE_MS)
    }
  }
}

/**
 * Lays `html` out in pages as renderPdf does, then opens the system's print dialog for that window (a Word document's
 * Print). `dryRun` (test runs) lays the pages out and stops there. Resolves when the dialog is done.
 */
export async function printLaidOut(html: string, sheets: Sheet[], title: string, dryRun: boolean): Promise<{ pages: number; printed: boolean; reason?: string }> {
  const win = openRenderWindow()
  let timer: NodeJS.Timeout | undefined
  try {
    await loadRenderPage(win)
    const job = win.webContents.executeJavaScript(`(document.title = ${JSON.stringify(title)}, window.__pressRender(${JSON.stringify(html)}, ${JSON.stringify(sheets)}, []))`, true) as Promise<LaidOut>
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Laying out the pages took longer than two minutes.')), TIMEOUT_MS)
    })
    const laid = await Promise.race([job, timeout])
    if (dryRun) return { pages: laid.pages, printed: false }
    return await new Promise((resolve) => {
      win.webContents.print({ silent: false, printBackground: true }, (success, reason) => resolve({ pages: laid.pages, printed: success, reason: success ? undefined : reason }))
    })
  } finally {
    if (timer) clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }
}

export interface PageImage {
  png: Buffer
  width: number
  height: number
  pages: number
}

/** The longest side of a picture for an agent. */
const AGENT_SIDE = 1600

/**
 * Pages of a PDF drawn to PNGs in one hidden window (pdf.js on the render page), handed to `each` one at a time. The
 * PDF is read once. `maxSide` is the longest side a picture may have, in pixels.
 */
export async function renderPdfPages(
  pdf: Uint8Array,
  pages: number[],
  scale: number,
  each: (page: number, image: PageImage) => Promise<void>,
  maxSide = AGENT_SIDE
): Promise<void> {
  const win = openRenderWindow()
  try {
    await loadRenderPage(win)
    let first = true
    for (const page of pages) {
      let timer: NodeJS.Timeout | undefined
      const bytes = first ? JSON.stringify(Buffer.from(pdf).toString('base64')) : 'null'
      first = false
      try {
        const job = win.webContents.executeJavaScript(
          `window.__pressRenderPdfPage(${bytes}, ${JSON.stringify(page)}, ${JSON.stringify(scale)}, ${JSON.stringify(maxSide)})`,
          true
        ) as Promise<{ png: string; width: number; height: number; pages: number }>
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Drawing the page took longer than two minutes.')), 120_000)
        })
        const r = await Promise.race([job, timeout])
        await each(page, { png: Buffer.from(r.png, 'base64'), width: r.width, height: r.height, pages: r.pages })
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  } finally {
    if (!win.isDestroyed()) win.destroy()
  }
}

/** One page of a PDF drawn to a PNG, no longer than 1600 px on its long side. */
export async function renderPdfPage(pdf: Uint8Array, page: number, scale: number): Promise<PageImage> {
  let out: PageImage | undefined
  await renderPdfPages(pdf, [page], scale, async (_, image) => {
    out = image
  })
  return out!
}

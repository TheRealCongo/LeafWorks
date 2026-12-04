// The Electron side of the PDF page: the dialogs, reading and saving PDFs (with a copy of the original in history),
// writing several files, the clipboard, printing, and saved signatures. The logic is in pdfFiles.ts, history.ts,
// signatures.ts and printPages.ts, which tests load without Electron.
//
// Test runs (PRESS_TEST=1) never open a native dialog or a print dialog: a dialog answers from a queue the test
// fills with `press:test.queuePick`, or with null, and Print stops after building its pages.
import { app, BrowserWindow, clipboard, dialog, safeStorage } from 'electron'
import type { OpenDialogOptions, SaveDialogOptions } from 'electron'
import { promises as fsp } from 'fs'
import path, { join } from 'path'
import tls from 'tls'
import type { PrintPage, PrintResult, SavedSignature, Settings } from '@shared/api'
import { recentKey, requirePath } from './files'
import { History } from './history'
import { handle } from './ipc'
import { listPdfFiles, readBinary, saveBinary, writeNewFiles } from './pdfFiles'
import { printHtml, type PrintPageSpec } from './printPages'
import type { SettingsStore } from './settings'
import { SignatureStore } from './signatures'
import { checkSignatures } from './sigCheck'

const PDF = { name: 'PDF', extensions: ['pdf'] }
const IMAGES = { name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] }
const COMMENTS = { name: 'Comments (FDF, XFDF)', extensions: ['fdf', 'xfdf'] }
const pickFilters = (kind: 'pdf' | 'merge' | 'image' | 'comments'): { name: string; extensions: string[] }[] =>
  kind === 'pdf' ? [PDF] : kind === 'image' ? [IMAGES] : kind === 'comments' ? [COMMENTS] : [{ name: 'PDF and pictures', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }, PDF, IMAGES]

const isTest = (): boolean => process.env.PRESS_TEST === '1'

/** Answers for dialogs in a test run, by kind ('pdf', 'merge', 'image', 'save', 'folder', 'package'). */
const picks = new Map<string, unknown[]>()

/** The next queued answer for a dialog in a test run. `undefined` means none was queued. */
export function nextPick<T>(kind: string): T | undefined {
  return picks.get(kind)?.shift() as T | undefined
}

/** The next queued answer for a dialog of another module in a test run (Review's file picker). */
export const takeTestPick = nextPick

/** Where Print last stopped in a test run: what it would have sent to the dialog. */
let lastPrint: PrintResult | null = null

/** The last text sent to the clipboard in a test run, which never touches the real clipboard. */
let lastCopied: string | null = null

export function registerPdfIpc(settings: SettingsStore, getWin: () => BrowserWindow | null): void {
  const history = new History(app.getPath('userData'))
  const signatures = new SignatureStore(join(app.getPath('userData'), 'signatures.bin'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (t) => new Uint8Array(safeStorage.encryptString(t)),
    decrypt: (d) => safeStorage.decryptString(Buffer.from(d))
  })
  const parent = (): BrowserWindow | undefined => getWin() ?? BrowserWindow.getAllWindows()[0]
  const open = async (opts: OpenDialogOptions): Promise<string[] | null> => {
    const win = parent()
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled || r.filePaths.length === 0 ? null : r.filePaths
  }

  handle('press:pdf.read', (file: string) => readBinary(requirePath(file)))

  handle('press:pdf.save', async (file: string, bytes: Uint8Array) => {
    requirePath(file)
    // Whatever is there now is kept in history first, so saving over a PDF never loses the original.
    const before = await readBinary(file).catch(() => null)
    const copy = before ? await history.snapshotPdf(file, before.bytes) : null
    const { mtimeMs } = await saveBinary(file, bytes)
    return { mtimeMs, copy: copy?.file ?? null }
  })

  handle('press:pdf.pick', async (kind: 'pdf' | 'merge' | 'image' | 'comments'): Promise<string[] | null> => {
    if (isTest()) return nextPick<string[]>(kind) ?? null
    if (kind === 'comments') return open({ title: 'Choose a comments file', filters: pickFilters(kind), properties: ['openFile'] })
    return open({ title: kind === 'image' ? 'Add pictures' : 'Choose PDFs', filters: pickFilters(kind), properties: ['openFile', 'multiSelections'] })
  })

  handle('press:pdf.pickSave', async (suggested: string): Promise<string | null> => {
    if (isTest()) return nextPick<string>('save') ?? null
    const name = String(suggested ?? '')
    const opts: SaveDialogOptions = {
      title: 'Save as',
      defaultPath: path.isAbsolute(name) ? name : join(app.getPath('documents'), name),
      filters: [PDF]
    }
    const win = parent()
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    return r.canceled || !r.filePath ? null : r.filePath
  })

  handle('press:pdf.pickFolder', async (title: string): Promise<string | null> => {
    if (isTest()) return nextPick<string>('folder') ?? null
    return (await open({ title: String(title || 'Choose a folder'), properties: ['openDirectory', 'createDirectory'] }))?.[0] ?? null
  })

  handle('press:pdf.listPdfs', (dir: string, sub: boolean) => listPdfFiles(String(dir), sub === true))

  // Signatures are checked against the root certificates Windows trusts (Node reads the system store); an older
  // runtime without that falls back to the list Node carries.
  handle('press:pdf.checkSignatures', (bytes: Uint8Array) => {
    const roots = typeof tls.getCACertificates === 'function' ? tls.getCACertificates('system') : [...tls.rootCertificates]
    return checkSignatures(new Uint8Array(bytes), roots)
  })

  // A certificate from the Signatures panel, or exported comments.
  const DATA_FILES = { cer: ['Save the certificate', 'Certificate'], fdf: ['Export comments', 'FDF comments'], xfdf: ['Export comments', 'XFDF comments'] } as const
  handle('press:pdf.saveDataFile', async (bytes: Uint8Array, name: string, ext: 'cer' | 'fdf' | 'xfdf'): Promise<string | null> => {
    const kind = DATA_FILES[ext]
    if (!kind) throw new Error('LeafWorks saves .cer, .fdf and .xfdf files here.')
    let file: string | null
    if (isTest()) file = nextPick<string>('save') ?? null
    else {
      const opts: SaveDialogOptions = { title: kind[0], defaultPath: join(app.getPath('documents'), `${String(name || 'file').replace(/[\\/:*?"<>|]+/g, ' ').trim()}.${ext}`), filters: [{ name: kind[1], extensions: [ext] }] }
      const win = parent()
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      file = r.canceled || !r.filePath ? null : r.filePath
    }
    if (!file) return null
    await fsp.writeFile(requirePath(file), new Uint8Array(bytes))
    return file
  })

  handle('press:pdf.writeFiles', (dir: string, files: { name: string; bytes: Uint8Array }[]) => writeNewFiles(requirePath(dir), files))

  // A PNG or JPG picture on the clipboard, or null. Test runs answer from the queue and never touch the clipboard.
  handle('press:pdf.clipboardImage', async (): Promise<Uint8Array | null> => {
    if (isTest()) {
      const queued = nextPick<ArrayLike<number>>('clipboard')
      return queued ? Uint8Array.from(queued) : null
    }
    try {
      for (const item of await clipboard.read()) {
        const type = ['image/png', 'image/jpeg'].find((t) => item.types.includes(t))
        if (type) return new Uint8Array(await ((await item.getType(type)) as Blob).arrayBuffer())
      }
    } catch {
      // A clipboard that can't be read has no picture for us.
    }
    return null
  })

  handle('press:pdf.copyText', (text: string) => {
    if (isTest()) lastCopied = String(text)
    else clipboard.writeText(String(text))
  })

  handle('press:pdf.rememberPage', async (file: string, page: number): Promise<Settings['recent']> => {
    const key = recentKey(requirePath(file))
    const recent = (await settings.load()).recent.map((r) => (recentKey(r.path) === key && Number.isInteger(page) && page >= 1 ? { ...r, page } : r))
    return (await settings.save({ recent })).recent
  })

  handle('press:pdf.print', async (pages: PrintPage[], title: string): Promise<PrintResult> => {
    if (!Array.isArray(pages) || pages.length === 0) throw new Error('There are no pages to print. Pick at least one page.')
    const dir = await fsp.mkdtemp(join(app.getPath('temp'), 'press-print-'))
    const cleanup = (): Promise<void> => fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
    try {
      const specs: PrintPageSpec[] = []
      for (let i = 0; i < pages.length; i++) {
        const file = `p${i + 1}.png`
        await fsp.writeFile(join(dir, file), pages[i].png)
        specs.push({ file, width: pages[i].width, height: pages[i].height })
      }
      const html = printHtml(String(title || 'PDF'), specs)
      await fsp.writeFile(join(dir, 'print.html'), html, 'utf8')
      if (isTest()) {
        // A PNG gives its size in pixels at bytes 16-23 (the IHDR chunk).
        const px = (b: Uint8Array): [number, number] => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return [v.getUint32(16), v.getUint32(20)] }
        lastPrint = { dryRun: true, pages: pages.length, printed: false, sizes: specs.map((s) => [Math.round(s.width), Math.round(s.height)]), pixels: pages.map((p) => px(new Uint8Array(p.png))) }
        await cleanup()
        return lastPrint
      }
      const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } })
      try {
        await win.loadFile(join(dir, 'print.html'))
        return await new Promise<PrintResult>((resolve) => {
          win.webContents.print({ silent: false, printBackground: true }, (success, reason) => {
            resolve({ dryRun: false, pages: pages.length, printed: success, reason: success ? undefined : reason })
          })
        })
      } finally {
        win.destroy()
        await cleanup()
      }
    } catch (e) {
      await cleanup()
      throw e
    }
  })

  handle('press:signatures.list', (): Promise<SavedSignature[]> => signatures.list())
  handle('press:signatures.save', (name: string, kind: 'signature' | 'initials', png: Uint8Array) => signatures.save(String(name ?? ''), kind, png))
  handle('press:signatures.remove', (id: string) => signatures.remove(String(id)))

  if (isTest()) {
    handle('press:test.queuePick', (kind: string, value: unknown) => {
      picks.set(kind, [...(picks.get(kind) ?? []), value])
    })
    handle('press:test.lastPrint', () => lastPrint)
    handle('press:test.lastCopied', () => lastCopied)
  }
}

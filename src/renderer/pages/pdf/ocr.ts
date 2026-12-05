// Text recognition (OCR) in the PDF page: tesseract.js in a Web Worker, English only, with no network at all. The
// worker script is a same-origin asset of this build; the engine and the English model come from
// press-res://tesseract/ (copied there at build time, electron.vite.config.ts ocrData). Nothing is cached between runs:
// every run starts a fresh worker and ends it, because the engine holds about 100 MB of memory while it lives.
import { createWorker, type Worker as Recognizer } from 'tesseract.js'
import workerUrl from 'tesseract.js/dist/worker.min.js?url'
import { linesFromBlocks, ocrPdf, OcrStopped, type OcrReport } from '@shared/pdf/ocr'
import { openWithPdfJs } from '@shared/pdf/pdfjs'
import { notify } from '../../store/notices'
import { transform, type PdfDoc } from '../../store/pdfs'
import { Cancelled } from '../../store/progress'
import { testDelay } from './dialogs/common'
import { drawPage } from './renderPage'

const RES = 'press-res://tesseract'

/** How long the engine and the model may take to load before the run gives up. */
export const LOAD_TIMEOUT_MS = 60000

/** tesseract.js's LSTM-only engine mode, the one the shipped engine build supports. */
const LSTM_ONLY = 1

export type { Recognizer }

/**
 * Starts a recognizer for English. It rejects when the engine or the model fails to load or takes longer than
 * LOAD_TIMEOUT_MS, and then the half-started worker is ended too. The caller ends a recognizer it got with
 * `terminate()`.
 */
export async function openRecognizer(): Promise<Recognizer> {
  let fail: (e: unknown) => void = () => undefined
  const failed = new Promise<never>((_, reject) => {
    fail = reject
  })
  // createWorker keeps its Web Worker to itself until loading is done, and a failure while loading the model can leave
  // its promise pending for ever. Its worker is made synchronously, so it is caught here to be ended on failure.
  const Native = globalThis.Worker
  let spawned: Worker | undefined
  globalThis.Worker = class extends Native {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options)
      spawned = this
    }
  }
  let starting: Promise<Recognizer>
  try {
    starting = createWorker('eng', LSTM_ONLY, {
      workerPath: workerUrl,
      workerBlobURL: false,
      corePath: `${RES}/tesseract-core-simd-lstm.wasm.js`,
      langPath: RES,
      gzip: true,
      cacheMethod: 'none',
      errorHandler: (e: unknown) => fail(e)
    })
  } finally {
    globalThis.Worker = Native
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The text recognition engine took too long to load.')), LOAD_TIMEOUT_MS)
  })
  try {
    return await Promise.race([starting, failed, timeout])
  } catch (e) {
    spawned?.terminate()
    void starting.then((w) => w.terminate(), () => undefined)
    throw e instanceof Error ? e : new Error(`The text recognition engine could not load: ${String(e)}`)
  } finally {
    clearTimeout(timer)
  }
}

/** The resolution pages are drawn at for recognizing: what scanners use, and what the English model reads best. */
const DPI = 300

/** A page read below this mean confidence is named in the done message: it may be sideways, faint or not text. */
const LOW_CONFIDENCE = 60

const pagesWord = (n: number): string => `${n} page${n === 1 ? '' : 's'}`

/**
 * Recognizes the text on `pages` (from 1) and adds it to the PDF as an invisible text layer, as one undo step. The
 * chip says which page is being read; Cancel stops the engine at once and leaves the PDF as it was.
 */
export async function recognizeText(d: PdfDoc, pages: number[]): Promise<boolean> {
  let report: OcrReport[] = []
  const ok = await transform(
    d.id,
    'Recognizing text',
    async (bytes, signal, relabel) => {
      await testDelay(signal)
      if (signal.aborted) throw new Cancelled()
      // Terminating the worker leaves a recognize call pending for ever, so a cancel also rejects the step in flight.
      let recognizer: Recognizer | null = null
      let onAbort = (): void => undefined
      const stopped = new Promise<never>((_, reject) => {
        onAbort = () => {
          void recognizer?.terminate().catch(() => undefined)
          reject(new Cancelled())
        }
        signal.addEventListener('abort', onAbort)
      })
      stopped.catch(() => undefined)
      const doc = await openWithPdfJs(bytes, { password: d.password })
      const opening = openRecognizer()
      // An engine that finishes loading after a cancel is ended as soon as it arrives.
      opening.then((w) => (recognizer ? undefined : signal.aborted ? void w.terminate() : undefined), () => undefined)
      try {
        recognizer = await Promise.race([opening, stopped])
        const engine = recognizer
        await Promise.race([engine.setParameters({ user_defined_dpi: String(DPI) }), stopped])
        const run = await ocrPdf(bytes, {
          pages,
          signal,
          onPage: (n, of) => relabel(of > 1 ? `Recognizing text: page ${n} of ${of}` : 'Recognizing text'),
          render: (i) => Promise.race([drawPage(doc, i, { dpi: DPI, annotations: false }), stopped]),
          recognize: async (png) => {
            const r = await Promise.race([engine.recognize(new Blob([png as BlobPart], { type: 'image/png' }), {}, { blocks: true, text: false }), stopped])
            return { lines: linesFromBlocks(r.data.blocks), confidence: r.data.confidence }
          }
        })
        report = run.report
        return run.bytes
      } catch (e) {
        if (signal.aborted || e instanceof OcrStopped) throw new Cancelled()
        throw e
      } finally {
        signal.removeEventListener('abort', onAbort)
        await recognizer?.terminate().catch(() => undefined)
        await doc.loadingTask.destroy().catch(() => undefined)
      }
    },
    { cancellable: true }
  )
  if (!ok) return false
  const words = report.reduce((n, r) => n + r.words, 0)
  const found = report.filter((r) => r.words > 0)
  const low = found.filter((r) => r.confidence < LOW_CONFIDENCE).map((r) => r.page)
  if (words === 0) notify('warn', `LeafWorks found no words on ${pagesWord(report.length)}. A page may be a picture without text, or turned on its side.`)
  else {
    const lowText = low.length ? ` Page ${low.join(', ')} read with low confidence; check ${low.length === 1 ? 'it' : 'them'}, and turn a sideways page upright and recognize again.` : ''
    notify(low.length ? 'warn' : 'ok', `Recognized ${words} word${words === 1 ? '' : 's'} on ${pagesWord(found.length)}. Find and copy now see them.${lowText}`)
  }
  return true
}

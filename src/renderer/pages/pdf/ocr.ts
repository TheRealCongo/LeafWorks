// Text recognition (OCR) in the PDF page: tesseract.js in a Web Worker, English only, with no network at all. The
// worker script is a same-origin asset of this build; the engine and the English model come from
// press-res://tesseract/ (copied there at build time, electron.vite.config.ts ocrData). Nothing is cached between runs:
// every run starts a fresh worker and ends it, because the engine holds about 100 MB of memory while it lives.
import { createWorker, type Worker as Recognizer } from 'tesseract.js'
import workerUrl from 'tesseract.js/dist/worker.min.js?url'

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

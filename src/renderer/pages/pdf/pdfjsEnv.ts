// pdf.js in the renderer: the library with its worker, and the folders of data files it reads (served by main as
// press-res://pdfjs/..., see electron.vite.config.ts). Importing this file once is enough; it also hands the library
// to src/shared/pdf, so extractText, pdfToDraft and the rest use the same worker.
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { setPdfJs } from '@shared/pdf/pdfjs'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const data = (dir: string): string => `press-res://pdfjs/${dir}/`

setPdfJs(pdfjs, {
  cMapUrl: data('cmaps'),
  cMapPacked: true,
  standardFontDataUrl: data('standard_fonts'),
  wasmUrl: data('wasm'),
  iccUrl: data('iccs')
})

export { pdfjs }

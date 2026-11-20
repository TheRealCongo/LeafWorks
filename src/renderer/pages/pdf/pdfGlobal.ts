// pdf.js's viewer module reads the library from globalThis.pdfjsLib when it loads, so this module has to run
// first. pdfViewerLib.ts imports it before the viewer.
import * as pdfjs from 'pdfjs-dist'

;(globalThis as unknown as { pdfjsLib: typeof pdfjs }).pdfjsLib = pdfjs

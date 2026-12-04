// F1, the content-stream core for PDF pages: reading a page's drawing with byte offsets, what its fonts do with
// string bytes, and writing edits back as one new stream. Pure: no Node built-ins, no DOM. It never normalizes a
// page or draws on it with pdf-lib, so streams shared between pages stay as they are.

export { readStream, readPageContent, setPageContent } from './stream'
export type { Unsupported, PageContent } from './stream'
export { parseOps, opBytes, splice } from './syntax'
export type { Op, Operand, PdfStr, InlineImage, Edit } from './syntax'
export { fontInfo } from './fontInfo'
export type { FontInfo, CodeAt } from './fontInfo'

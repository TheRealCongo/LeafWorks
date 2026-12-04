// F1, the content-stream core for PDF pages: reading a page's drawing with byte offsets, what its fonts do with
// string bytes, where every glyph and picture lands, and writing edits back as one new stream. Pure: no Node
// built-ins, no DOM. It never normalizes a page or draws on it with pdf-lib, so streams shared between pages stay
// as they are.
//
// This API is stable: true redaction, edit text and the PDF/A converter are built on exactly these names and
// shapes. Only additions from here on; never change or remove an export.

export { readStream, readPageContent, setPageContent } from './stream'
export type { Unsupported, PageContent } from './stream'
export { parseOps, opBytes } from './syntax'
export type { Op, Operand, PdfStr, InlineImage, Edit } from './syntax'
export { fontInfo } from './fontInfo'
export type { FontInfo, CodeAt } from './fontInfo'
export { interpret } from './interpret'
export type { Glyph, Painted, Marked, PageModel, TextState, Matrix, ResourceKind, InterpretOptions } from './interpret'
export { splice, dropGlyphs, showText, blackBoxes, trimResources, contentUse } from './write'
export type { UsedFont, ContentProblem } from './write'

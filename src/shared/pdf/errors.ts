// Errors from the PDF layer. The message is one plain sentence that says what to do next; `code` lets the interface
// pick a dialog (ask for a password, offer Open anyway) without reading the text.

export type PdfErrorCode = 'encrypted' | 'broken' | 'pages' | 'field' | 'input' | 'redact' | 'font' | 'pdfa'

export class PdfError extends Error {
  readonly code: PdfErrorCode

  constructor(code: PdfErrorCode, message: string) {
    super(message)
    this.name = 'PdfError'
    this.code = code
  }
}

// Password-protected PDFs (ISO 32000-2, 7.6): opening one with its password, and protecting a file with one.
//
// A file opened with its password is decrypted once into memory and edited like any other; it is encrypted again
// (AES-256) when it is saved. LeafWorks can't tell an owner's (permissions) password from an open password, so a file
// whose owner limited what may be done with it (no changes, no printing, no copying...) is only read, never changed:
// re-encrypting it would drop limits LeafWorks has no right to drop. Decrypted bytes stay in memory; nothing here
// writes a file.

import { PDFDict, PDFDocument, PDFName, PDFNumber } from 'pdf-lib'
import { PdfError } from './errors'
import { dropPdfAClaim } from './pdfaConvert'

/** The permission bits of /P that mean "may do everything" (print, change, copy, annotate, fill, extract, assemble, print well). */
const ALL_BITS = [3, 4, 5, 6, 9, 10, 11, 12]

export interface Permissions {
  /** Whether the file is encrypted at all. */
  encrypted: boolean
  /** Every permission granted: opening it with its password gives full rights. */
  full: boolean
}

/** What an encrypted file lets a password-holder do, read from its /Encrypt dictionary (no password needed). */
export async function permissionsOf(bytes: Uint8Array): Promise<Permissions> {
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
  } catch {
    return { encrypted: false, full: true }
  }
  const ref = doc.context.trailerInfo.Encrypt
  const enc = ref ? doc.context.lookup(ref) : undefined
  if (!(enc instanceof PDFDict)) return { encrypted: false, full: true }
  const p = enc.lookup(PDFName.of('P'))
  const bits = p instanceof PDFNumber ? p.asNumber() | 0 : 0
  return { encrypted: true, full: ALL_BITS.every((b) => (bits & (1 << (b - 1))) !== 0) }
}

/** The file decrypted with its password, as plain PDF bytes (kept in memory by the caller). */
export async function unlockPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  let doc: PDFDocument
  try {
    doc = await PDFDocument.load(bytes, { password, updateMetadata: false })
  } catch (e) {
    if (/password incorrect/i.test(e instanceof Error ? e.message : '')) throw new PdfError('encrypted', "That password didn't open the PDF. Type it again.")
    throw new PdfError('broken', "LeafWorks can't read this PDF; it may be damaged, so try another copy.")
  }
  return doc.save({ useObjectStreams: false })
}

/**
 * The PDF encrypted with AES-256: `password` opens it and gives full rights (it is both the open and the permissions
 * password). The input must not be encrypted. PDF/A files can't be encrypted, so a file that claims PDF/A loses the
 * claim: the password wins.
 */
export async function protectPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  if (!password) throw new PdfError('input', 'Type a password to protect the PDF with.')
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  dropPdfAClaim(doc)
  // Every permission, said outright (the library grants fewer by default): the one password gives every right.
  doc.encrypt({
    userPassword: password,
    ownerPassword: password,
    permissions: { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true }
  })
  return doc.save({ useObjectStreams: false })
}

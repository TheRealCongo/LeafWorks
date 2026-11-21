// Helpers for the PDF tests: small PDFs built with pdf-lib, a PNG writer, and a scan of everything inside a file.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFRawStream, PDFString, StandardFonts, decodePDFRawStream, degrees } from 'pdf-lib'
import { extractText } from '@shared/pdf/text'
import type { Rect } from '@shared/pdf/types'
import { FIXTURES } from '../helpers'

export const pdfFixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, 'pdf', name)))
export const GUIDE_PDF = join(FIXTURES, 'studio-guide', 'ClipWorks User Guide.pdf')

// ---------------------------------------------------------------- PNG

const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  let crc = -1
  for (let i = 4; i < 8 + data.length; i++) crc = CRC[(crc ^ out[i]) & 0xff] ^ (crc >>> 8)
  out.writeInt32BE(crc ^ -1, 8 + data.length)
  return out
}

/** An RGB PNG of `width` x `height`, white, with black boxes (in pixels) painted on it. */
export function png(width: number, height: number, black: { x: number; y: number; w: number; h: number }[] = []): Uint8Array {
  const raw = Buffer.alloc((width * 3 + 1) * height, 255)
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0 // filter: none
  for (const b of black) {
    for (let y = Math.max(0, Math.floor(b.y)); y < Math.min(height, Math.ceil(b.y + b.h)); y++) {
      for (let x = Math.max(0, Math.floor(b.x)); x < Math.min(width, Math.ceil(b.x + b.w)); x++) raw.fill(0, y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3)
    }
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return new Uint8Array(Buffer.concat([sig, chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

/** A 1x1 JPEG, for signature tests. */
export const JPEG_1X1 = new Uint8Array(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD/2Q==',
    'base64'
  )
)

// ---------------------------------------------------------------- small PDFs

export interface PageSpec {
  lines?: string[]
  size?: [number, number]
  rotate?: number
}

/** A PDF whose pages carry the given lines of Helvetica text, from the top, at 12 points. */
export async function makePdf(pages: PageSpec[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (const p of pages) {
    const [w, h] = p.size ?? [612, 792]
    const page = doc.addPage([w, h])
    ;(p.lines ?? []).forEach((line, i) => page.drawText(line, { x: 72, y: h - 100 - i * 24, size: 12, font }))
    if (p.rotate) page.setRotation(degrees(p.rotate))
  }
  return doc.save()
}

/** n pages of different widths (400, 410, ...) each saying "Page k", so order and size can both be checked. */
export const numbered = (n: number, tag = 'Page'): Promise<Uint8Array> =>
  makePdf(Array.from({ length: n }, (_, i) => ({ lines: [`${tag} ${i + 1}`], size: [400 + i * 10, 600] as [number, number] })))

/** Width of each page, rotation of each page. */
export async function shape(bytes: Uint8Array): Promise<{ widths: number[]; heights: number[]; rotations: number[] }> {
  const doc = await PDFDocument.load(bytes)
  const pages = doc.getPages()
  return { widths: pages.map((p) => p.getWidth()), heights: pages.map((p) => p.getHeight()), rotations: pages.map((p) => p.getRotation().angle) }
}

/** The text of each page, as pdf.js reads it, in page order. */
export async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  return (await extractText(bytes)).map((p) => p.text)
}

/**
 * Everything written in the file, decoded: every stream after its filters, and every string in every object, as
 * text. Used to prove a secret is not in the file at all, not only that no reader shows it.
 */
export async function everything(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const parts: string[] = []
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      parts.push(Buffer.from(decodePDFRawStream(obj).decode()).toString('latin1'))
      parts.push(obj.dict.toString())
    } else parts.push(obj.toString())
  }
  parts.push(Buffer.from(bytes).toString('latin1'))
  return parts.join('\n')
}

/** True when `secret` is anywhere in the file: as plain text, as the hex string pdf-lib writes for it, or as UTF-16. */
export async function fileHolds(bytes: Uint8Array, secret: string): Promise<boolean> {
  const all = (await everything(bytes)).toLowerCase()
  const hex = Buffer.from(secret, 'latin1').toString('hex')
  const utf16 = Buffer.from(secret, 'utf16le').swap16().toString('hex')
  if (all.includes(secret.toLowerCase()) || all.includes(hex) || all.includes(utf16)) return true
  // Strings in dictionaries, decoded (a title in UTF-16, say).
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  const walk = (o: unknown): boolean => {
    if (o instanceof PDFString || o instanceof PDFHexString) return o.decodeText().toLowerCase().includes(secret.toLowerCase())
    if (o instanceof PDFDict) return o.entries().some(([, v]) => walk(v))
    if (o instanceof PDFArray) return o.asArray().some(walk)
    if (o instanceof PDFRawStream) return walk(o.dict)
    return false
  }
  for (const [, obj] of doc.context.enumerateIndirectObjects()) if (walk(obj)) return true
  return false
}

/** The picture a renderer would return: white, with the marked boxes (PDF points) painted black at `scale` pixels per point. */
export function renderWithMarks(width: number, height: number, scale: number, marks: Rect[]): { png: Uint8Array; widthPx: number; heightPx: number } {
  const widthPx = Math.round(width * scale)
  const heightPx = Math.round(height * scale)
  const boxes = marks.map((r) => ({ x: r.x * scale, y: (height - r.y - r.h) * scale, w: r.w * scale, h: r.h * scale }))
  return { png: png(widthPx, heightPx, boxes), widthPx, heightPx }
}

// Reduce file size, as Acrobat's PDF Optimizer does for most files: pictures larger than the pages need are made
// smaller and saved as JPEG, page thumbnails are dropped, objects nothing uses are removed, and the file is written with
// object streams. Re-encoding a picture needs a canvas, so the caller hands in `reencode` (the renderer's); this module
// decides which pictures to touch and puts the results back, so its rules can be tested anywhere.
//
// Left as they are: CMYK and other colour spaces, pictures with a /Decode array or a mask (/Mask, /ImageMask),
// JPEG 2000, JBIG2 and fax pictures, Flate pictures with a predictor or other than 8 bits, and any picture whose new
// version would not be smaller.

import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib'
import { unzlibSync } from 'fflate'
import { loadPdf } from './load'
import { pruneUnreachable } from './prune'

/** A picture to make smaller: JPEG bytes as they are, or raw 8-bit pixels (1 or 3 per pixel), and the most it may be. */
export interface ImageJob {
  kind: 'jpeg' | 'raw'
  bytes: Uint8Array
  width: number
  height: number
  components: 1 | 3
  maxWidth: number
  maxHeight: number
  /** JPEG quality, 0 to 1. */
  quality: number
}

/** Makes a picture smaller: JPEG bytes and the new size, or null to leave it. */
export type Reencode = (job: ImageJob) => Promise<{ bytes: Uint8Array; width: number; height: number } | null>

export interface OptimizeOptions {
  /** The most pixels per inch a picture keeps, measured against the largest page. 150 by default. */
  dpi?: number
  /** JPEG quality for pictures made smaller, 0 to 1. 0.75 by default. */
  quality?: number
  reencode: Reencode
}

export interface OptimizeResult {
  bytes: Uint8Array
  before: number
  after: number
  /** How many pictures were made smaller. */
  images: number
}

const name = (d: PDFDict, key: string): string | null => {
  const v = d.lookup(PDFName.of(key))
  return v instanceof PDFName ? v.decodeText() : null
}
const num = (d: PDFDict, key: string): number | null => {
  const v = d.lookup(PDFName.of(key))
  return v instanceof PDFNumber ? v.asNumber() : null
}

/** The colour components of a picture's colour space: 1 or 3 for the spaces this module re-encodes, else null. */
function components(d: PDFDict): 1 | 3 | null {
  const cs = d.lookup(PDFName.of('ColorSpace'))
  if (cs instanceof PDFName) return cs.decodeText() === 'DeviceRGB' ? 3 : cs.decodeText() === 'DeviceGray' ? 1 : null
  // An ICC profile with 1 or 3 components draws as grey or RGB.
  if (cs instanceof PDFArray && cs.size() === 2 && cs.lookup(0) instanceof PDFName && (cs.lookup(0) as PDFName).decodeText() === 'ICCBased') {
    const icc = cs.lookup(1)
    const n = icc instanceof PDFRawStream ? num(icc.dict, 'N') : null
    return n === 3 ? 3 : n === 1 ? 1 : null
  }
  return null
}

/** The single filter a stream uses, or 'none'; null for a chain of filters (left alone). */
function filterOf(d: PDFDict): string | null {
  const f = d.lookup(PDFName.of('Filter'))
  if (!f) return 'none'
  if (f instanceof PDFName) return f.decodeText()
  if (f instanceof PDFArray && f.size() === 1 && f.lookup(0) instanceof PDFName) return (f.lookup(0) as PDFName).decodeText()
  return null
}

export async function optimizePdf(input: Uint8Array, opts: OptimizeOptions): Promise<OptimizeResult> {
  const doc = await loadPdf(input)
  const ctx = doc.context
  const dpi = opts.dpi ?? 150
  const quality = opts.quality ?? 0.75
  // The largest page, either way round, so a picture never ends up too small for any page it could fill.
  let side = 0
  for (const p of doc.getPages()) {
    const { width, height } = p.getSize()
    side = Math.max(side, width, height)
  }
  const maxPx = Math.max(1, Math.round((side / 72) * dpi))

  let images = 0
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || name(obj.dict, 'Subtype') !== 'Image') continue
    const d = obj.dict
    const width = num(d, 'Width') ?? 0
    const height = num(d, 'Height') ?? 0
    const comps = components(d)
    const filter = filterOf(d)
    if (!width || !height || !comps || d.has(PDFName.of('Mask')) || d.has(PDFName.of('Decode')) || d.lookup(PDFName.of('ImageMask'))?.toString() === 'true') continue
    if (width <= maxPx && height <= maxPx) continue
    let job: ImageJob | null = null
    if (filter === 'DCTDecode') job = { kind: 'jpeg', bytes: obj.contents, width, height, components: comps, maxWidth: maxPx, maxHeight: maxPx, quality }
    else if ((filter === 'FlateDecode' || filter === 'none') && num(d, 'BitsPerComponent') === 8 && !d.has(PDFName.of('DecodeParms'))) {
      let raw: Uint8Array
      try {
        raw = filter === 'none' ? obj.contents : unzlibSync(obj.contents)
      } catch {
        continue
      }
      if (raw.length < width * height * comps) continue
      job = { kind: 'raw', bytes: raw, width, height, components: comps, maxWidth: maxPx, maxHeight: maxPx, quality }
    }
    if (!job) continue
    const out = await opts.reencode(job).catch(() => null)
    if (!out || out.bytes.length >= obj.contents.length) continue
    // The same picture, smaller: its dictionary keeps everything but what describes the pixels.
    const dict = d.clone(ctx)
    for (const k of ['Filter', 'DecodeParms', 'Length', 'Width', 'Height', 'BitsPerComponent', 'ColorSpace']) dict.delete(PDFName.of(k))
    dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'))
    dict.set(PDFName.of('Width'), PDFNumber.of(out.width))
    dict.set(PDFName.of('Height'), PDFNumber.of(out.height))
    dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8))
    dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'))
    dict.set(PDFName.of('Length'), PDFNumber.of(out.bytes.length))
    ctx.assign(ref as PDFRef, PDFRawStream.of(dict, out.bytes))
    images++
  }
  // Page thumbnails: every reader draws its own.
  for (const p of doc.getPages()) p.node.delete(PDFName.of('Thumb'))
  pruneUnreachable(doc)
  const bytes = await doc.save({ useObjectStreams: true })
  return { bytes, before: input.length, after: bytes.length, images }
}

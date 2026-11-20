// Page operations: merge, split, rotate, delete, move, insert, extract. Bytes in, bytes out; the input is never
// changed. Page numbers start at 1. `applyPageOps` runs the pdf_pages op list; the single functions below it are
// the same operations one at a time.
//
// Copying pages with pdf-lib carries each page's content, resources and annotations, but not the source file's
// outline, form field tree or page labels, so merge, split and extract start fresh files without them. Rotate,
// delete, move and the inserts edit the one file in place and keep everything else in it.

import { PDFDocument, degrees } from 'pdf-lib'
import { PdfError } from './errors'
import { writeOutlineInto, type OutlineItem } from './finish'
import { displaySize, loadPdf, newPdf } from './load'
import { readOutline } from './outline'
import { parsePageRanges, resolvePages, unique } from './pageRanges'
import type { PageSpec, Rect } from './types'

export { parsePageRanges, resolvePages, formatPageRanges } from './pageRanges'

/** Named sizes in points (1/72 inch), portrait. */
export const PAGE_SIZES = {
  letter: [612, 792],
  a4: [595.28, 841.89],
  legal: [612, 1008]
} as const

/** A blank page's size: a name, [width, height] in points, or { width, height }. */
export type BlankSize = keyof typeof PAGE_SIZES | [number, number] | { width: number; height: number }

export interface MergeInput {
  bytes: Uint8Array
  /** Which pages to take, in the order to take them. Default: all. Ignored for a picture. */
  pages?: PageSpec
  /** The file's name, for its entry in the merged outline. */
  name?: string
}

export interface MergeOptions {
  /** Called after each input is added, with how many are done and how many there are. A throw stops the merge. */
  onStep?: (done: number, total: number) => void | Promise<void>
  /** Keep each PDF's outline, under one entry per file. */
  outlines?: boolean
}

const isPng = (b: Uint8Array): boolean => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
const isJpeg = (b: Uint8Array): boolean => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff

/** True when the bytes are a PNG or a JPG picture rather than a PDF. */
export const isImageFile = (b: Uint8Array): boolean => isPng(b) || isJpeg(b)

/** The longest side a page may have, in points (the PDF limit most readers keep to). */
const MAX_SIDE = 14400

/** Adds one page the size of the picture (1 pixel is 0.75 point, scaled down if it would pass the limit). */
async function addImagePage(out: PDFDocument, image: Uint8Array, what: string): Promise<void> {
  if (!isImageFile(image)) throw new PdfError('input', `${what} isn't a PNG or JPG picture or a PDF; use PNG, JPG or PDF files.`)
  let picture
  try {
    picture = isPng(image) ? await out.embedPng(image) : await out.embedJpg(image)
  } catch {
    throw new PdfError('input', `LeafWorks can't read ${what}; use a PNG or JPG that opens in another program.`)
  }
  const fit = Math.min(1, MAX_SIDE / (Math.max(picture.width, picture.height) * 0.75))
  const [w, h] = [picture.width * 0.75 * fit, picture.height * 0.75 * fit]
  out.addPage([w, h]).drawImage(picture, { x: 0, y: 0, width: w, height: h })
}

/** A new PDF with one page per picture, each page the size of its picture. */
export async function fromImages(images: Uint8Array[]): Promise<Uint8Array> {
  if (images.length === 0) throw new PdfError('input', 'Add at least one picture.')
  const out = await newPdf()
  for (let i = 0; i < images.length; i++) await addImagePage(out, images[i], images.length > 1 ? `picture ${i + 1}` : 'the picture')
  return out.save()
}

/** The pdf_pages operations, as the agent tools write them (insert_from has its file already read into bytes). */
export type PageOp =
  | { op: 'rotate'; pages: PageSpec; degrees: number }
  | { op: 'delete'; pages: PageSpec }
  | { op: 'move'; pages: PageSpec; before: number }
  | { op: 'insert_blank'; before: number; size?: BlankSize }
  | { op: 'insert_from'; before: number; bytes: Uint8Array; pages?: PageSpec }

// ---------------------------------------------------------------- in-place steps

/** Checks that `before` is a page number, or one past the last page, and returns it. */
function checkBefore(before: number, pageCount: number): number {
  if (!Number.isInteger(before) || before < 1 || before > pageCount + 1) {
    throw new PdfError(
      'pages',
      `Can't put pages before page ${before}; the PDF has ${pageCount} page${pageCount === 1 ? '' : 's'}, ` +
        `so use 1 to ${pageCount + 1} (${pageCount + 1} is the end).`
    )
  }
  return before
}

function rotateIn(doc: PDFDocument, pages: PageSpec, by: number): void {
  if (!Number.isInteger(by) || by % 90 !== 0) {
    throw new PdfError('input', `Rotate by a multiple of 90 degrees (for example 90, 180 or -90), not ${by}.`)
  }
  const list = doc.getPages()
  for (const n of unique(resolvePages(pages, list.length))) {
    const page = list[n - 1]
    const turned = (((page.getRotation().angle + by) % 360) + 360) % 360
    page.setRotation(degrees(turned))
  }
}

/**
 * pdf-lib keeps a list of the pages that removePage forgets to refresh, so getPages() would still list the pages
 * just deleted. This drops the list. (It touches a private field; pdf-lib is pinned to 1.17.1.)
 */
function refreshPages(doc: PDFDocument): void {
  const cache = (doc as unknown as { pageCache?: { invalidate?: () => void } }).pageCache
  if (!cache?.invalidate) {
    throw new PdfError('broken', "LeafWorks can't edit pages with this version of its PDF library; update LeafWorks.")
  }
  cache.invalidate()
}

function deleteIn(doc: PDFDocument, pages: PageSpec): void {
  const count = doc.getPageCount()
  const gone = unique(resolvePages(pages, count)).sort((a, b) => b - a)
  if (gone.length >= count) throw new PdfError('pages', "Can't delete every page; keep at least one.")
  for (const n of gone) doc.removePage(n - 1)
  refreshPages(doc)
}

/** Puts the pages in a new order: `order` lists the old page numbers, one each. */
function reorderIn(doc: PDFDocument, order: number[]): void {
  const pages = doc.getPages()
  for (let i = pages.length - 1; i >= 0; i--) doc.removePage(i)
  for (const n of order) doc.addPage(pages[n - 1]) // adding refreshes the page list
}

function moveIn(doc: PDFDocument, pages: PageSpec, before: number): void {
  const count = doc.getPageCount()
  const moved = unique(resolvePages(pages, count))
  checkBefore(before, count)
  const set = new Set(moved)
  const rest: number[] = []
  for (let n = 1; n <= count; n++) if (!set.has(n)) rest.push(n)
  // The moved pages land where the page numbered `before` was, counting only the pages that stay.
  const at = rest.filter((n) => n < before).length
  reorderIn(doc, [...rest.slice(0, at), ...moved, ...rest.slice(at)])
}

function blankSize(doc: PDFDocument, before: number, size?: BlankSize): [number, number] {
  if (size === undefined) {
    // Same size as the page it sits beside: the one it goes before, or the last page when it goes at the end.
    const pages = doc.getPages()
    const beside = pages[Math.min(before, pages.length) - 1]
    const s = displaySize(beside)
    return [s.width, s.height]
  }
  const pair: unknown = typeof size === 'string' ? PAGE_SIZES[size] : Array.isArray(size) ? size : [size?.width, size?.height]
  const [w, h] = (Array.isArray(pair) ? pair : []) as unknown[]
  if (typeof w !== 'number' || typeof h !== 'number' || !(w > 0 && h > 0 && w <= 14400 && h <= 14400)) {
    throw new PdfError('input', 'Give the blank page a size: letter, a4, legal, or width and height in points.')
  }
  return [w, h]
}

function insertBlankIn(doc: PDFDocument, before: number, size?: BlankSize): void {
  checkBefore(before, doc.getPageCount())
  doc.insertPage(before - 1, blankSize(doc, before, size))
}

async function insertFromIn(doc: PDFDocument, before: number, other: Uint8Array, pages?: PageSpec): Promise<void> {
  checkBefore(before, doc.getPageCount())
  const src = await loadPdf(other, 'you are inserting from')
  const picks = pages === undefined ? src.getPageIndices() : resolvePages(pages, src.getPageCount()).map((n) => n - 1)
  const copies = await doc.copyPages(src, picks)
  copies.forEach((page, i) => doc.insertPage(before - 1 + i, page))
}

// ---------------------------------------------------------------- the op list

async function runOp(doc: PDFDocument, op: PageOp): Promise<void> {
  switch (op.op) {
    case 'rotate':
      return rotateIn(doc, op.pages, op.degrees)
    case 'delete':
      return deleteIn(doc, op.pages)
    case 'move':
      return moveIn(doc, op.pages, op.before)
    case 'insert_blank':
      return insertBlankIn(doc, op.before, op.size)
    case 'insert_from':
      return insertFromIn(doc, op.before, op.bytes, op.pages)
    default:
      throw new PdfError(
        'input',
        `Unknown page operation "${String((op as { op?: unknown }).op)}"; use rotate, delete, move, insert_blank or insert_from.`
      )
  }
}

/**
 * Runs the operations in order. Page numbers in each one refer to the document as it is at that step, after the
 * steps before it. A failing step names itself ("Step 2 (move): ...") when there is more than one.
 */
export async function applyPageOps(bytes: Uint8Array, ops: PageOp[]): Promise<Uint8Array> {
  if (ops.length === 0) throw new PdfError('input', 'No page operations given; add at least one.')
  const doc = await loadPdf(bytes)
  for (let i = 0; i < ops.length; i++) {
    try {
      await runOp(doc, ops[i])
    } catch (e) {
      if (e instanceof PdfError && ops.length > 1) throw new PdfError(e.code, `Step ${i + 1} (${ops[i].op}): ${e.message}`)
      throw e
    }
  }
  return doc.save()
}

async function edit(bytes: Uint8Array, change: (doc: PDFDocument) => void | Promise<void>): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  await change(doc)
  return doc.save()
}

/** Turns pages by a multiple of 90 degrees (clockwise when positive), on top of any turn they already have. */
export const rotate = (bytes: Uint8Array, pages: PageSpec, by: number): Promise<Uint8Array> =>
  edit(bytes, (doc) => rotateIn(doc, pages, by))

/** Removes pages. At least one page must be left. */
export const deletePages = (bytes: Uint8Array, pages: PageSpec): Promise<Uint8Array> =>
  edit(bytes, (doc) => deleteIn(doc, pages))

/**
 * Moves pages, in the order given, to sit before page `before` as the document is now (the page count plus one
 * means the end).
 */
export const movePages = (bytes: Uint8Array, pages: PageSpec, before: number): Promise<Uint8Array> =>
  edit(bytes, (doc) => moveIn(doc, pages, before))

/** Adds an empty page before page `before` (count + 1 for the end). Without a size it matches its neighbour. */
export const insertBlank = (bytes: Uint8Array, before: number, size?: BlankSize): Promise<Uint8Array> =>
  edit(bytes, (doc) => insertBlankIn(doc, before, size))

/** Adds pages from another PDF (all of them, or `pages`) before page `before` (count + 1 for the end). */
export const insertFrom = (bytes: Uint8Array, before: number, otherBytes: Uint8Array, pages?: PageSpec): Promise<Uint8Array> =>
  edit(bytes, (doc) => insertFromIn(doc, before, otherBytes, pages))

/** A new PDF of just these pages, in the order given. */
export async function extract(bytes: Uint8Array, pages: PageSpec): Promise<Uint8Array> {
  const src = await loadPdf(bytes)
  const picks = resolvePages(pages, src.getPageCount()).map((n) => n - 1)
  const out = await newPdf()
  for (const page of await out.copyPages(src, picks)) out.addPage(page)
  return out.save()
}

/** One new PDF per range, in the order given: split(bytes, ['1-3', '4-9']). */
export async function split(bytes: Uint8Array, ranges: string[]): Promise<Uint8Array[]> {
  if (ranges.length === 0) throw new PdfError('input', 'Give at least one range to split by, for example 1-3.')
  const src = await loadPdf(bytes)
  const out: Uint8Array[] = []
  for (const range of ranges) {
    const picks = parsePageRanges(range, src.getPageCount()).map((n) => n - 1)
    const part = await newPdf()
    for (const page of await part.copyPages(src, picks)) part.addPage(page)
    out.push(await part.save())
  }
  return out
}

/**
 * Joins PDFs in the order given, each whole or limited to its `pages`. A PNG or JPG in the list becomes one page
 * at its own size. With `outlines`, each PDF's bookmarks stay, under one entry named after the file.
 */
export async function merge(inputs: MergeInput[], opts: MergeOptions = {}): Promise<Uint8Array> {
  if (inputs.length === 0) throw new PdfError('input', 'Add at least one PDF to merge.')
  const out = await newPdf()
  const entries: OutlineItem[] = []
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]
    const label = input.name ?? `file ${i + 1}`
    const first = out.getPageCount()
    if (isImageFile(input.bytes)) {
      await addImagePage(out, input.bytes, input.name ?? `file ${i + 1}`)
      entries.push({ title: label, page: first + 1 })
    } else {
      const src = await loadPdf(input.bytes, inputs.length > 1 ? `(${label})` : undefined)
      let picks: number[]
      try {
        picks = input.pages === undefined ? src.getPageIndices() : resolvePages(input.pages, src.getPageCount()).map((n) => n - 1)
      } catch (e) {
        if (e instanceof PdfError && inputs.length > 1) throw new PdfError(e.code, `File ${i + 1}: ${e.message}`)
        throw e
      }
      for (const page of await out.copyPages(src, picks)) out.addPage(page)
      if (opts.outlines) {
        const where = (page: number): number => {
          const k = picks.indexOf(page - 1)
          return k < 0 ? 0 : first + k + 1
        }
        const remap = (items: OutlineItem[]): OutlineItem[] =>
          items.flatMap((it) => {
            const kids = remap(it.children ?? [])
            const page = where(it.page)
            return page > 0 ? [{ title: it.title, page, ...(kids.length ? { children: kids } : {}) }] : kids
          })
        const children = remap(await readOutline(input.bytes).catch(() => []))
        entries.push({ title: label, page: first + 1, ...(children.length ? { children } : {}) })
      }
    }
    await opts.onStep?.(i + 1, inputs.length)
  }
  // One entry per file, whether or not the file has bookmarks of its own.
  if (opts.outlines && entries.length) writeOutlineInto(out, entries)
  return out.save()
}

// ---------------------------------------------------------------- replace and crop

/**
 * Swaps pages `pages` of the PDF for pages `otherPages` of another PDF (all of its pages by default). The two
 * lists need not be the same length. The replaced pages are removed from the file, not hidden.
 */
export async function replacePages(bytes: Uint8Array, pages: PageSpec, otherBytes: Uint8Array, otherPages?: PageSpec): Promise<Uint8Array> {
  const doc = await loadPdf(bytes)
  const gone = unique(resolvePages(pages, doc.getPageCount())).sort((a, b) => a - b)
  if (gone.length === 0) throw new PdfError('pages', 'No pages to replace; write pages like 2-3.')
  const before = gone[0]
  const src = await loadPdf(otherBytes, 'you are replacing with')
  const picks = otherPages === undefined ? src.getPageIndices() : resolvePages(otherPages, src.getPageCount()).map((n) => n - 1)
  if (picks.length === 0) throw new PdfError('pages', 'No replacement pages; write pages like 1-2.')
  const copies = await doc.copyPages(src, picks)
  copies.forEach((page, i) => doc.insertPage(before - 1 + i, page))
  const shifted = gone.map((n) => n + copies.length)
  for (const n of [...shifted].sort((a, b) => b - a)) doc.removePage(n - 1)
  refreshPages(doc)
  return doc.save()
}

/**
 * Sets the crop box of pages to `box` (in the page's own coordinates). Cropping hides what lies outside the box;
 * it does not remove it, and anyone can undo the crop.
 */
export async function cropPages(bytes: Uint8Array, pages: PageSpec, box: Rect): Promise<Uint8Array> {
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite) || !(box.w > 0 && box.h > 0)) {
    throw new PdfError('input', 'The crop box must have a width and a height above zero.')
  }
  const doc = await loadPdf(bytes)
  const list = doc.getPages()
  for (const n of unique(resolvePages(pages, list.length))) {
    const media = list[n - 1].getMediaBox()
    const [x0, y0] = [Math.max(box.x, media.x), Math.max(box.y, media.y)]
    const [x1, y1] = [Math.min(box.x + box.w, media.x + media.width), Math.min(box.y + box.h, media.y + media.height)]
    if (!(x1 > x0 && y1 > y0)) throw new PdfError('input', `The crop box is outside page ${n}; keep it inside the page.`)
    list[n - 1].setCropBox(x0, y0, x1 - x0, y1 - y0)
  }
  return doc.save()
}

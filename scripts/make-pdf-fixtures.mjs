// Makes the small PDFs in tests/fixtures/pdf/ with pdf-lib, so they can be rebuilt and nobody edits them by hand.
//
//   node scripts/make-pdf-fixtures.mjs               writes text.pdf form.pdf scanned.pdf broken.pdf encrypted.pdf
//   node scripts/make-pdf-fixtures.mjs --big [file]  writes big.pdf (300 pages) to the OS temp folder, or to `file`
//
// big.pdf is never committed: the tests build it in memory (buildBigPdf) or with --big. Output is the same on
// every run (fixed dates, standard fonts only), and tests/unit/pdf/fixtures.test.ts checks the committed files
// still match what this script makes.
//
// pdf-lib can't encrypt, so encrypted.pdf is made here: the file is built with pdf-lib, then every string and
// stream is encrypted with RC4 (128-bit, standard security handler revision 3) using node:crypto. The user
// password is "press".
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFRawStream, PDFString, StandardFonts, rgb } from 'pdf-lib'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATE = new Date('2026-01-02T03:04:05Z')

/** The lines on each page of text.pdf, so tests know what to look for. */
export const TEXT_PAGES = [
  ['Field Notes', 'The quick brown fox jumps over the lazy dog.', 'Alpha paragraph: this page is about foxes and dogs.'],
  ['Contact Sheet', 'Name: Jane Q. Public', 'Address: 12 Elm Street, Springfield', 'Secret code: TANGO-4471'],
  ['Closing Page', 'Third page. Nothing secret here.', 'The end of the fixture.']
]

async function fixtureDoc(title) {
  const doc = await PDFDocument.create({ updateMetadata: false })
  doc.setTitle(title)
  doc.setAuthor('Fixture Author')
  doc.setSubject('Test file')
  doc.setKeywords(['press', 'fixture'])
  doc.setCreator('Press fixtures')
  doc.setProducer('pdf-lib')
  doc.setCreationDate(DATE)
  doc.setModificationDate(DATE)
  return doc
}

/** Three Letter pages of Helvetica text. */
export async function buildTextPdf() {
  const doc = await fixtureDoc('Text fixture')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  for (const lines of TEXT_PAGES) {
    const page = doc.addPage([612, 792])
    page.drawText(lines[0], { x: 72, y: 700, size: 22, font: bold })
    lines.slice(1).forEach((line, i) => page.drawText(line, { x: 72, y: 660 - i * 24, size: 12, font }))
  }
  return doc.save({ useObjectStreams: false })
}

/** One page with a field of each kind: text, multiline text, checkbox, radio group, dropdown, option list, button, signature. */
export async function buildFormPdf() {
  const doc = await fixtureDoc('Form fixture')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([612, 792])
  const form = doc.getForm()
  const label = (text, y) => page.drawText(text, { x: 72, y: y + 4, size: 11, font })
  label('Full name', 700)
  form.createTextField('Full Name').addToPage(page, { x: 180, y: 696, width: 250, height: 22 })
  label('Notes', 650)
  const notes = form.createTextField('Notes')
  notes.enableMultiline()
  notes.addToPage(page, { x: 180, y: 600, width: 250, height: 60 })
  label('I agree', 570)
  form.createCheckBox('Agree').addToPage(page, { x: 180, y: 566, width: 18, height: 18 })
  label('Colour', 530)
  const colour = form.createRadioGroup('Colour')
  ;['Red', 'Green', 'Blue'].forEach((option, i) => colour.addOptionToPage(option, page, { x: 180 + i * 60, y: 526, width: 18, height: 18 }))
  label('Country', 490)
  const country = form.createDropdown('Country')
  country.addOptions(['Canada', 'France', 'Japan'])
  country.addToPage(page, { x: 180, y: 486, width: 160, height: 22 })
  label('Skills', 440)
  const skills = form.createOptionList('Skills')
  skills.addOptions(['Welding', 'Typing', 'Piloting'])
  skills.enableMultiselect()
  skills.addToPage(page, { x: 180, y: 400, width: 160, height: 60 })
  form.createButton('Submit').addToPage('Submit', page, { x: 180, y: 350, width: 80, height: 24 })
  label('Signature', 300)
  // pdf-lib has no way to make a signature field, so write its dictionary.
  const ctx = doc.context
  const sig = ctx.register(
    ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFHexString.fromText('Signature'), Rect: [180, 290, 430, 330], F: 4, P: page.ref })
  )
  form.acroForm.addField(sig)
  page.node.addAnnot(sig)
  return doc.save({ useObjectStreams: false })
}

// ---------------------------------------------------------------- pictures

const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  let crc = -1
  for (let i = 4; i < 8 + data.length; i++) crc = CRC[(crc ^ out[i]) & 0xff] ^ (crc >>> 8)
  out.writeInt32BE(crc ^ -1, 8 + data.length)
  return out
}

/** An RGB PNG; `pixel(x, y)` returns [r, g, b]. */
function png(width, height, pixel) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3)
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return new Uint8Array(Buffer.concat([sig, chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

/** Two Letter pages that are pictures only: no text at all. */
export async function buildScannedPdf() {
  const doc = await fixtureDoc('Scanned fixture')
  for (let n = 0; n < 2; n++) {
    const image = await doc.embedPng(png(120, 156, (x, y) => [(x * 2 + n * 90) & 255, (y * 2) & 255, ((x + y) * 3) & 255]))
    doc.addPage([612, 792]).drawImage(image, { x: 0, y: 0, width: 612, height: 792 })
  }
  return doc.save({ useObjectStreams: false })
}

/** The first 60 percent of a PDF: the end of the file, with the cross-reference table, is missing. */
export function buildBrokenPdf(whole) {
  return whole.slice(0, Math.floor(whole.length * 0.6))
}

/** A long file: `Page N of M` on every page. */
export async function buildBigPdf(pages = 300) {
  const doc = await fixtureDoc('Big fixture')
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (let n = 1; n <= pages; n++) {
    const page = doc.addPage([612, 792])
    page.drawText(`Page ${n} of ${pages}`, { x: 72, y: 700, size: 18, font })
    for (let i = 0; i < 30; i++) page.drawText(`Line ${i + 1} of page ${n}: the quick brown fox jumps over the lazy dog.`, { x: 72, y: 660 - i * 18, size: 10, font, color: rgb(0.1, 0.1, 0.1) })
  }
  return doc.save({ useObjectStreams: false })
}

// ---------------------------------------------------------------- encryption (RC4, 128 bit)

const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex')
const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest()

function rc4(key, data) {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i)
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255
    ;[s[i], s[j]] = [s[j], s[i]]
  }
  const out = Buffer.alloc(data.length)
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255
    j = (j + s[i]) & 255
    ;[s[i], s[j]] = [s[j], s[i]]
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255]
  }
  return out
}

const xorKey = (key, i) => Buffer.from(key.map((b) => b ^ i))
const padded = (password) => Buffer.concat([Buffer.from(password, 'latin1'), PAD]).subarray(0, 32)

/** PDF 1.7 algorithms 3.2 (key), 3.3 (O) and 3.5 (U) for revision 3, 128-bit keys. */
function securityData(user, owner, id) {
  const P = -4
  let ownerKey = md5(padded(owner))
  for (let i = 0; i < 50; i++) ownerKey = md5(ownerKey)
  let O = rc4(ownerKey.subarray(0, 16), padded(user))
  for (let i = 1; i <= 19; i++) O = rc4(xorKey(ownerKey.subarray(0, 16), i), O)
  const p = Buffer.alloc(4)
  p.writeInt32LE(P)
  let key = md5(padded(user), O, p, id)
  for (let i = 0; i < 50; i++) key = md5(key.subarray(0, 16))
  key = key.subarray(0, 16)
  let U = rc4(key, md5(PAD, id))
  for (let i = 1; i <= 19; i++) U = rc4(xorKey(key, i), U)
  return { P, O, U: Buffer.concat([U, Buffer.alloc(16)]), key }
}

/** The key for one object: MD5 of the file key plus the object and generation numbers. */
function objectKey(key, num, gen) {
  const tail = Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255])
  return md5(key, tail).subarray(0, 16)
}

function encryptValue(value, key) {
  if (value instanceof PDFString || value instanceof PDFHexString) {
    return PDFHexString.of(rc4(key, value.asBytes()).toString('hex'))
  }
  if (value instanceof PDFArray) {
    for (let i = 0; i < value.size(); i++) value.set(i, encryptValue(value.get(i), key))
  } else if (value instanceof PDFDict) {
    for (const [name, item] of value.entries()) value.set(name, encryptValue(item, key))
  }
  return value
}

/** A two-page PDF that needs the password "press" to open. */
export async function buildEncryptedPdf(password = 'press') {
  const doc = await PDFDocument.load(await buildTextPdf(), { updateMetadata: false })
  const ctx = doc.context
  const id = createHash('md5').update('press fixture').digest()
  const { P, O, U, key } = securityData(password, `${password}-owner`, id)
  for (const [ref, object] of ctx.enumerateIndirectObjects()) {
    const k = objectKey(key, ref.objectNumber, ref.generationNumber)
    if (object instanceof PDFRawStream) {
      encryptValue(object.dict, k)
      object.contents = new Uint8Array(rc4(k, object.contents))
    } else encryptValue(object, k)
  }
  const encrypt = ctx.register(
    ctx.obj({ Filter: 'Standard', V: 2, R: 3, Length: 128, P, O: PDFHexString.of(O.toString('hex')), U: PDFHexString.of(U.toString('hex')) })
  )
  ctx.trailerInfo.Encrypt = encrypt
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(id.toString('hex')), PDFHexString.of(id.toString('hex'))])
  return doc.save({ useObjectStreams: false })
}

/** Every committed fixture, by file name. */
export async function buildAll() {
  const text = await buildTextPdf()
  return {
    'text.pdf': text,
    'form.pdf': await buildFormPdf(),
    'scanned.pdf': await buildScannedPdf(),
    'broken.pdf': buildBrokenPdf(text),
    'encrypted.pdf': await buildEncryptedPdf()
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--big') {
    const out = args[1] ? path.resolve(args[1]) : path.join(tmpdir(), 'press-big.pdf')
    writeFileSync(out, await buildBigPdf())
    console.log(out)
    return
  }
  const dir = path.join(root, 'tests', 'fixtures', 'pdf')
  mkdirSync(dir, { recursive: true })
  for (const [name, bytes] of Object.entries(await buildAll())) {
    writeFileSync(path.join(dir, name), bytes)
    console.log(`${name}  ${bytes.length} bytes`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()

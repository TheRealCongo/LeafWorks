// Every writer of an edited PDF/A copy keeps the claim true: the copy passes the PDF/A-2 check, or it makes no claim
// and the outcome says why. A claim taken out on purpose (Remove hidden information, a password) stays out. The agent
// tools and the command line have their own cases in tests/unit/agent/pdfTools.test.ts and tests/unit/cli/run.test.ts.
import forge from 'node-forge'
import { PDFDocument, PDFName } from 'pdf-lib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addAnnotations, markRedactions, readRedactionMarks } from '@shared/pdf/annotate'
import { runActionFile, type BatchStep } from '@shared/pdf/batch'
import { signPdf } from '@shared/pdf/certSign'
import { setFontSource } from '@shared/pdf/fonts'
import { claimNote, keepClaim, keepInputClaim, keepRedactedClaim } from '@shared/pdf/pdfaConvert'
import { writeProperties } from '@shared/pdf/properties'
import { applyRedactions } from '@shared/pdf/redact'
import { sanitize, SANITIZE_DEFAULTS } from '@shared/pdf/sanitize'
import { protectPdf } from '@shared/pdf/security'
import { importNotes } from '@shared/review/pdfNotes'
import { BUNDLED, memorySource } from './fontHelpers'
import { pdfFixture, renderWithMarks } from './helpers'
import { expectNoClaim, expectPdfA, withClaim, xmpText } from './pdfaClaim'

beforeAll(() => setFontSource(memorySource(BUNDLED)))
afterAll(() => setFontSource(null))

const ctx = { fileName: 'a.pdf' }
const note = { kind: 'note' as const, page: 1, rect: { x: 72, y: 600, w: 20, h: 20 }, text: 'Checked.' }

/** A page drawn with a font that isn't in the file and has no substitute, claiming PDF/A-2b. */
async function rareFont(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false })
  const page = doc.addPage([400, 400])
  const c = doc.context
  page.node.set(PDFName.of('Contents'), c.register(c.flateStream('BT /F1 14 Tf 40 300 Td (Rare font) Tj ET')))
  page.node.set(PDFName.of('Resources'), c.obj({ Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'ZzRareDisplay' } } }))
  return withClaim(await doc.save())
}

describe('keepClaim', () => {
  it('leaves a file that made no claim alone', async () => {
    const text = pdfFixture('text.pdf')
    expect(await keepClaim(text, null)).toEqual({ bytes: text, outcome: null })
    expect(await keepInputClaim(text, text)).toEqual({ bytes: text, outcome: null })
  })

  it('makes an edited copy PDF/A-2b again, also for a claim with no level', async () => {
    const edited = await addAnnotations(await withClaim(pdfFixture('text.pdf'), null), [note], { author: 'Test' })
    const r = await keepClaim(edited, 'PDF/A-2')
    expect(r.outcome).toEqual({ kept: true, level: '2b' })
    await expectPdfA(r.bytes, 'keep-no-level.pdf')
    expect(claimNote(r.outcome!, 'a.pdf')).toBe('a.pdf is PDF/A-2b.')
  })

  it('never writes back a claim taken out on purpose, and says a password took it out', async () => {
    const claimed = await withClaim(pdfFixture('text.pdf'))
    const clean = await sanitize(claimed)
    const removed = await keepClaim(clean, 'PDF/A-2b')
    expect(removed).toEqual({ bytes: clean, outcome: { kept: false, why: 'Its document information was removed.' } })
    expect(claimNote(removed.outcome!)).toBe('It is no longer PDF/A: its document information was removed.')
    const locked = await protectPdf(claimed, 'pw')
    expect((await keepClaim(locked, 'PDF/A-2b')).outcome).toEqual({ kept: false, why: "A file with a password can't be PDF/A." })
  })

  it('takes the claim out and says why when something stops PDF/A', async () => {
    const r = await keepInputClaim(await rareFont(), await addAnnotations(await rareFont(), [note], { author: 'Test' }))
    expect(r.outcome).toMatchObject({ kept: false, why: expect.stringContaining('Zz Rare Display') })
    await expectNoClaim(r.bytes)
  })
})

describe('Tools > Actions (runActionFile)', () => {
  it('a stamp, rotate and flatten run keeps a PDF/A file PDF/A', async () => {
    const steps: BatchStep[] = [{ op: 'watermark', text: 'DRAFT' }, { op: 'rotate', degrees: 90 }, { op: 'flatten' }]
    const r = await runActionFile(await withClaim(pdfFixture('form.pdf')), steps, ctx)
    expect(r.pdfa).toEqual({ kept: true, level: '2b' })
    await expectPdfA(r.bytes, 'action-stamp.pdf')
  })

  it('a 2u claim stays 2u', async () => {
    const r = await runActionFile(await withClaim(pdfFixture('text.pdf'), 'U'), [{ op: 'pageNumbers', place: 'footer-center', text: '{page}' }], ctx)
    expect(r.pdfa).toEqual({ kept: true, level: '2u' })
    await expectPdfA(r.bytes, 'action-numbers-2u.pdf', '2u')
  })

  it('Remove hidden information and Protect take the claim out, and nothing puts it back', async () => {
    const claimed = await withClaim(pdfFixture('text.pdf'))
    const clean = await runActionFile(claimed, [{ op: 'sanitize' }], ctx)
    expect(clean.pdfa).toEqual({ kept: false, why: 'Its document information was removed.' })
    await expectNoClaim(clean.bytes)
    const locked = await runActionFile(claimed, [{ op: 'protect' }], { ...ctx, password: 'pw' })
    expect(locked.pdfa).toEqual({ kept: false, why: "A file with a password can't be PDF/A." })
  })

  it('a file that made no claim gets none', async () => {
    const r = await runActionFile(pdfFixture('text.pdf'), [{ op: 'watermark', text: 'X' }], ctx)
    expect(r.pdfa).toBeNull()
    expect(await xmpText(r.bytes)).not.toMatch(/pdfaid:/)
  })
})

describe('Import notes from copies', () => {
  it('the copy with the notes is PDF/A again', async () => {
    const base = await withClaim(pdfFixture('text.pdf'))
    const copy = await addAnnotations(base, [note], { author: 'Reviewer' })
    const found = await importNotes(base, [{ name: 'copy.pdf', bytes: copy }])
    expect(found.added).toBe(1)
    const r = await keepInputClaim(base, found.bytes)
    expect(r.outcome).toEqual({ kept: true, level: '2b' })
    await expectPdfA(r.bytes, 'import-notes.pdf')
  })
})

describe('Properties', () => {
  it('a new title keeps the PDF/A claim (without the old words), so saving makes the file PDF/A again', async () => {
    const doc = await PDFDocument.load(pdfFixture('text.pdf'), { updateMetadata: false })
    const xmp = doc.context.stream('<rdf:Description xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:dc="http://purl.org/dc/elements/1.1/" pdfaid:part="2" pdfaid:conformance="B"><dc:title>Old words</dc:title></rdf:Description>', { Type: 'Metadata', Subtype: 'XML' })
    doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp))
    const titled = await writeProperties(await doc.save(), { title: 'New title' })
    expect(await xmpText(titled)).not.toContain('Old words')
    const r = await keepClaim(titled, 'PDF/A-2b')
    expect(r.outcome).toEqual({ kept: true, level: '2b' })
    await expectPdfA(r.bytes, 'properties.pdf')
  })
})

describe('a redacted copy (Apply redactions)', () => {
  it('is made PDF/A again when the document information is kept', async () => {
    const marked = await markRedactions(await withClaim(pdfFixture('text.pdf')), [{ page: 1, rect: { x: 72, y: 700, w: 200, h: 30 }, reason: 'Test' }], { author: 'Test' })
    const marks = await readRedactionMarks(marked)
    const redacted = await applyRedactions(marked, marks, async (_i, boxes) => renderWithMarks(612, 792, 2, boxes), { removeInfo: false })
    const clean = await sanitize(redacted.bytes, { ...SANITIZE_DEFAULTS, info: false })
    // The redacted copy comes without the claim; keepRedactedClaim takes it from the input and converts again.
    await expectNoClaim(clean)
    const r = await keepRedactedClaim(marked, clean, true)
    expect(r.outcome).toEqual({ kept: true, level: '2b' })
    await expectPdfA(r.bytes, 'redacted.pdf')
    expect(await keepRedactedClaim(marked, clean, false)).toEqual({ bytes: clean, outcome: { kept: false, why: 'Its document information was removed.' } })
  })

  it('never puts back a claim that Remove hidden information took out before the redaction', async () => {
    const cleaned = await sanitize(await withClaim(pdfFixture('text.pdf')))
    const marked = await markRedactions(cleaned, [{ page: 1, rect: { x: 72, y: 700, w: 200, h: 30 }, reason: 'Test' }], { author: 'Test' })
    const redacted = await applyRedactions(marked, await readRedactionMarks(marked), async (_i, boxes) => renderWithMarks(612, 792, 2, boxes), { removeInfo: false })
    const r = await keepRedactedClaim(marked, redacted.bytes, true)
    expect(r.outcome).toBeNull()
    await expectNoClaim(r.bytes)
  })
})

/** A throwaway digital ID: a self-signed RSA certificate and its key in a .pfx with this password. */
function digitalId(password: string): Uint8Array {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86_400_000)
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000)
  const attrs = [{ name: 'commonName', value: 'Ana Ruiz' }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const der = forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' })).getBytes()
  return Uint8Array.from(der, (c) => c.charCodeAt(0))
}

describe('Sign with a digital ID', () => {
  it('makes the edited file PDF/A before signing, so the signed copy still claims it and the check finds no blocker', async () => {
    const edited = await addAnnotations(await withClaim(pdfFixture('text.pdf')), [note], { author: 'Test' })
    const archive = await keepClaim(edited, 'PDF/A-2b')
    expect(archive.outcome).toEqual({ kept: true, level: '2b' })
    const signed = await signPdf(archive.bytes, { p12: digitalId('pw'), password: 'pw', reason: 'Approved' })
    await expectPdfA(signed, 'signed.pdf')
  })
})

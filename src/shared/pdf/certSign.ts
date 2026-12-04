// Certificate (digital ID) signatures: signing a PDF with the key in a .pfx / .p12 file, as Acrobat's "Sign with a
// certificate" does. The signature is a detached PKCS#7 (CMS) over the whole file except its own /Contents
// (SubFilter adbe.pkcs7.detached, ISO 32000-2 12.8), in a signature field appended as an incremental update, so the
// bytes before it stay exactly as they were. Any later change that rewrites the file breaks the signature, so a
// signed copy is saved as it comes out of here.
//
// RSA keys only (node-forge); an EC key is refused in plain words.

import forge from 'node-forge'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from 'pdf-lib'
import { PdfError } from './errors'

/** Room for the signature in /Contents: 16 KiB of DER (a chain of a few certificates fits easily). */
const SIG_BYTES = 16384
const STAR = '**********'

export interface CertSignOptions {
  /** The .pfx / .p12 file. */
  p12: Uint8Array
  password: string
  reason?: string
  location?: string
  date?: Date
}

export interface DigitalId {
  /** The certificate's common name (or the first name it has). */
  name: string
  issuer: string
  validFrom: Date
  validTo: Date
}

const raw = (b: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return s
}

const cn = (attrs: forge.pki.CertificateField[]): string => String(attrs.find((a) => a.shortName === 'CN')?.value ?? attrs[0]?.value ?? 'Unknown')

/** The key, its certificate and the rest of the chain from a .pfx file. Plain-words errors for a wrong password or no key. */
function openP12(p12: Uint8Array, password: string): { key: forge.pki.rsa.PrivateKey; cert: forge.pki.Certificate; chain: forge.pki.Certificate[] } {
  let store: forge.pkcs12.Pkcs12Pfx
  try {
    store = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(raw(p12)), false, password)
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e)
    if (/mac|password/i.test(text)) throw new PdfError('input', "That password didn't open the digital ID. Type it again.")
    if (/oid|unsupported|ec/i.test(text)) throw new PdfError('input', 'LeafWorks can sign with RSA digital IDs; this one uses a kind of key it can\'t use yet.')
    throw new PdfError('input', "That file isn't a digital ID LeafWorks can read (.pfx or .p12).")
  }
  const bags = (type: string): forge.pkcs12.Bag[] => store.getBags({ bagType: type })[type] ?? []
  const keyBag = [...bags(forge.pki.oids.pkcs8ShroudedKeyBag), ...bags(forge.pki.oids.keyBag)].find((b) => b.key)
  const certs = bags(forge.pki.oids.certBag).map((b) => b.cert).filter((c): c is forge.pki.Certificate => !!c)
  if (!keyBag?.key) throw new PdfError('input', 'That digital ID has no private key in it, so it can\'t sign. Export it again with its key.')
  const key = keyBag.key as forge.pki.rsa.PrivateKey
  if (!('n' in key)) throw new PdfError('input', "LeafWorks can sign with RSA digital IDs; this one uses a kind of key it can't use yet.")
  const mine = certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n?.equals(key.n)) ?? certs[0]
  if (!mine) throw new PdfError('input', 'That digital ID has no certificate in it, so it can\'t sign.')
  return { key, cert: mine, chain: certs.filter((c) => c !== mine) }
}

/** Who a digital ID names and how long it is valid, after its password opens it. */
export function readDigitalId(p12: Uint8Array, password: string): DigitalId {
  const { cert } = openP12(p12, password)
  return { name: cn(cert.subject.attributes), issuer: cn(cert.issuer.attributes), validFrom: cert.validity.notBefore, validTo: cert.validity.notAfter }
}

/** Signs the PDF with the digital ID: the bytes it was given, then the signature as an incremental update. */
export async function signPdf(bytes: Uint8Array, opts: CertSignOptions): Promise<Uint8Array> {
  const { key, cert, chain } = openP12(opts.p12, opts.password)
  const date = opts.date ?? new Date()
  if (date < cert.validity.notBefore || date > cert.validity.notAfter) throw new PdfError('input', `This digital ID is only valid from ${cert.validity.notBefore.toLocaleDateString()} to ${cert.validity.notAfter.toLocaleDateString()}.`)
  const doc = await PDFDocument.load(bytes, { forIncrementalUpdate: true, updateMetadata: false })
  const ctx = doc.context
  // The signature dictionary, with room left for the byte ranges and the signature itself.
  const sig = ctx.obj({
    Type: 'Sig',
    Filter: 'Adobe.PPKLite',
    SubFilter: 'adbe.pkcs7.detached',
    ByteRange: [0, PDFName.of(STAR), PDFName.of(STAR), PDFName.of(STAR)],
    Contents: PDFHexString.of('0'.repeat(SIG_BYTES * 2)),
    M: PDFString.fromDate(date),
    Name: PDFString.of(cn(cert.subject.attributes))
  }) as PDFDict
  if (opts.reason) sig.set(PDFName.of('Reason'), PDFString.of(opts.reason))
  if (opts.location) sig.set(PDFName.of('Location'), PDFString.of(opts.location))
  const sigRef = ctx.register(sig)
  // An invisible signature field on the first page (readers list it in their Signatures panel).
  const page = doc.getPage(0)
  const taken = new Set<string>()
  const form = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
  const fields = form?.lookupMaybe(PDFName.of('Fields'), PDFArray)
  for (let i = 0; fields && i < fields.size(); i++) {
    const t = fields.lookupMaybe(i, PDFDict)?.lookup(PDFName.of('T'))
    if (t instanceof PDFString || t instanceof PDFHexString) taken.add(t.decodeText())
  }
  let n = 1
  while (taken.has(`Signature${n}`)) n++
  const widget = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: [0, 0, 0, 0], V: sigRef, T: PDFString.of(`Signature${n}`), F: 132, P: page.ref }))
  page.node.addAnnot(widget)
  if (form) {
    if (fields) fields.push(widget)
    else form.set(PDFName.of('Fields'), ctx.obj([widget]))
    form.set(PDFName.of('SigFlags'), PDFNumber.of(3))
  } else doc.catalog.set(PDFName.of('AcroForm'), ctx.register(ctx.obj({ Fields: [widget], SigFlags: 3 })))
  const out = await doc.commit({ useObjectStreams: false })

  // Where the placeholders landed: the last signature dictionary written is this one.
  const text = new TextDecoder('latin1').decode(out)
  const hex = `<${'0'.repeat(SIG_BYTES * 2)}>`
  const at = text.lastIndexOf(hex)
  const brMatch = [...text.matchAll(/\/ByteRange\s*\[\s*0\s+\/\*{10}\s+\/\*{10}\s+\/\*{10}\s*\]/g)].pop()
  if (at < 0 || !brMatch || brMatch.index === undefined) throw new PdfError('broken', "LeafWorks couldn't place the signature in this PDF. Try another copy.")
  const end = at + hex.length
  const range = [0, at, end, out.length - end]
  const written = `/ByteRange [${range.join(' ')}]`
  if (written.length > brMatch[0].length) throw new PdfError('broken', 'This PDF is too large to sign here.')
  const enc = new TextEncoder()
  out.set(enc.encode(written.padEnd(brMatch[0].length, ' ')), brMatch.index)

  // The signature: a detached CMS over both ranges (SHA-256), with the signing time and the certificate chain.
  const p7 = forge.pkcs7.createSignedData()
  p7.content = forge.util.createBuffer(raw(out.subarray(0, at)) + raw(out.subarray(end)))
  p7.addCertificate(cert)
  for (const c of chain) p7.addCertificate(c)
  p7.addSigner({
    key,
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: date as unknown as string }
    ]
  })
  p7.sign({ detached: true })
  const der = forge.asn1.toDer(p7.toAsn1()).getBytes()
  const sigHex = forge.util.bytesToHex(der)
  if (sigHex.length > SIG_BYTES * 2) throw new PdfError('input', "This digital ID's certificates are too large to fit in the signature.")
  out.set(enc.encode(sigHex.padEnd(SIG_BYTES * 2, '0')), at + 1)
  return out
}

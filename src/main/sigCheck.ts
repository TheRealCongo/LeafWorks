// Checking the certificate signatures in a PDF, offline, the way Acrobat's signature panel does:
//   1. the bytes the signature covers (/ByteRange) still hash to the digest the signer signed;
//   2. the signature over that digest verifies with the signer's certificate;
//   3. the certificate leads, through the certificates in the signature, to a root certificate Windows trusts.
// Revocation lists and OCSP need the network, so they are not checked, and the panel says so.
//
// The CMS (PKCS#7) is read with a small DER reader so the signed attributes are hashed exactly as they are in the
// file; Node's crypto does the hashing, the RSA / RSA-PSS / ECDSA / Ed25519 checks and the certificates.
import { createHash, constants, verify, X509Certificate, type KeyObject } from 'node:crypto'
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFObject } from 'pdf-lib'
import type { SignatureCheck } from '@shared/api'

// ---------------------------------------------------------------- DER

interface Tlv {
  tag: number
  start: number
  body: number
  bodyEnd: number
  end: number
}

function tlv(b: Uint8Array, at: number): Tlv {
  if (at + 2 > b.length) throw new Error('short')
  const tag = b[at]
  let p = at + 1
  let len = b[p++]
  if (len === 0x80) {
    // Indefinite length (BER): the children run to an end-of-contents pair.
    let q = p
    while (!(b[q] === 0 && b[q + 1] === 0)) {
      q = tlv(b, q).end
      if (q + 2 > b.length) throw new Error('short')
    }
    return { tag, start: at, body: p, bodyEnd: q, end: q + 2 }
  }
  if (len & 0x80) {
    const n = len & 0x7f
    if (n > 4) throw new Error('long')
    len = 0
    for (let i = 0; i < n; i++) len = len * 256 + b[p++]
  }
  if (p + len > b.length) throw new Error('short')
  return { tag, start: at, body: p, bodyEnd: p + len, end: p + len }
}

function kids(b: Uint8Array, t: Tlv): Tlv[] {
  const out: Tlv[] = []
  for (let p = t.body; p < t.bodyEnd; ) {
    const c = tlv(b, p)
    out.push(c)
    p = c.end
  }
  return out
}

function oid(b: Uint8Array, t: Tlv): string {
  const v = b.subarray(t.body, t.bodyEnd)
  const parts = [Math.floor(v[0] / 40), v[0] % 40]
  let n = 0
  for (let i = 1; i < v.length; i++) {
    n = n * 128 + (v[i] & 0x7f)
    if (!(v[i] & 0x80)) {
      parts.push(n)
      n = 0
    }
  }
  return parts.join('.')
}

function derTime(b: Uint8Array, t: Tlv): Date | null {
  const s = Buffer.from(b.subarray(t.body, t.bodyEnd)).toString('latin1')
  const m = /^(\d{2}|\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?/.exec(s)
  if (!m) return null
  const year = m[1].length === 2 ? (Number(m[1]) >= 50 ? 1900 : 2000) + Number(m[1]) : Number(m[1])
  return new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)))
}

const HASHES: Record<string, string> = {
  '1.3.14.3.2.26': 'sha1',
  '2.16.840.1.101.3.4.2.1': 'sha256',
  '2.16.840.1.101.3.4.2.2': 'sha384',
  '2.16.840.1.101.3.4.2.3': 'sha512',
  '2.16.840.1.101.3.4.2.4': 'sha224'
}
/** Signature algorithms that name their own hash. */
const SIG_HASH: Record<string, string> = {
  '1.2.840.113549.1.1.5': 'sha1',
  '1.2.840.113549.1.1.11': 'sha256',
  '1.2.840.113549.1.1.12': 'sha384',
  '1.2.840.113549.1.1.13': 'sha512',
  '1.2.840.113549.1.1.14': 'sha224',
  '1.2.840.10045.4.1': 'sha1',
  '1.2.840.10045.4.3.2': 'sha256',
  '1.2.840.10045.4.3.3': 'sha384',
  '1.2.840.10045.4.3.4': 'sha512'
}
const RSA_PSS = '1.2.840.113549.1.1.10'
const ED25519 = '1.3.101.112'

interface Cms {
  hash: string
  sigAlg: string
  /** The bytes the signature is over: the signed attributes as a SET, or the content itself when there are none. */
  signedAttrs: Uint8Array | null
  messageDigest: Uint8Array | null
  signingTime: Date | null
  /** Encapsulated content (adbe.pkcs7.sha1 puts the SHA-1 of the byte ranges here). */
  content: Uint8Array | null
  signature: Uint8Array
  serial: string | null
  certs: Uint8Array[]
}

function readCms(b: Uint8Array): Cms {
  const ci = tlv(b, 0)
  const [type, wrapped] = kids(b, ci)
  if (oid(b, type) !== '1.2.840.113549.1.7.2') throw new Error('not signed data')
  const sd = kids(b, wrapped)[0]
  const parts = kids(b, sd)
  const encap = kids(b, parts[2])
  let content: Uint8Array | null = null
  if (encap[1]) {
    const octets = kids(b, encap[1])[0]
    if (octets && octets.tag === 0x04) content = b.subarray(octets.body, octets.bodyEnd)
  }
  const certs = parts
    .filter((p) => p.tag === 0xa0)
    .flatMap((p) => kids(b, p))
    .filter((c) => c.tag === 0x30)
    .map((c) => b.subarray(c.start, c.end))
  const infos = parts[parts.length - 1]
  const si = kids(b, kids(b, infos)[0])
  let i = 1
  let serial: string | null = null
  if (si[i].tag === 0x30) {
    const [, num] = kids(b, si[i])
    serial = Buffer.from(b.subarray(num.body, num.bodyEnd)).toString('hex').replace(/^(00)+(?=.)/, '').toUpperCase()
  }
  i++
  const hash = HASHES[oid(b, kids(b, si[i++])[0])]
  let signedAttrs: Uint8Array | null = null
  let messageDigest: Uint8Array | null = null
  let signingTime: Date | null = null
  if (si[i].tag === 0xa0) {
    const attrs = si[i++]
    signedAttrs = Uint8Array.from(b.subarray(attrs.start, attrs.end))
    signedAttrs[0] = 0x31 // signed as a SET OF, not as the [0] it is stored under (RFC 5652 5.4)
    for (const a of kids(b, attrs)) {
      const [id, set] = kids(b, a)
      const v = kids(b, set)[0]
      const name = oid(b, id)
      if (name === '1.2.840.113549.1.9.4') messageDigest = b.subarray(v.body, v.bodyEnd)
      else if (name === '1.2.840.113549.1.9.5') signingTime = derTime(b, v)
    }
  }
  const sigAlg = oid(b, kids(b, si[i++])[0])
  const sig = si[i]
  if (!hash) throw new Error('hash')
  return { hash, sigAlg, signedAttrs, messageDigest, signingTime, content, signature: b.subarray(sig.body, sig.bodyEnd), serial, certs }
}

// ---------------------------------------------------------------- certificates

function cn(dn: string): string {
  const m = /(?:^|\n)CN=([^\n]+)/.exec(dn)
  return (m?.[1] ?? dn.split('\n')[0] ?? '').replace(/^"|"$/g, '')
}

function checks(key: KeyObject, data: Uint8Array, cms: Cms): boolean {
  try {
    if (cms.sigAlg === ED25519) return verify(null, data, key, cms.signature)
    const hash = SIG_HASH[cms.sigAlg] ?? cms.hash
    if (cms.sigAlg === RSA_PSS) return verify(hash, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_AUTO }, cms.signature)
    return verify(hash, data, key, cms.signature)
  } catch {
    return false
  }
}

/** Walks from the signer's certificate to a trusted root through the certificates the signature carries. */
function chain(signer: X509Certificate, carried: X509Certificate[], roots: X509Certificate[]): { trusted: boolean; why: string } {
  const rootPrints = new Set(roots.map((r) => r.fingerprint256))
  const pool = [...carried, ...roots]
  let cur = signer
  for (let depth = 0; depth < 12; depth++) {
    if (rootPrints.has(cur.fingerprint256)) return { trusted: true, why: `The certificate leads to ${cn(cur.subject)}, a root certificate Windows trusts.` }
    const up = pool.find((c) => c.fingerprint256 !== cur.fingerprint256 && cur.checkIssued(c) && cur.verify(c.publicKey))
    if (!up) {
      const self = cur.checkIssued(cur)
      return {
        trusted: false,
        why: self
          ? `The certificate${cur === signer ? ' is self-made (self-signed) and' : ` leads to ${cn(cur.subject)}, which`} is not one Windows trusts, so who signed can't be confirmed. To trust it, add the certificate to Windows' trusted root certificates.`
          : `The certificate was issued by ${cn(cur.issuer)}, which this file doesn't include and Windows doesn't know, so who signed can't be confirmed.`
      }
    }
    cur = up
  }
  return { trusted: false, why: 'The certificate chain is too long to follow.' }
}

// ---------------------------------------------------------------- the file

function str(o: PDFObject | undefined): string | null {
  if (o instanceof PDFString || o instanceof PDFHexString) return o.decodeText()
  if (o instanceof PDFName) return o.decodeText()
  return null
}

function pdfDate(s: string | null): Date | null {
  const m = s ? /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(s) : null
  if (!m) return null
  const utc = Date.UTC(Number(m[1]), Number(m[2] ?? 1) - 1, Number(m[3] ?? 1), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0))
  const sign = m[7] === '-' ? -1 : m[7] === '+' ? 1 : 0
  return new Date(utc - sign * (Number(m[8] ?? 0) * 60 + Number(m[9] ?? 0)) * 60_000)
}

interface SigField {
  name: string
  v: PDFDict
}

function sigFields(doc: PDFDocument): SigField[] {
  const out: SigField[] = []
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
  const seen = new Set<PDFDict>()
  const walk = (ref: PDFObject, parentName: string, parentFt: string | null): void => {
    const d = ref instanceof PDFRef ? doc.context.lookup(ref) : ref
    if (!(d instanceof PDFDict) || seen.has(d)) return
    seen.add(d)
    const t = str(d.get(PDFName.of('T')))
    const name = t === null ? parentName : parentName ? `${parentName}.${t}` : t
    const ft = str(d.get(PDFName.of('FT'))) ?? parentFt
    const v = d.lookup(PDFName.of('V'))
    if (ft === 'Sig' && v instanceof PDFDict) out.push({ name, v })
    const k = d.lookup(PDFName.of('Kids'))
    if (k instanceof PDFArray) for (const c of k.asArray()) walk(c, name, ft)
  }
  const fields = acro?.lookup(PDFName.of('Fields'))
  if (fields instanceof PDFArray) for (const f of fields.asArray()) walk(f, '', null)
  return out
}

/**
 * The certificate signatures in a PDF, checked. `roots` are the trusted root certificates (PEM), normally the ones
 * Windows trusts. An unsigned PDF gives an empty list.
 */
export async function checkSignatures(bytes: Uint8Array, roots: string[]): Promise<SignatureCheck[]> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false })
  let rootCerts: X509Certificate[] | null = null
  const trustedRoots = (): X509Certificate[] =>
    (rootCerts ??= roots.flatMap((pem) => {
      try {
        return [new X509Certificate(pem)]
      } catch {
        return []
      }
    }))
  return sigFields(doc).map(({ name, v }) => check(bytes, name, v, trustedRoots))
}

function check(bytes: Uint8Array, field: string, v: PDFDict, roots: () => X509Certificate[]): SignatureCheck {
  const subFilter = str(v.get(PDFName.of('SubFilter'))) ?? ''
  const r: SignatureCheck = {
    field,
    signer: str(v.get(PDFName.of('Name'))) ?? '',
    signedAt: pdfDate(str(v.get(PDFName.of('M'))))?.toISOString() ?? null,
    reason: str(v.get(PDFName.of('Reason'))),
    location: str(v.get(PDFName.of('Location'))),
    integrity: 'broken',
    laterChanges: false,
    signedLength: 0,
    identity: 'unknown',
    detail: [],
    issuer: null,
    validFrom: null,
    validTo: null,
    validAtSigning: null,
    certificate: null
  }
  const range = v.lookup(PDFName.of('ByteRange'))
  const nums = range instanceof PDFArray ? range.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN)) : []
  const [a, b, c, d] = nums
  if (nums.length !== 4 || nums.some((n) => !Number.isInteger(n) || n < 0) || a !== 0 || c <= b || c + d > bytes.length || bytes[b] !== 0x3c || bytes[c - 1] !== 0x3e) {
    r.detail.push("The signature's byte ranges don't fit this file, so the signed part can't be found. The file was rewritten after signing.")
    return r
  }
  r.signedLength = c + d
  const rest = bytes.subarray(c + d)
  r.laterChanges = rest.some((x) => x !== 0x0a && x !== 0x0d && x !== 0x20 && x !== 0x00 && x !== 0x09)
  if (subFilter === 'ETSI.RFC3161') {
    r.integrity = 'unsupported'
    r.detail.push('This is a document time stamp, not a person\'s signature. LeafWorks does not check time stamps.')
    return r
  }
  if (subFilter !== 'adbe.pkcs7.detached' && subFilter !== 'ETSI.CAdES.detached' && subFilter !== 'adbe.pkcs7.sha1') {
    r.integrity = 'unsupported'
    r.detail.push(`This kind of signature (${subFilter || 'unnamed'}) is one LeafWorks can't check.`)
    return r
  }
  const contents = v.get(PDFName.of('Contents'))
  const raw = contents instanceof PDFHexString || contents instanceof PDFString ? contents.asBytes() : null
  let cms: Cms
  try {
    if (!raw) throw new Error('none')
    cms = readCms(raw)
  } catch {
    r.detail.push("The signature data can't be read: it is damaged or in a form LeafWorks doesn't know.")
    return r
  }
  if (cms.signingTime) r.signedAt = cms.signingTime.toISOString()

  // 1. What was signed is what is in the file.
  const ranges = createHash(cms.hash).update(bytes.subarray(a, a + b)).update(bytes.subarray(c, c + d)).digest()
  let content: Uint8Array = ranges
  if (subFilter === 'adbe.pkcs7.sha1') {
    const sha1 = createHash('sha1').update(bytes.subarray(a, a + b)).update(bytes.subarray(c, c + d)).digest()
    if (!cms.content || !Buffer.from(cms.content).equals(sha1)) {
      r.detail.push('The signed part of the file was changed after it was signed.')
      return r
    }
    content = cms.content
  }
  const digest = subFilter === 'adbe.pkcs7.sha1' ? createHash(cms.hash).update(content).digest() : ranges
  if (cms.signedAttrs && (!cms.messageDigest || !Buffer.from(cms.messageDigest).equals(digest))) {
    r.detail.push('The signed part of the file was changed after it was signed.')
    return r
  }

  // 2. The signature verifies with one of its certificates: the signer's.
  const carried = cms.certs.flatMap((der) => {
    try {
      return [new X509Certificate(der)]
    } catch {
      return []
    }
  })
  const data = cms.signedAttrs ?? (subFilter === 'adbe.pkcs7.sha1' ? content : Buffer.concat([bytes.subarray(a, a + b), bytes.subarray(c, c + d)]))
  const bySerial = carried.filter((x) => cms.serial && x.serialNumber.replace(/^(00)+(?=.)/, '').toUpperCase() === cms.serial)
  const signer = [...bySerial, ...carried.filter((x) => !bySerial.includes(x))].find((x) => checks(x.publicKey, data, cms))
  if (!signer) {
    r.detail.push(carried.length ? "The signature doesn't match the signer's certificate." : "The signature doesn't include the signer's certificate, so it can't be checked.")
    if (carried[0]) r.signer = cn(carried[0].subject) || r.signer
    return r
  }
  r.integrity = 'intact'
  r.signer = cn(signer.subject) || r.signer
  r.issuer = cn(signer.issuer)
  r.certificate = new Uint8Array(signer.raw)
  const from = new Date(signer.validFrom)
  const to = new Date(signer.validTo)
  r.validFrom = from.toISOString()
  r.validTo = to.toISOString()
  r.detail.push(r.laterChanges ? 'The signed version is unchanged, but more was saved into the file after it was signed (later changes).' : 'The file has not been changed since it was signed.')

  // 3. Who signed.
  const when = r.signedAt ? new Date(r.signedAt) : new Date()
  r.validAtSigning = when >= from && when <= to
  const trust = chain(signer, carried, roots())
  r.identity = trust.trusted ? 'trusted' : 'untrusted'
  r.detail.push(trust.why)
  if (!r.validAtSigning) r.detail.push(`The certificate was not valid when it was signed (it runs from ${from.toDateString()} to ${to.toDateString()}).`)
  r.detail.push("Whether the certificate was revoked isn't checked: LeafWorks doesn't go online for that.")
  return r
}

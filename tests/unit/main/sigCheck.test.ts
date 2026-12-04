import forge from 'node-forge'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { signPdf } from '@shared/pdf/certSign'
import { checkSignatures } from '../../../src/main/sigCheck'
import { pdfFixture } from '../pdf/helpers'

const DAY = 86_400_000
const der = (c: forge.pki.Certificate): string => forge.asn1.toDer(forge.pki.certificateToAsn1(c)).getBytes()

function cert(name: string, keys: forge.pki.rsa.KeyPair, issuer: { name: string; key: forge.pki.rsa.PrivateKey }, ca: boolean, serial: string): forge.pki.Certificate {
  const c = forge.pki.createCertificate()
  c.publicKey = keys.publicKey
  c.serialNumber = serial
  c.validity.notBefore = new Date(Date.now() - DAY)
  c.validity.notAfter = new Date(Date.now() + 365 * DAY)
  c.setSubject([{ name: 'commonName', value: name }])
  c.setIssuer([{ name: 'commonName', value: issuer.name }])
  if (ca) c.setExtensions([{ name: 'basicConstraints', cA: true }, { name: 'keyUsage', keyCertSign: true, digitalSignature: true }])
  c.sign(issuer.key, forge.md.sha256.create())
  return c
}

function pfx(key: forge.pki.rsa.PrivateKey, certs: forge.pki.Certificate[]): Uint8Array {
  const bytes = forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(key, certs, 'pw', { algorithm: '3des' })).getBytes()
  return Uint8Array.from(bytes, (ch) => ch.charCodeAt(0))
}

// A team root, a person's ID it issued, and a self-made ID.
const rootKeys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
const root = cert('Team Root', rootKeys, { name: 'Team Root', key: rootKeys.privateKey }, true, '0a')
const personKeys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
const person = cert('Ana Ruiz', personKeys, { name: 'Team Root', key: rootKeys.privateKey }, false, '7f01')
const selfKeys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
const self = cert('Sam Self', selfKeys, { name: 'Sam Self', key: selfKeys.privateKey }, false, '01')
const rootPem = forge.pki.certificateToPem(root)

describe('checkSignatures', () => {
  it('finds no signatures in an unsigned file', async () => {
    expect(await checkSignatures(pdfFixture('text.pdf'), [rootPem])).toEqual([])
  })

  it('a self-made ID: intact, but who signed is not confirmed', async () => {
    const out = await signPdf(pdfFixture('text.pdf'), { p12: pfx(selfKeys.privateKey, [self]), password: 'pw', reason: 'Approved', location: 'Fort Hood' })
    const [c] = await checkSignatures(out, [rootPem])
    expect(c).toMatchObject({ field: 'Signature1', signer: 'Sam Self', issuer: 'Sam Self', reason: 'Approved', location: 'Fort Hood', integrity: 'intact', identity: 'untrusted', laterChanges: false, validAtSigning: true })
    expect(c.signedLength).toBe(out.length)
    expect(c.detail.join(' ')).toMatch(/not been changed since it was signed/)
    expect(c.detail.join(' ')).toMatch(/self-signed/)
    expect(Buffer.from(c.certificate!).toString('latin1')).toBe(der(self))
    // Once its certificate is a trusted root, it is confirmed.
    const [again] = await checkSignatures(out, [forge.pki.certificateToPem(self)])
    expect(again.identity).toBe('trusted')
  })

  it('an ID issued by a trusted root is confirmed through the chain the signature carries', async () => {
    const out = await signPdf(pdfFixture('text.pdf'), { p12: pfx(personKeys.privateKey, [person, root]), password: 'pw' })
    const [c] = await checkSignatures(out, [rootPem])
    expect(c).toMatchObject({ signer: 'Ana Ruiz', issuer: 'Team Root', integrity: 'intact', identity: 'trusted' })
    expect(c.detail.join(' ')).toMatch(/Team Root, a root certificate Windows trusts/)
    // Without that root, the same chain stops short.
    expect((await checkSignatures(out, []))[0].identity).toBe('untrusted')
  })

  it('a change saved after signing keeps the signed version, and says so', async () => {
    const signed = await signPdf(pdfFixture('text.pdf'), { p12: pfx(selfKeys.privateKey, [self]), password: 'pw' })
    const doc = await PDFDocument.load(signed, { forIncrementalUpdate: true, updateMetadata: false })
    doc.setTitle('Changed later')
    const later = await doc.commit()
    const [c] = await checkSignatures(later, [])
    expect(c.integrity).toBe('intact')
    expect(c.laterChanges).toBe(true)
    expect(Buffer.from(later.subarray(0, c.signedLength)).equals(Buffer.from(signed))).toBe(true)
    expect(c.detail[0]).toMatch(/after it was signed \(later changes\)/)
  })

  it('a byte changed inside the signed part breaks it', async () => {
    const signed = await signPdf(pdfFixture('text.pdf'), { p12: pfx(selfKeys.privateKey, [self]), password: 'pw' })
    const bad = signed.slice()
    expect(bad[9]).toBe(0x25) // "%PDF-1.7\n%" then the binary comment bytes
    bad[11] ^= 1
    const [c] = await checkSignatures(bad, [])
    expect(c.integrity).toBe('broken')
    expect(c.detail).toEqual(['The signed part of the file was changed after it was signed.'])
  })

  it('a file rewritten after signing (byte ranges that no longer fit) is broken', async () => {
    const signed = await signPdf(pdfFixture('text.pdf'), { p12: pfx(selfKeys.privateKey, [self]), password: 'pw' })
    const rewritten = await (await PDFDocument.load(signed)).save()
    const [c] = await checkSignatures(rewritten, [])
    expect(c.integrity).toBe('broken')
  })
})

describe('a file signed twice', () => {
  it('lists both: the first is intact with later changes (the second signature), the second covers the whole file', async () => {
    const once = await signPdf(pdfFixture('text.pdf'), { p12: pfx(selfKeys.privateKey, [self]), password: 'pw', reason: 'First' })
    const twice = await signPdf(once, { p12: pfx(personKeys.privateKey, [person, root]), password: 'pw', reason: 'Second' })
    const list = await checkSignatures(twice, [rootPem])
    expect(list.map((c) => [c.field, c.signer, c.integrity, c.laterChanges, c.identity])).toEqual([
      ['Signature1', 'Sam Self', 'intact', true, 'untrusted'],
      ['Signature2', 'Ana Ruiz', 'intact', false, 'trusted']
    ])
    expect(list[0].signedLength).toBe(once.length)
  })
})

import forge from 'node-forge'
import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { readDigitalId, signPdf } from '@shared/pdf/certSign'
import { pageTexts, pdfFixture } from './helpers'

/** A throwaway digital ID: a self-signed RSA certificate and its key in a .pfx with this password. */
function digitalId(password: string, name = 'Ana Ruiz'): Uint8Array {
  const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 })
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86_400_000)
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000)
  const attrs = [{ name: 'commonName', value: name }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const der = forge.asn1.toDer(forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' })).getBytes()
  return Uint8Array.from(der, (c) => c.charCodeAt(0))
}

describe('signPdf (certificate)', () => {
  const p12 = digitalId('pw')

  it('reads the digital ID, and refuses a wrong password in plain words', () => {
    expect(readDigitalId(p12, 'pw')).toMatchObject({ name: 'Ana Ruiz', issuer: 'Ana Ruiz' })
    expect(() => readDigitalId(p12, 'nope')).toThrow("That password didn't open the digital ID")
  })

  it('appends a signature whose byte ranges cover the whole file but the signature, and whose CMS verifies', async () => {
    const input = pdfFixture('text.pdf')
    const out = await signPdf(input, { p12, password: 'pw', reason: 'Approved' })
    // An incremental update: the file as it was, untouched, then the signature.
    expect(Buffer.from(out.subarray(0, input.length)).equals(Buffer.from(input))).toBe(true)
    const text = Buffer.from(out).toString('latin1')
    const br = /\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\]/.exec(text)!.slice(1).map(Number)
    expect(br[0]).toBe(0)
    expect(br[2] + br[3]).toBe(out.length)
    expect(text.slice(br[1], br[1] + 1)).toBe('<')
    expect(text.slice(br[2] - 1, br[2])).toBe('>')
    const signed = Buffer.concat([out.subarray(br[0], br[1]), out.subarray(br[2], br[2] + br[3])])
    // The CMS, then zeros up to the room left for it: read the CMS and stop there.
    const der = forge.util.hexToBytes(text.slice(br[1] + 1, br[2] - 1))
    const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(der, { parseAllBytes: false } as never)) as forge.pkcs7.PkcsSignedData & { rawCapture: any }
    const cert = p7.certificates[0]
    expect(cert.subject.getField('CN').value).toBe('Ana Ruiz')
    // The message digest the signer signed is the SHA-256 of the covered bytes.
    const attrs = p7.rawCapture.authenticatedAttributes as forge.asn1.Asn1[]
    const digestAttr = attrs.find((a: any) => forge.asn1.derToOid(a.value[0].value) === forge.pki.oids.messageDigest) as any
    expect(Buffer.from(digestAttr.value[1].value[0].value, 'binary').toString('hex')).toBe(createHash('sha256').update(signed).digest('hex'))
    // And the RSA signature over those attributes verifies with the certificate's key.
    const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs)
    const md = forge.md.sha256.create().update(forge.asn1.toDer(set).getBytes())
    expect((cert.publicKey as forge.pki.rsa.PublicKey).verify(md.digest().bytes(), p7.rawCapture.signature)).toBe(true)
    // The file still reads: same text, and a signature field.
    expect(await pageTexts(out)).toEqual(await pageTexts(input))
    const doc = await PDFDocument.load(out)
    expect(doc.getForm().getFields().map((f) => f.getName())).toEqual(['Signature1'])
  })
})

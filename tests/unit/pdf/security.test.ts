import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { PdfError } from '@shared/pdf/errors'
import { permissionsOf, protectPdf, unlockPdf } from '@shared/pdf/security'
import { pdfInfo } from '@shared/pdf/info'
import { pageTexts, pdfFixture } from './helpers'

async function restricted(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfFixture('text.pdf'))
  doc.encrypt({ userPassword: 'open', ownerPassword: 'owner-only', permissions: { modifying: false, printing: 'highResolution', copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } })
  return doc.save()
}

describe('password-protected PDFs', () => {
  it('reads what a file allows without its password: all rights, limits, or no protection', async () => {
    expect(await permissionsOf(pdfFixture('encrypted.pdf'))).toEqual({ encrypted: true, full: true })
    expect(await permissionsOf(await restricted())).toEqual({ encrypted: true, full: false })
    expect(await permissionsOf(pdfFixture('text.pdf'))).toEqual({ encrypted: false, full: true })
  })

  it('unlocks with the right password into a plain file with the same pages and text, and says so for a wrong one', async () => {
    const plain = await unlockPdf(pdfFixture('encrypted.pdf'), 'press')
    expect((await pdfInfo(plain, { skipText: true })).encrypted).toBe(false)
    expect((await pageTexts(plain)).length).toBe(3)
    await expect(unlockPdf(pdfFixture('encrypted.pdf'), 'nope')).rejects.toMatchObject({ code: 'encrypted', message: "That password didn't open the PDF. Type it again." })
  })

  it('protects a file with AES-256: it needs the password, which opens it with every right', async () => {
    const out = await protectPdf(pdfFixture('text.pdf'), 'S3cret!')
    expect(Buffer.from(out).toString('latin1')).toMatch(/\/V 5[\s\S]*\/R 6|\/R 6[\s\S]*\/V 5/)
    expect(await pdfInfo(out, { skipText: true })).toMatchObject({ encrypted: true, locked: true })
    expect(await permissionsOf(out)).toEqual({ encrypted: true, full: true })
    const again = await unlockPdf(out, 'S3cret!')
    expect(await pageTexts(again)).toEqual(await pageTexts(pdfFixture('text.pdf')))
    await expect(protectPdf(pdfFixture('text.pdf'), '')).rejects.toBeInstanceOf(PdfError)
  })
})

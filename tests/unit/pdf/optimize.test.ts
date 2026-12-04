import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { optimizePdf, type ImageJob } from '@shared/pdf/optimize'

/** A JPEG as far as pdf-lib reads one (its size header), padded to `bytes`. */
function fakeJpeg(width: number, height: number, bytes: number, components = 3): Uint8Array {
  const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 8 + components * 3, 8, height >> 8, height & 255, width >> 8, width & 255, components]
  for (let c = 1; c <= components; c++) head.push(c, 0x11, 0)
  const out = new Uint8Array(Math.max(bytes, head.length + 2))
  out.set(head)
  out.set([0xff, 0xd9], out.length - 2)
  return out
}

const imagesOf = async (bytes: Uint8Array): Promise<{ w: number; h: number; filter: string; size: number }[]> => {
  const doc = await PDFDocument.load(bytes)
  const out: { w: number; h: number; filter: string; size: number }[] = []
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFRawStream && o.dict.lookup(PDFName.of('Subtype'))?.toString() === '/Image') {
      out.push({ w: (o.dict.lookup(PDFName.of('Width')) as PDFNumber).asNumber(), h: (o.dict.lookup(PDFName.of('Height')) as PDFNumber).asNumber(), filter: String(o.dict.lookup(PDFName.of('Filter'))), size: o.contents.length })
    }
  }
  return out.sort((a, b) => b.w - a.w)
}

describe('optimizePdf', () => {
  it('makes a picture larger than the page needs smaller, and leaves one that fits', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([612, 792])
    page.drawImage(await doc.embedJpg(fakeJpeg(4000, 3000, 200_000)), { x: 0, y: 0, width: 612, height: 459 })
    page.drawImage(await doc.embedJpg(fakeJpeg(100, 100, 5_000)), { x: 0, y: 500, width: 50, height: 50 })
    const jobs: ImageJob[] = []
    const r = await optimizePdf(await doc.save(), {
      reencode: async (job) => {
        jobs.push(job)
        const s = Math.min(job.maxWidth / job.width, job.maxHeight / job.height)
        return { bytes: fakeJpeg(Math.round(job.width * s), Math.round(job.height * s), 20_000), width: Math.round(job.width * s), height: Math.round(job.height * s) }
      }
    })
    // Letter's long side is 11 in: at 150 dpi a picture keeps at most 1650 pixels a side.
    expect(jobs.map((j) => [j.kind, j.width, j.height, j.maxWidth, j.maxHeight, j.quality])).toEqual([['jpeg', 4000, 3000, 1650, 1650, 0.75]])
    expect(r.images).toBe(1)
    expect(r.after).toBeLessThan(r.before - 150_000)
    expect(await imagesOf(r.bytes)).toEqual([
      { w: 1650, h: 1238, filter: '/DCTDecode', size: 20_000 },
      { w: 100, h: 100, filter: '/DCTDecode', size: 5_000 }
    ])
  })

  it('hands raw 8-bit pixels over unpacked, and leaves CMYK pictures, masked ones and results that are not smaller', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([612, 792])
    // Noise, so Flate can't make the pixels small and a JPEG of them is smaller.
    let seed = 7
    const raw = Uint8Array.from({ length: 3000 * 20 * 3 }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) & 255)
    const flate = doc.context.flateStream(raw, { Type: 'XObject', Subtype: 'Image', Width: 3000, Height: 20, BitsPerComponent: 8, ColorSpace: 'DeviceRGB' })
    const rawRef = doc.context.register(flate)
    const cmyk = await doc.embedJpg(fakeJpeg(3000, 3000, 50_000, 4))
    const masked = doc.context.register(doc.context.stream(fakeJpeg(3000, 3000, 50_000), { Type: 'XObject', Subtype: 'Image', Width: 3000, Height: 3000, BitsPerComponent: 8, ColorSpace: 'DeviceRGB', Filter: 'DCTDecode', Mask: [0, 10, 0, 10, 0, 10] }))
    const big = await doc.embedJpg(fakeJpeg(5000, 5000, 1000))
    page.node.setXObject(PDFName.of('Raw'), rawRef)
    page.node.setXObject(PDFName.of('Masked'), masked)
    page.drawImage(cmyk, { x: 0, y: 0, width: 10, height: 10 })
    page.drawImage(big, { x: 0, y: 0, width: 10, height: 10 })
    page.node.set(PDFName.of('Thumb'), rawRef)
    const seen: string[] = []
    const r = await optimizePdf(await doc.save(), {
      dpi: 96,
      reencode: async (job) => {
        seen.push(`${job.kind} ${job.width}x${job.height} ${job.bytes.length}`)
        // The 5000 px picture comes back bigger than it was: it is kept as it was.
        return job.kind === 'raw' ? { bytes: fakeJpeg(1056, 7, 900), width: 1056, height: 7 } : { bytes: fakeJpeg(1056, 1056, 5000), width: 1056, height: 1056 }
      }
    })
    expect(seen.sort()).toEqual(['jpeg 5000x5000 1000', `raw 3000x20 ${3000 * 20 * 3}`])
    expect(r.images).toBe(1)
    const after = await PDFDocument.load(r.bytes)
    expect(after.getPages()[0].node.get(PDFName.of('Thumb'))).toBeUndefined()
    expect((await imagesOf(r.bytes)).map((i) => [i.w, i.h, i.filter])).toEqual([
      [5000, 5000, '/DCTDecode'],
      [3000, 3000, '/DCTDecode'],
      [3000, 3000, '/DCTDecode'],
      [1056, 7, '/DCTDecode']
    ])
  })
})

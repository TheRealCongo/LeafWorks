/**
 * Reduce file size (PDF Tools › Convert): the shared optimizer (src/shared/pdf/optimize.ts) with this window's canvas
 * to make pictures smaller. A picture is resized with the browser's high-quality scaler and saved as JPEG on white.
 */
import { optimizePdf, type ImageJob, type OptimizeResult, type Reencode } from '@shared/pdf/optimize'
import { transform, type PdfDoc } from '../../store/pdfs'
import { notify } from '../../store/notices'

export const reencodeImage: Reencode = async (job: ImageJob) => {
  const scale = Math.min(1, job.maxWidth / job.width, job.maxHeight / job.height)
  const width = Math.max(1, Math.round(job.width * scale))
  const height = Math.max(1, Math.round(job.height * scale))
  let source: ImageBitmap
  if (job.kind === 'jpeg') {
    source = await createImageBitmap(new Blob([job.bytes as BlobPart], { type: 'image/jpeg' }), { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
  } else {
    const px = new Uint8ClampedArray(job.width * job.height * 4)
    for (let i = 0, o = 0; o < px.length; o += 4) {
      if (job.components === 3) {
        px[o] = job.bytes[i++]
        px[o + 1] = job.bytes[i++]
        px[o + 2] = job.bytes[i++]
      } else px[o] = px[o + 1] = px[o + 2] = job.bytes[i++]
      px[o + 3] = 255
    }
    source = await createImageBitmap(new ImageData(px, job.width, job.height), { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
  }
  const canvas = new OffscreenCanvas(width, height)
  const g = canvas.getContext('2d')!
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, width, height)
  g.drawImage(source, 0, 0)
  source.close()
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: job.quality })
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height }
}

const size = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

/** Makes the PDF smaller and says by how much. Nothing changes when it can't be made smaller. */
export async function reduceSize(d: PdfDoc): Promise<OptimizeResult | null> {
  let result: OptimizeResult | null = null
  const ok = await transform(
    d.id,
    'Reduce file size',
    async (bytes) => {
      const r = await optimizePdf(bytes, { reencode: reencodeImage })
      result = r
      return r.after < r.before ? r.bytes : bytes
    },
    { cancellable: false }
  )
  const r = result as OptimizeResult | null
  if (!ok || !r) return null
  if (r.after >= r.before) notify('info', 'This PDF is already about as small as LeafWorks can make it, so nothing was changed.')
  else notify('ok', `Reduced from ${size(r.before)} to ${size(r.after)}${r.images ? `, with ${r.images} picture${r.images === 1 ? '' : 's'} made smaller` : ''}. Save to keep it.`)
  return r
}

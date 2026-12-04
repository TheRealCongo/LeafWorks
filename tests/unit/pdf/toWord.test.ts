import { PDFDocument, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { pdfToWord, type WordBlock } from '@shared/pdf/toWord'

async function sample(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const reg = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const ital = await doc.embedFont(StandardFonts.HelveticaOblique)
  const page = doc.addPage([612, 792])
  let y = 720
  const line = (text: string, size = 11, font = reg, x = 72): void => {
    page.drawText(text, { x, y, size, font })
  }
  line('Range Day Briefing', 24, bold)
  y -= 40
  line('Safety', 16, bold)
  y -= 24
  // One paragraph wrapped over three lines (the first two reach the right edge), with an italic word in it.
  const w1 = 'Every shooter wears eye and ear protection on the line at all times, and keeps the'
  line(w1)
  page.drawText('muzzle', { x: 72 + reg.widthOfTextAtSize(w1, 11) + 3, y, size: 11, font: ital })
  y -= 14
  line('pointed down range while moving between the firing points and the ready area, every time.')
  y -= 14
  line('Nobody goes forward of the line.')
  y -= 24
  line('A second paragraph starts after a wider gap and ends on its own line.')
  y -= 24
  line('• Check the targets')
  y -= 14
  line('• Brief the lanes')
  y -= 20
  line('1. Load')
  y -= 14
  line('2. Fire')
  y -= 24
  line('Lane')
  page.drawText('Shooter', { x: 300, y, size: 11, font: reg })
  page.drawText('7', { x: 300, y: 40, size: 9, font: reg })
  return doc.save()
}

const text = (b: WordBlock): string => ('runs' in b ? b.runs.map((r) => (r.tab ? '\t' : '') + r.text).join('') : `[image p${b.page}]`)

describe('pdfToWord', () => {
  it('reads headings by size, joins wrapped lines, finds lists, keeps bold and italic, and drops the page number', async () => {
    const blocks = await pdfToWord(await sample())
    expect(blocks.map((b) => [b.kind === 'heading' ? `h${b.level}` : b.kind, text(b)])).toEqual([
      ['h1', 'Range Day Briefing'],
      ['h2', 'Safety'],
      ['para', 'Every shooter wears eye and ear protection on the line at all times, and keeps the muzzle pointed down range while moving between the firing points and the ready area, every time. Nobody goes forward of the line.'],
      ['para', 'A second paragraph starts after a wider gap and ends on its own line.'],
      ['bullet', 'Check the targets'],
      ['bullet', 'Brief the lanes'],
      ['number', 'Load'],
      ['number', 'Fire'],
      ['para', 'Lane\tShooter']
    ])
    const runs = (blocks[2] as Extract<WordBlock, { kind: 'para' }>).runs
    expect(runs.find((r) => r.italic)?.text.trim()).toBe('muzzle')
    expect(blocks[0].kind === 'heading' && blocks[0].runs[0].bold).toBe(true)
  })
})

// Labels, section numerals, and table and figure numbers (docs/spec/tg-markdown.md, Labels and numbering).
//
// The model keeps each derived number as written in the file until renumber() runs, so opening a file never
// changes it: a file with wrong numbers shows label-sequence issues until the user or an agent renumbers.

import type { Block, PressDoc } from './model'

const ROMAN: [number, string][] = [
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
  [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
]

/** 1 -> "I", 4 -> "IV", 14 -> "XIV". */
export function roman(n: number): string {
  let out = ''
  for (const [v, s] of ROMAN) while (n >= v) { out += s; n -= v }
  return out
}

/** "A".."Z" for 1..26; null beyond, since an appendix letter is one capital. */
export function appendixLetter(n: number): string | null {
  return n >= 1 && n <= 26 ? String.fromCharCode(64 + n) : null
}

export interface RenumberOptions {
  /** A style with `numbering: 'none'` leaves every number as written. Default 'tg'. */
  numbering?: 'tg' | 'none'
}

/**
 * Set every derived number from the structure: chapters 1..n and appendixes A..Z in document order, labeled
 * paragraphs `<series>-1..n` in each part, section bands I, II... in each part, and table and figure captions
 * `<series>-1..n` in each part (tables and figures counted separately).
 *
 * `map` has every old label of a numbered block that is still there, mapped to its new label, in the forms
 * "1-23", "Table I-1", "Figure 2-1", "Section 2-III", "Chapter 4" and "Appendix B". New blocks (no old label)
 * have no entry. `changed` lists the blocks whose numbers changed.
 */
export function renumber(doc: PressDoc, opts: RenumberOptions = {}): { doc: PressDoc; map: Map<string, string>; changed: string[] } {
  const map = new Map<string, string>()
  const changed: string[] = []
  if (opts.numbering === 'none') return { doc, map, changed }
  const put = (from: string, to: string): void => {
    if (!map.has(from)) map.set(from, to)
  }
  let chapters = 0
  let appendixes = 0
  let series: string | null = null
  let oldSeries: string | null = null
  let paras = 0
  let sections = 0
  let tables = 0
  let figures = 0
  let blocks: Block[] | null = null
  const set = (i: number, b: Block): void => {
    if (!blocks) blocks = [...doc.blocks]
    blocks[i] = b
    changed.push(b.id)
  }
  doc.blocks.forEach((b, i) => {
    switch (b.type) {
      case 'front':
        series = oldSeries = b.which === 'Preface' ? 'P' : 'I'
        paras = sections = tables = figures = 0
        break
      case 'part': {
        let num: string
        if (b.kind === 'chapter') num = String(++chapters)
        else num = appendixLetter(++appendixes) ?? b.num
        if (b.num) put(`${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num}`, `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${num}`)
        oldSeries = b.num || null
        series = num
        paras = sections = tables = figures = 0
        if (num !== b.num) set(i, { ...b, num })
        break
      }
      case 'para': {
        if (!b.numbered || series === null) break
        const label = `${series}-${++paras}`
        if (b.label) put(b.label, label)
        if (label !== b.label) set(i, { ...b, label })
        break
      }
      case 'band': {
        if (!b.section) break
        const numeral = roman(++sections)
        if (b.numeral) put(oldSeries ? `Section ${oldSeries}-${b.numeral}` : `Section ${b.numeral}`, series ? `Section ${series}-${numeral}` : `Section ${numeral}`)
        if (numeral !== b.numeral) set(i, { ...b, numeral })
        break
      }
      case 'table': {
        if (!b.caption || series === null) break
        const number = `${series}-${++tables}`
        if (b.caption.number) put(`Table ${b.caption.number}`, `Table ${number}`)
        if (number !== b.caption.number) set(i, { ...b, caption: { ...b.caption, number } })
        break
      }
      case 'figure': {
        if (series === null) break
        const number = `${series}-${++figures}`
        if (b.caption.number) put(`Figure ${b.caption.number}`, `Figure ${number}`)
        if (number !== b.caption.number) set(i, { ...b, caption: { ...b.caption, number } })
        break
      }
    }
  })
  return { doc: blocks ? { ...doc, blocks } : doc, map, changed }
}

/**
 * The anchor label of each labeled block: "1-23", "Table 2-1", "Figure 3-2", "Chapter 4", "Appendix B",
 * "Preface", "Introduction", "Section 2-III", from the numbers as they are now.
 */
export function blockLabels(doc: PressDoc): Map<string, string> {
  const out = new Map<string, string>()
  let series: string | null = null
  for (const b of doc.blocks) {
    switch (b.type) {
      case 'front':
        series = b.which === 'Preface' ? 'P' : 'I'
        out.set(b.id, b.which)
        break
      case 'part':
        series = b.num || null
        out.set(b.id, `${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num}`)
        break
      case 'para':
        if (b.numbered && b.label) out.set(b.id, b.label)
        break
      case 'band':
        if (b.section && b.numeral) out.set(b.id, series ? `Section ${series}-${b.numeral}` : `Section ${b.numeral}`)
        break
      case 'table':
        if (b.caption?.number) out.set(b.id, `Table ${b.caption.number}`)
        break
      case 'figure':
        if (b.caption.number) out.set(b.id, `Figure ${b.caption.number}`)
        break
    }
  }
  return out
}

/** The series a label belongs to: "1-23" -> "1", "Table I-1" -> "I". */
export function seriesOf(label: string): string {
  const m = /(?:^|\s)([^\s-]+)-[^-]+$/.exec(label)
  return m ? m[1] : ''
}

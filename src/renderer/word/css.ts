/**
 * How a Word document looks in the editor: CSS made from its own styles (styles.xml, with each style's basedOn chain
 * and the theme's fonts), its list definitions (numbering.xml, as CSS counters) and its page size and margins. Scoped
 * to the document's page element, so two open documents don't share looks.
 */
import { onOff, wAttr, wChild, type ListLevel, type PageSetup, type WordNumbering, type WordStyles } from './docx'

const pt = (twips: number): string => `${twips / 20}pt`
const n = (v: string | null): number | null => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null)
const quote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
const val = (el: Element | null): string | null => wAttr(el, 'val')

/** A run's look from its properties (a style's, or the document defaults'). Later lists override earlier ones. */
function runCss(rPr: Element | null, styles: WordStyles, into: Map<string, string>): void {
  if (!rPr) return
  const fonts = wChild(rPr, 'rFonts')
  if (fonts) {
    const theme = wAttr(fonts, 'asciiTheme')
    const font = theme ? (theme.startsWith('major') ? styles.majorFont : styles.minorFont) : wAttr(fonts, 'ascii')
    if (font) into.set('font-family', `${quote(font)}, 'Segoe UI', Arial, sans-serif`)
  }
  const sz = n(val(wChild(rPr, 'sz')))
  if (sz !== null) into.set('font-size', `${sz / 2}pt`)
  const b = wChild(rPr, 'b')
  if (b) into.set('font-weight', onOff(b) ? '700' : '400')
  const i = wChild(rPr, 'i')
  if (i) into.set('font-style', onOff(i) ? 'italic' : 'normal')
  const color = val(wChild(rPr, 'color'))
  if (color && /^[0-9a-f]{6}$/i.test(color)) into.set('color', `#${color}`)
  else if (color === 'auto') into.set('color', '#000')
  const caps = wChild(rPr, 'caps')
  if (caps) into.set('text-transform', onOff(caps) ? 'uppercase' : 'none')
  const small = wChild(rPr, 'smallCaps')
  if (small) into.set('font-variant', onOff(small) ? 'small-caps' : 'normal')
  const u = wChild(rPr, 'u')
  if (u) into.set('text-decoration', (val(u) ?? 'single') === 'none' ? 'none' : 'underline')
}

/** A paragraph's look from its properties: spacing, line height, alignment, indents. */
function paraCss(pPr: Element | null, into: Map<string, string>): void {
  if (!pPr) return
  const sp = wChild(pPr, 'spacing')
  if (sp) {
    const before = n(wAttr(sp, 'before'))
    const after = n(wAttr(sp, 'after'))
    const line = n(wAttr(sp, 'line'))
    if (before !== null) into.set('padding-top', pt(before))
    if (after !== null) into.set('padding-bottom', pt(after))
    if (line !== null) into.set('line-height', (wAttr(sp, 'lineRule') ?? 'auto') === 'auto' ? (line / 240).toFixed(3) : pt(line))
  }
  const jc = val(wChild(pPr, 'jc'))
  if (jc) into.set('text-align', jc === 'both' || jc === 'distribute' ? 'justify' : jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : 'left')
  const ind = wChild(pPr, 'ind')
  if (ind) {
    const left = n(wAttr(ind, 'left') ?? wAttr(ind, 'start'))
    const hanging = n(wAttr(ind, 'hanging'))
    const first = n(wAttr(ind, 'firstLine'))
    if (left !== null) into.set('margin-left', pt(left))
    if (hanging !== null) into.set('text-indent', `-${pt(hanging)}`)
    else if (first !== null) into.set('text-indent', pt(first))
  }
}

const block = (sel: string, props: Map<string, string>): string => (props.size ? `${sel} { ${[...props].map(([k, v]) => `${k}: ${v}`).join('; ')} }\n` : '')

/** A style and the ones it is based on, the base first. */
function chain(styles: WordStyles, id: string): { rPr: Element | null; pPr: Element | null }[] {
  const out: { rPr: Element | null; pPr: Element | null }[] = []
  const seen = new Set<string>()
  for (let s = styles.byId.get(id); s && !seen.has(s.id); s = s.basedOn ? styles.byId.get(s.basedOn) : undefined) {
    seen.add(s.id)
    out.unshift({ rPr: s.rPr, pPr: s.pPr })
  }
  return out
}

const COUNTER_STYLE: Record<string, string> = {
  decimal: 'decimal', decimalZero: 'decimal-leading-zero', lowerLetter: 'lower-alpha', upperLetter: 'upper-alpha', lowerRoman: 'lower-roman', upperRoman: 'upper-roman', ordinal: 'decimal', cardinalText: 'decimal', ordinalText: 'decimal'
}
/** Bullet characters set in Symbol or Wingdings sit in the private-use area; the page shows the usual ones. */
function bulletChar(text: string): string {
  const c = text.codePointAt(0) ?? 0x2022
  if (c === 0xf0a7 || c === 0xf06e) return '▪'
  if (c === 0xf0d8 || c === 0xf0e0) return '➢'
  if (c === 0xf0fc) return '✓'
  if (c >= 0xf000 && c <= 0xf0ff) return '•'
  return text || '•'
}

const counter = (id: string, level: number): string => `wn${id.replace(/[^0-9a-z]/gi, '')}-${level}`

/** A list level's marker as CSS `content`: its lvlText with each %n replaced by that level's counter. */
function markerContent(id: string, levels: ListLevel[], l: number): string {
  const lvl = levels[l]
  if (lvl.fmt === 'none') return '""'
  if (lvl.fmt === 'bullet') return quote(bulletChar(lvl.text))
  const parts: string[] = []
  let lit = ''
  for (let k = 0; k < lvl.text.length; k++) {
    const m = /^%([1-9])/.exec(lvl.text.slice(k))
    if (m) {
      if (lit) parts.push(quote(lit))
      lit = ''
      const ref = Number(m[1]) - 1
      parts.push(`counter(${counter(id, ref)}, ${COUNTER_STYLE[levels[ref]?.fmt ?? 'decimal'] ?? 'decimal'})`)
      k++
    } else lit += lvl.text[k]
  }
  if (lit) parts.push(quote(lit))
  return parts.join(' ') || '""'
}

function listCss(scope: string, numbering: WordNumbering): string {
  let css = ''
  const resets: string[] = []
  for (const [id, levels] of numbering.nums) {
    levels.forEach((lvl, l) => resets.push(`${counter(id, l)} ${lvl.start - 1}`))
    levels.forEach((lvl, l) => {
      const sel = `${scope} .lw-wp[data-num="${id}"][data-ilvl="${l}"]`
      const props = new Map<string, string>([['counter-increment', counter(id, l)]])
      const deeper = levels.slice(l + 1).map((d, k) => `${counter(id, l + 1 + k)} ${d.start - 1}`)
      if (deeper.length) props.set('counter-reset', deeper.join(' '))
      if (lvl.indLeft !== null) props.set('margin-left', pt(lvl.indLeft))
      if (lvl.hanging !== null) props.set('text-indent', `-${pt(lvl.hanging)}`)
      css += block(sel, props)
      const marker = new Map<string, string>([
        ['content', markerContent(id, levels, l)],
        ['display', 'inline-block'],
        ['min-width', lvl.hanging !== null ? pt(lvl.hanging) : '18pt'],
        ['text-indent', '0'],
        ['font-style', 'normal'],
        ['font-weight', 'normal'],
        ['text-decoration', 'none']
      ])
      if (lvl.fmt === 'bullet' && lvl.font && !/symbol|wingdings/i.test(lvl.font)) marker.set('font-family', quote(lvl.font))
      css += block(`${sel}::before`, marker)
    })
  }
  // The list counters, and the footnote and endnote references' numbers (word.css), start at the top of the page.
  css = `${scope} { counter-reset: ${[...resets, 'wfn 0', 'wen 0'].join(' ')} }\n${css}`
  return css
}

/** The document's CSS, for the page element `scope` (a selector). */
export function documentCss(scope: string, styles: WordStyles, numbering: WordNumbering, page: PageSetup): string {
  const root = new Map<string, string>([
    ['font-family', "'Times New Roman', serif"],
    ['font-size', '10pt'],
    ['width', `${page.width / 15}px`],
    ['min-height', `${page.height / 15}px`],
    ['padding', `${page.top / 15}px ${page.right / 15}px ${page.bottom / 15}px ${page.left / 15}px`]
  ])
  runCss(styles.docRPr, styles, root)
  let css = block(scope, root)
  const para = new Map<string, string>()
  paraCss(styles.docPPr, para)
  css += block(`${scope} .lw-wp`, para)
  const styleProps = (id: string): { run: Map<string, string>; para: Map<string, string> } => {
    const run = new Map<string, string>()
    const p = new Map<string, string>()
    for (const s of chain(styles, id)) {
      runCss(s.rPr, styles, run)
      paraCss(s.pPr, p)
    }
    return { run, para: p }
  }
  if (styles.defaultPara) {
    const d = styleProps(styles.defaultPara)
    css += block(`${scope} .lw-wp:not([data-style])`, new Map([...d.run, ...d.para]))
  }
  for (const s of styles.byId.values()) {
    if (s.type !== 'paragraph') continue
    const p = styleProps(s.id)
    css += block(`${scope} .lw-wp[data-style=${quote(s.id)}]`, new Map([...p.run, ...p.para]))
  }
  return css + listCss(scope, numbering)
}

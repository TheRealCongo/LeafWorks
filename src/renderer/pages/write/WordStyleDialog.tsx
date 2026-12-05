/**
 * Modify style for a Word document: a paragraph style's font, size, bold, italic, underline, colour, alignment, space
 * before and after, line spacing and indents, shown as the style draws them now (through what it is based on). Apply
 * writes only what changed (store/words.ts modifyWordStyle): every paragraph in the style follows, and Undo takes it
 * back. Based on, Next style and Update style to match selection are not offered.
 */
import { useEffect, useState } from 'react'
import { styleLabel, styleLook, type StylePatch } from '../../word/docx'
import { modifyWordStyle, type WordSession } from '../../store/words'
import { Modal } from '../../ui/dialogs'

const COLOURS: { id: string; name: string }[] = [
  { id: '000000', name: 'Black' }, { id: '404040', name: 'Dark grey' }, { id: '7F7F7F', name: 'Grey' }, { id: 'BFBFBF', name: 'Light grey' },
  { id: 'C00000', name: 'Dark red' }, { id: 'FF0000', name: 'Red' }, { id: 'FFC000', name: 'Orange' }, { id: 'FFFF00', name: 'Yellow' },
  { id: '92D050', name: 'Light green' }, { id: '00B050', name: 'Green' }, { id: '00B0F0', name: 'Light blue' }, { id: '0070C0', name: 'Blue' },
  { id: '002060', name: 'Dark blue' }, { id: '7030A0', name: 'Purple' }, { id: '1F3864', name: 'Navy' }
]
const ALIGNS = [
  { id: 'left', name: 'Left' },
  { id: 'center', name: 'Centered' },
  { id: 'right', name: 'Right' },
  { id: 'both', name: 'Justified' }
]
const LINES = [1, 1.15, 1.5, 2, 2.5, 3]

const twipsToPt = (tw: number): string => String(Math.round((tw / 20) * 10) / 10)
const twipsToIn = (tw: number): string => String(Math.round((tw / 1440) * 100) / 100)
/** A typed number, or null when it isn't one or is out of range. */
const parsed = (text: string, min: number, max: number): number | null => {
  const v = Number(text.trim().replace(',', '.'))
  return text.trim() !== '' && Number.isFinite(v) && v >= min && v <= max ? v : null
}

export function WordStyleDialog({ s, id, onClose }: { s: WordSession; id: string; onClose: () => void }): JSX.Element {
  const def = s.styles.byId.get(id)
  const [look] = useState(() => styleLook(s.styles, id))
  const lineKey0 = look.spacingLine === null ? '1' : look.spacingRule === 'auto' || !look.spacingRule ? String(Math.round((look.spacingLine / 240) * 100) / 100) : 'as-is'
  const special0 = look.indHanging !== null ? 'hanging' : look.indFirstLine ? 'first' : 'none'
  const by0 = twipsToIn(look.indHanging ?? look.indFirstLine ?? 0)

  const [font, setFont] = useState(look.font ?? '')
  const [size, setSize] = useState(String(look.size))
  const [bold, setBold] = useState(look.bold)
  const [italic, setItalic] = useState(look.italic)
  const [underline, setUnderline] = useState(look.underline)
  const [colour, setColour] = useState(look.color ?? 'auto')
  const [align, setAlign] = useState(look.align)
  const [before, setBefore] = useState(twipsToPt(look.spacingBefore))
  const [after, setAfter] = useState(twipsToPt(look.spacingAfter))
  const [line, setLine] = useState(lineKey0)
  const [left, setLeft] = useState(twipsToIn(look.indLeft))
  const [special, setSpecial] = useState(special0)
  const [by, setBy] = useState(by0)
  const [fonts, setFonts] = useState<string[]>([])

  // The fonts on this PC and the ones LeafWorks ships (Liberation), by family.
  useEffect(() => {
    let live = true
    window.press.fonts
      .faces()
      .then((faces) => live && setFonts([...new Set(faces.map((f) => f.family))]))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])
  const fontList = [...new Set([...fonts, ...(look.font ? [look.font] : [])])].sort((a, b) => a.localeCompare(b))

  const apply = (): void => {
    const patch: StylePatch = {}
    if (font && font !== look.font) patch.font = font
    const pt = parsed(size, 1, 1638)
    if (pt !== null && Math.round(pt * 2) / 2 !== look.size) patch.size = Math.round(pt * 2) / 2
    if (bold !== look.bold) patch.bold = bold
    if (italic !== look.italic) patch.italic = italic
    if (underline !== look.underline) patch.underline = underline
    const c = colour === 'auto' ? null : colour
    if (c !== look.color) patch.color = c
    if (align !== look.align) patch.align = align
    const b = parsed(before, 0, 1584)
    if (b !== null && Math.round(b * 20) !== look.spacingBefore) patch.spacingBefore = Math.round(b * 20)
    const a = parsed(after, 0, 1584)
    if (a !== null && Math.round(a * 20) !== look.spacingAfter) patch.spacingAfter = Math.round(a * 20)
    if (line !== lineKey0 && line !== 'as-is') {
      patch.spacingLine = Math.round(240 * Number(line))
      patch.spacingRule = 'auto'
    }
    const l = parsed(left, -22, 22)
    if (l !== null && Math.round(l * 1440) !== look.indLeft) patch.indLeft = Math.round(l * 1440)
    const amount = parsed(by, 0, 22)
    if (special !== special0 || (special !== 'none' && amount !== null && by !== by0)) {
      const tw = Math.round((amount ?? 0) * 1440)
      patch.indHanging = special === 'hanging' ? tw : null
      patch.indFirstLine = special === 'first' ? tw : null
    }
    modifyWordStyle(s, id, patch)
    onClose()
  }

  const select = (label: string, hook: string, value: string, set: (v: string) => void, options: { id: string; name: string }[]): JSX.Element => (
    <label className="lw-form-field">
      <span className="cap">{label}</span>
      <select className="field" data-style-field={hook} value={value} onChange={(e) => set(e.target.value)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  )
  const number = (label: string, hook: string, value: string, set: (v: string) => void): JSX.Element => (
    <label className="lw-form-field">
      <span className="cap">{label}</span>
      <input className="field num" data-style-field={hook} inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  )
  const check = (label: string, hook: string, value: boolean, set: (v: boolean) => void): JSX.Element => (
    <label className="lw-style-check">
      <input type="checkbox" data-style-field={hook} checked={value} onChange={(e) => set(e.target.checked)} />
      {label}
    </label>
  )
  const lines = [
    ...LINES.map((v) => ({ id: String(v), name: v === 1 ? 'Single' : v === 2 ? 'Double' : `${v} lines` })),
    ...(lineKey0 !== 'as-is' && !LINES.map(String).includes(lineKey0) ? [{ id: lineKey0, name: `${lineKey0} lines` }] : []),
    ...(lineKey0 === 'as-is' ? [{ id: 'as-is', name: `${look.spacingRule === 'exact' ? 'Exactly' : 'At least'} ${twipsToPt(look.spacingLine ?? 0)} pt` }] : [])
  ]

  return (
    <Modal
      title="Modify style"
      onClose={onClose}
      className="lw-form-dialog lw-style-dialog"
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-dialog-ok onClick={apply}>
            Apply
          </button>
        </>
      }
    >
      <div className="lw-style-grid" data-style-dialog={id}>
        <p className="fine lw-style-name">
          Style: <strong>{def ? styleLabel(def) : id}</strong>. Every paragraph in it changes.
        </p>
        {select('Font', 'font', font, setFont, [...(look.font ? [] : [{ id: '', name: 'As it is' }]), ...fontList.map((f) => ({ id: f, name: f }))])}
        {number('Size (pt)', 'size', size, setSize)}
        <div className="lw-style-checks">
          {check('Bold', 'bold', bold, setBold)}
          {check('Italic', 'italic', italic, setItalic)}
          {check('Underline', 'underline', underline, setUnderline)}
        </div>
        {select('Font colour', 'colour', colour, setColour, [{ id: 'auto', name: 'Automatic' }, ...COLOURS, ...(look.color && !COLOURS.some((c) => c.id === look.color) ? [{ id: look.color, name: `As it is (#${look.color})` }] : [])])}
        {select('Alignment', 'align', align, setAlign, [...ALIGNS, ...(ALIGNS.some((x) => x.id === look.align) ? [] : [{ id: look.align, name: 'As it is' }])])}
        {number('Space before (pt)', 'before', before, setBefore)}
        {number('Space after (pt)', 'after', after, setAfter)}
        {select('Line spacing', 'line', line, setLine, lines)}
        {number('Left indent (in)', 'left', left, setLeft)}
        {select('First line', 'special', special, setSpecial, [{ id: 'none', name: 'None' }, { id: 'first', name: 'Indented' }, { id: 'hanging', name: 'Hanging' }])}
        {special !== 'none' && number('By (in)', 'by', by, setBy)}
      </div>
    </Modal>
  )
}

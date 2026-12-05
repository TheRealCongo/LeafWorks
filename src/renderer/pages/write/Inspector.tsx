/**
 * The Inspector: the selected block's properties, or the cover's fields when the cover is selected (Cover.tsx). A
 * block's edits go through an op (replaceBlocks) when the field is committed (Enter or leaving the field), so each is one
 * undo step; its text fields take TG inline markup (**bold**, *italic*, [link](https://...)). The cover's fields are
 * plain text.
 */
import { useEffect, useMemo, useState } from 'react'
import { ImagePlus, Minus, Plus } from 'lucide-react'
import type { Block, Inline, PressDoc } from '@shared/tg/model'
import { parseInline, plainText, serializeInline } from '@shared/tg/inline'
import { canonicalBlock } from '@shared/tg/serialize'
import { replaceBlocks } from '@shared/ops/docOps'
import { Pane } from '../../ui/Pane'
import { apply, COVER, currentDoc, info, useDocs } from '../../store/documents'
import { notify } from '../../store/notices'
import { CoverPanel, useCoverName } from './Cover'

/** Replaces one block with an edited copy, as an op; keeps the Inspector on the new block. */
export function commit(docId: string, next: Block): void {
  const md = canonicalBlock(next, '\n')
  const r = apply(docId, (d) => replaceBlocks(d, { id: next.id }, null, md))
  if (r?.added[0]) useDocs.setState({ selected: r.added[0] })
}

function TextField({ label, value, onCommit, mono, area, hint }: { label: string; value: string; onCommit: (v: string) => void; mono?: boolean; area?: boolean; hint?: string }): JSX.Element {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const done = (): void => {
    if (v !== value) onCommit(v)
  }
  const props = {
    className: mono ? 'field num' : 'field',
    value: v,
    'data-field': label,
    onChange: (e: { target: { value: string } }) => setV(e.target.value),
    onBlur: done
  }
  return (
    <label className="insp-field">
      <span className="cap">{label}</span>
      {area ? (
        <textarea {...props} rows={4} />
      ) : (
        <input
          {...props}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              done()
            } else if (e.key === 'Escape') setV(value)
          }}
        />
      )}
      {hint && <span className="hint">{hint}</span>}
    </label>
  )
}

function ReadOnly({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="insp-field">
      <span className="cap">{label}</span>
      <span className="num value" data-readonly={label}>
        {value || '—'}
      </span>
    </div>
  )
}

/** The lead-in title: the bold run a numbered paragraph starts with ("**Before you start.**"). */
function splitLeadIn(text: Inline): { lead: string; rest: Inline } {
  const first = text[0]
  if (first?.marks?.includes('bold') && !first.href) return { lead: first.text, rest: text.slice(1) }
  return { lead: '', rest: text }
}

function ParaFields({ docId, b }: { docId: string; b: Extract<Block, { type: 'para' }> }): JSX.Element {
  const { lead, rest } = splitLeadIn(b.text)
  return (
    <>
      <ReadOnly label="Label" value={b.numbered ? (b.label ?? '') : 'Not numbered'} />
      {b.numbered && (
        <TextField
          label="Lead-in title"
          value={lead.trim()}
          hint="The bold words the paragraph starts with."
          onCommit={(v) => {
            const t = v.trim()
            const restText = lead ? rest : b.text
            const leadRun = t ? [{ text: /[.:!?]$/.test(t) ? `${t}` : `${t}.`, marks: ['bold' as const] }] : []
            const joined = t && plainText(restText) && !plainText(restText).startsWith(' ') ? [...leadRun, { text: ' ' }, ...restText] : [...leadRun, ...restText]
            commit(docId, { ...b, text: joined })
          }}
        />
      )}
      <TextField label="Text" area value={serializeInline(b.text)} onCommit={(v) => commit(docId, { ...b, text: parseInline(v.replace(/\s*\n\s*/g, ' ')) })} />
    </>
  )
}

function TableFields({ docId, b }: { docId: string; b: Extract<Block, { type: 'table' }> }): JSX.Element {
  const cols = b.rows[0]?.length ?? 0
  const widths = b.widths ?? Array.from({ length: cols }, () => 0)
  const setCols = (n: number): void => {
    if (n < 1) return
    const rows = b.rows.map((r) => (n > r.length ? [...r, ...Array.from({ length: n - r.length }, () => [] as Inline)] : r.slice(0, n)))
    const w = b.widths ? (n > b.widths.length ? [...b.widths, ...Array.from({ length: n - b.widths.length }, () => b.widths![b.widths!.length - 1] ?? 10)] : b.widths.slice(0, n)) : null
    commit(docId, { ...b, rows, widths: w })
  }
  return (
    <>
      <ReadOnly label="Number" value={b.caption?.number ? `Table ${b.caption.number}` : 'No caption'} />
      <TextField label="Caption" value={b.caption ? serializeInline(b.caption.text) : ''} onCommit={(v) => commit(docId, { ...b, caption: v.trim() ? { number: b.caption?.number ?? null, text: parseInline(v.trim()) } : null })} />
      <div className="insp-field">
        <span className="cap">Columns</span>
        <span className="row-ctl">
          <button type="button" className="iconbtn" aria-label="One column fewer" disabled={cols <= 1} onClick={() => setCols(cols - 1)}>
            <Minus />
          </button>
          <span className="num value">{cols}</span>
          <button type="button" className="iconbtn" aria-label="One column more" onClick={() => setCols(cols + 1)}>
            <Plus />
          </button>
        </span>
        <span className="hint">The first row is the header.</span>
      </div>
      <TextField
        label="Column widths"
        mono
        value={b.widths ? b.widths.join(' ') : ''}
        hint={`Relative widths, one per column (${cols}). Empty makes them equal.`}
        onCommit={(v) => {
          const parts = v.trim() ? v.trim().split(/[\s,]+/).map(Number) : null
          if (parts && (parts.length !== cols || parts.some((x) => !(x > 0)))) {
            notify('warn', `Give ${cols} positive numbers, one per column, or leave the field empty for equal widths.`)
            return
          }
          commit(docId, { ...b, widths: parts })
        }}
      />
      {void widths}
    </>
  )
}

function FigureFields({ docId, b }: { docId: string; b: Extract<Block, { type: 'figure' }> }): JSX.Element {
  const doc = info(docId)
  return (
    <>
      <ReadOnly label="Number" value={b.caption.number ? `Figure ${b.caption.number}` : ''} />
      <div className="insp-field">
        <span className="cap">Image</span>
        <span className="num value">{b.path}</span>
        <button
          type="button"
          className="btn sm"
          disabled={!doc?.path}
          title={doc?.path ? 'Pick a picture; one from outside the document folder is copied into figures/' : 'Save the document first'}
          onClick={async () => {
            if (!doc?.path) return
            const picked = await window.press.files.pickOpen('any')
            if (!picked?.[0]) return
            try {
              const rel = await window.press.files.importFigure(doc.path, picked[0])
              commit(docId, { ...b, path: rel })
            } catch (e) {
              notify('error', e instanceof Error ? e.message : String(e))
            }
          }}
        >
          <ImagePlus />
          Choose image
        </button>
      </div>
      <TextField
        label="Width (%)"
        mono
        value={String(b.width)}
        hint="Of the text width, 1 to 100."
        onCommit={(v) => {
          const n = Number(v)
          if (!Number.isFinite(n) || n < 1 || n > 100) {
            notify('warn', 'Give a width from 1 to 100 (percent of the text width).')
            return
          }
          commit(docId, { ...b, width: Math.round(n) })
        }}
      />
      <TextField label="Caption" value={serializeInline(b.caption.text)} onCommit={(v) => commit(docId, { ...b, caption: { ...b.caption, text: parseInline(v.trim()) } })} />
    </>
  )
}

function PartFields({ docId, b }: { docId: string; b: Extract<Block, { type: 'part' }> }): JSX.Element {
  return (
    <>
      <ReadOnly label="Number" value={`${b.kind === 'chapter' ? 'Chapter' : 'Appendix'} ${b.num}`} />
      <TextField label="Title" value={b.title} onCommit={(v) => commit(docId, { ...b, title: v.trim() })} />
      <TextField
        label="Header words"
        value={b.header}
        hint="1 to 3 words, shown big above the chapter band."
        onCommit={(v) => {
          const words = v.trim().split(/\s+/).filter(Boolean)
          if (words.length < 1 || words.length > 3) {
            notify('warn', 'The header needs 1 to 3 words.')
            return
          }
          commit(docId, { ...b, header: words.join(' ') })
        }}
      />
    </>
  )
}

function Fields({ docId, b }: { docId: string; b: Block }): JSX.Element {
  switch (b.type) {
    case 'para': return <ParaFields docId={docId} b={b} />
    case 'table': return <TableFields docId={docId} b={b} />
    case 'figure': return <FigureFields docId={docId} b={b} />
    case 'part': return <PartFields docId={docId} b={b} />
    case 'band':
      return (
        <>
          {b.section && <ReadOnly label="Numeral" value={b.numeral ?? ''} />}
          <TextField label="Text" value={serializeInline(b.title)} onCommit={(v) => commit(docId, { ...b, title: parseInline(v.trim()) })} />
        </>
      )
    case 'subhead':
    case 'note':
      return <TextField label="Text" area value={serializeInline(b.text)} onCommit={(v) => commit(docId, { ...b, text: parseInline(v.replace(/\s*\n\s*/g, ' ')) })} />
    case 'bullet':
      return (
        <>
          <TextField label="Text" area value={serializeInline(b.text)} onCommit={(v) => commit(docId, { ...b, text: parseInline(v.replace(/\s*\n\s*/g, ' ')) })} />
          <div className="insp-field">
            <span className="cap">List level</span>
            <span className="chip-group">
              {([1, 2] as const).map((l) => (
                <button key={l} type="button" className={b.level === l ? 'chip lit' : 'chip'} onClick={() => b.level !== l && commit(docId, { ...b, level: l })}>
                  {l}
                </button>
              ))}
            </span>
            <span className="hint">Tab and Shift+Tab in the editor do the same.</span>
          </div>
        </>
      )
    case 'comment':
      return <TextField label="Comment" value={b.text} hint="Editorial comments are never published." onCommit={(v) => commit(docId, { ...b, text: v.replace(/\s*\n\s*/g, ' ') })} />
    case 'raw':
      return <TextField label="Kept as written" area value={b.text} hint="LeafWorks doesn't reformat this block. Preflight reports it as unsupported markup." onCommit={(v) => commit(docId, { ...b, text: v })} />
    case 'front':
      return <ReadOnly label="Front part" value={b.which} />
    case 'pagebreak':
      return <ReadOnly label="Page break" value="The next block starts a new page." />
  }
}

const KIND: Record<Block['type'], string> = {
  front: 'Front part',
  part: 'Chapter or appendix',
  band: 'Section band',
  subhead: 'Subhead',
  para: 'Paragraph',
  note: 'Note',
  bullet: 'Bullet',
  table: 'Table',
  figure: 'Figure',
  pagebreak: 'Page break',
  comment: 'Editorial comment',
  raw: 'Raw block'
}

export function InspectorPane(): JSX.Element {
  const focused = useDocs((s) => s.focused)
  const selected = useDocs((s) => s.selected)
  const issues = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.issues)
  const coverName = useCoverName()
  const block = useMemo(() => {
    const d: PressDoc | null = focused ? currentDoc(focused) : null
    return d?.blocks.find((b) => b.id === selected) ?? null
  }, [focused, selected, issues]) // eslint-disable-line react-hooks/exhaustive-deps
  // The cover selected: its fields that don't print on it (src/renderer/pages/write/Cover.tsx).
  if (focused && selected === COVER) {
    return (
      <Pane id="inspector" title="Inspector" badge={coverName}>
        <CoverPanel key={focused} docId={focused} />
      </Pane>
    )
  }
  return (
    <Pane id="inspector" title="Inspector" badge={block ? KIND[block.type] : undefined}>
      {!block || !focused ? (
        <p className="placeholder-text">Put the cursor in a block to see its properties here.</p>
      ) : (
        <div className="inspector" data-inspector={block.type} key={block.id}>
          <Fields docId={focused} b={block} />
        </div>
      )}
    </Pane>
  )
}

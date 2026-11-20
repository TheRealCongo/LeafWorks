/**
 * The live preview of a guided document: the assembled text read as a TG document and drawn as plain structure
 * (chapters, section bands, numbered paragraphs, notes, bullets, tables). It is read only. A `[question]` that is still
 * waiting for its answer is marked.
 */
import { Fragment, useMemo } from 'react'
import type { Block, Inline } from '@shared/tg/model'
import { getMeta } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function Runs({ runs, markers }: { runs: Inline; markers: RegExp | null }): JSX.Element {
  return (
    <>
      {runs.map((run, i) => {
        const parts = markers ? run.text.split(markers) : [run.text]
        let node: JSX.Element = (
          <>
            {parts.map((p, k) =>
              k % 2 === 1 ? (
                <mark key={k} className="gp-todo">
                  {p}
                </mark>
              ) : (
                <Fragment key={k}>{p}</Fragment>
              )
            )}
          </>
        )
        if (run.marks?.includes('italic')) node = <em>{node}</em>
        if (run.marks?.includes('bold')) node = <strong>{node}</strong>
        return <Fragment key={i}>{node}</Fragment>
      })}
    </>
  )
}

function BlockView({ b, markers }: { b: Block; markers: RegExp | null }): JSX.Element | null {
  switch (b.type) {
    case 'front':
      return <h3 className="gp-part">{b.which}</h3>
    case 'part':
      return (
        <h3 className="gp-part">
          {b.kind === 'chapter' ? 'Chapter' : 'Appendix'} {b.num} - {b.title}
        </h3>
      )
    case 'band':
      return (
        <h4 className="gp-band">
          {b.section ? `Section ${b.numeral ?? ''} - ` : ''}
          <Runs runs={b.title} markers={markers} />
        </h4>
      )
    case 'subhead':
      return (
        <h5 className="gp-sub">
          <Runs runs={b.text} markers={markers} />
        </h5>
      )
    case 'para':
      return (
        <p className="gp-para" data-label={b.numbered ? (b.label ?? '') : undefined}>
          {b.numbered && b.label ? <span className="gp-label">{b.label}.</span> : null} <Runs runs={b.text} markers={markers} />
        </p>
      )
    case 'note':
      return (
        <blockquote className="gp-note">
          <Runs runs={b.text} markers={markers} />
        </blockquote>
      )
    case 'bullet':
      return (
        <p className="gp-bullet" data-level={b.level}>
          <Runs runs={b.text} markers={markers} />
        </p>
      )
    case 'table':
      return (
        <table className="gp-table">
          <tbody>
            {b.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (r === 0 ? <th key={c}><Runs runs={cell} markers={markers} /></th> : <td key={c}><Runs runs={cell} markers={markers} /></td>))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'figure':
      return (
        <p className="gp-para">
          <em>
            Figure {b.caption.number ?? ''} <Runs runs={b.caption.text} markers={markers} />
          </em>
        </p>
      )
    case 'pagebreak':
      return <hr className="gp-break" />
    case 'raw':
      return <pre className="gp-raw">{b.text}</pre>
    case 'comment':
      return null
  }
}

export function GuidedPreview({ text, waiting }: { text: string; /** The questions not answered yet: `[question]` stands in the text for each. */ waiting: string[] }): JSX.Element {
  const doc = useMemo(() => parseTg(text), [text])
  const markers = useMemo(() => (waiting.length ? new RegExp(`(${waiting.map((q) => escapeRe(`[${q}]`)).join('|')})`) : null), [waiting])
  const title = getMeta(doc, 'title')
  const when = [getMeta(doc, 'date'), getMeta(doc, 'author')].filter(Boolean).join(' · ')
  return (
    <section className="guided-preview" aria-label="Preview of the document" data-guided-preview tabIndex={0}>
      {title !== undefined && (
        <h2 className="gp-title">
          <Runs runs={[{ text: title }]} markers={markers} />
        </h2>
      )}
      {when && <p className="gp-when">{when}</p>}
      {doc.blocks.map((b) => (
        <BlockView key={b.id} b={b} markers={markers} />
      ))}
    </section>
  )
}

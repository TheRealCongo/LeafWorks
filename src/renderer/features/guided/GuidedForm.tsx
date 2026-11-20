/**
 * The guided form (Library › Templates › Guided): the questions of a document type in order, each with its help, an
 * input for its kind, and the example of a finished document beside it; a live preview of the document the answers
 * make; Create, Discard and Start from. Everything on it is a button or a field, so the keyboard reaches all of it.
 */
import { ArrowDown, ArrowLeft, ArrowUp, Plus, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { assemble, exampleName, exampleSection } from '@shared/kits'
import type { Kit, KitPart, KitType } from '@shared/kits'
import { createGuided, discardGuided, formValues, guidedKey, leaveGuided, setAnswer, startFromExample, useGuided } from './index'
import { GuidedPreview } from './Preview'
import './guided.css'

interface PartProps {
  kit: Kit
  type: KitType
  part: KitPart
  value: string | string[] | undefined
}

/** The example beside a question: read only, with where it comes from. */
function Example({ kit, part }: { kit: Kit; part: KitPart }): JSX.Element | null {
  const text = exampleSection(kit, part)
  if (!part.example || text === null) return null
  return (
    <aside className="gpart-example" aria-label={`Example for: ${part.question}`} data-part-example={part.id}>
      <p className="gpart-example-src">
        How {exampleName(part.example.file)} wrote it <span>({part.example.heading})</span>
      </p>
      <pre className="gpart-example-text" tabIndex={0}>
        {text}
      </pre>
    </aside>
  )
}

function Paragraphs({ kit, type, part, value, labelId }: PartProps & { labelId: string }): JSX.Element {
  const items = Array.isArray(value) && value.length ? value : ['']
  const boxes = useRef(new Map<number, HTMLTextAreaElement>())
  const [focus, setFocus] = useState<number | null>(null)
  useEffect(() => {
    if (focus === null) return
    boxes.current.get(focus)?.focus()
    setFocus(null)
  }, [focus])
  const put = (next: string[], focusAt?: number): void => {
    setAnswer(kit.id, type.id, part.id, next)
    if (focusAt !== undefined) setFocus(focusAt)
  }
  const edit = (i: number, text: string): void => put(items.map((s, k) => (k === i ? text : s)))
  const move = (i: number, to: number): void => {
    const next = [...items]
    next.splice(to, 0, next.splice(i, 1)[0])
    put(next, to)
  }
  const numbering = part.number === 'tg' ? 'Numbered in the document' : part.number === 'list' ? 'Numbered 1, 2, 3' : null
  return (
    <div role="group" aria-labelledby={labelId} className="gpart-items" data-part-items={part.id}>
      {numbering && <p className="gpart-numbering">{numbering}</p>}
      {items.map((text, i) => (
        <div className="gpart-item" key={i} data-part-item={part.id} data-index={i}>
          <span className="gpart-n num" aria-hidden="true">
            {i + 1}
          </span>
          <textarea
            className="field"
            rows={2}
            value={text}
            ref={(el) => {
              if (el) boxes.current.set(i, el)
              else boxes.current.delete(i)
            }}
            aria-label={`${part.question} Paragraph ${i + 1}`}
            data-part-input={part.id}
            onChange={(e) => edit(i, e.target.value)}
            onKeyDown={(e) => {
              // Enter starts the next paragraph, as in a list; Shift+Enter keeps the line break (it becomes a space).
              if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                const next = [...items]
                next.splice(i + 1, 0, '')
                put(next, i + 1)
              }
            }}
          />
          <span className="gpart-item-acts">
            <button type="button" className="iconbtn" aria-label={`Move paragraph ${i + 1} up`} title="Move up" disabled={i === 0} data-part-up={part.id} onClick={() => move(i, i - 1)}>
              <ArrowUp />
            </button>
            <button type="button" className="iconbtn" aria-label={`Move paragraph ${i + 1} down`} title="Move down" disabled={i === items.length - 1} data-part-down={part.id} onClick={() => move(i, i + 1)}>
              <ArrowDown />
            </button>
            <button
              type="button"
              className="iconbtn"
              aria-label={`Remove paragraph ${i + 1}`}
              title="Remove"
              data-part-remove={part.id}
              onClick={() => put(items.length > 1 ? items.filter((_, k) => k !== i) : [''], Math.max(0, Math.min(i, items.length - 2)))}
            >
              <X />
            </button>
          </span>
        </div>
      ))}
      <button type="button" className="btn sm" data-part-add={part.id} onClick={() => put([...items, ''], items.length)}>
        <Plus /> Add paragraph
      </button>
    </div>
  )
}

function Part(props: PartProps): JSX.Element {
  const { kit, type, part, value } = props
  const id = useId()
  const set = (v: string): void => setAnswer(kit.id, type.id, part.id, v)
  const text = typeof value === 'string' ? value : ''
  const hasExample = !!part.example && exampleSection(kit, part) !== null
  return (
    <section className={hasExample ? 'gpart has-example' : 'gpart'} data-part={part.id} data-kind={part.kind}>
      <div className="gpart-ask">
        {part.kind === 'paragraphs' ? (
          <p className="gpart-q" id={`${id}-q`}>
            {part.question}
            {part.optional && <span className="gpart-opt"> (optional)</span>}
          </p>
        ) : (
          <label className="gpart-q" htmlFor={`${id}-in`}>
            {part.question}
            {part.optional && <span className="gpart-opt"> (optional)</span>}
          </label>
        )}
        {part.help && (
          <p className="gpart-help" id={`${id}-help`}>
            {part.help}
          </p>
        )}
        {part.kind === 'line' && <input type="text" className="field" id={`${id}-in`} value={text} aria-describedby={part.help ? `${id}-help` : undefined} data-part-input={part.id} onChange={(e) => set(e.target.value)} />}
        {part.kind === 'text' && <textarea className="field" rows={5} id={`${id}-in`} value={text} aria-describedby={part.help ? `${id}-help` : undefined} data-part-input={part.id} onChange={(e) => set(e.target.value)} />}
        {part.kind === 'pick' && (
          <div className="gpart-pick">
            <select className="field" aria-label={`${part.question} Pick from the list`} value={(kit.lists[part.list ?? ''] ?? []).includes(text) ? text : ''} data-part-pick={part.id} onChange={(e) => set(e.target.value)}>
              <option value="">Pick from the list</option>
              {(kit.lists[part.list ?? ''] ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <input type="text" className="field" id={`${id}-in`} value={text} placeholder="Or type your own" aria-describedby={part.help ? `${id}-help` : undefined} data-part-input={part.id} onChange={(e) => set(e.target.value)} />
          </div>
        )}
        {part.kind === 'paragraphs' && <Paragraphs {...props} labelId={`${id}-q`} />}
      </div>
      <Example kit={kit} part={part} />
    </section>
  )
}

function isAnswered(v: string | string[] | undefined): boolean {
  return Array.isArray(v) ? v.some((s) => s.trim()) : !!v?.trim()
}

export function GuidedForm({ kit, type }: { kit: Kit; type: KitType }): JSX.Element {
  const answers = useGuided((s) => s.answers[guidedKey(kit.id, type.id)])
  const author = useGuided((s) => s.author)
  const text = useMemo(() => assemble(kit, type.id, answers ?? {}, formValues(type, author)), [kit, type, answers, author])
  const waiting = useMemo(() => type.parts.filter((p) => !p.optional && !isAnswered(answers?.[p.id])).map((p) => p.question), [type, answers])
  return (
    <div className="guided" data-guided={`${kit.id}/${type.id}`}>
      <header className="guided-head">
        <button type="button" className="btn sm" data-guided-back title="Back to the templates. What you typed is kept." onClick={leaveGuided}>
          <ArrowLeft /> Templates
        </button>
        <h3 className="guided-title">{type.label}</h3>
        <span className="guided-meta">
          {kit.unit.short} · {type.group}
        </span>
        <span className="grow" />
        <button type="button" className="btn" data-guided-discard onClick={() => void discardGuided(kit.id, type.id)}>
          Discard
        </button>
        <button type="button" className="btn primary" data-guided-create title="Open the document in Write" onClick={() => createGuided(kit.id, type.id)}>
          Create
        </button>
      </header>
      {type.examples.length > 0 && (
        <div className="guided-start" role="group" aria-label="Start from a finished document">
          <span className="guided-start-label">Start from</span>
          {type.examples.map((file) => (
            <button key={file} type="button" className="btn sm outline" data-start-from={file} title={`Open a copy of ${exampleName(file)} as a new document`} onClick={() => startFromExample(kit.id, type.id, file)}>
              {exampleName(file)}
            </button>
          ))}
        </div>
      )}
      <div className="guided-body">
        <form className="guided-form" aria-label={`Questions for ${type.label}`} onSubmit={(e) => e.preventDefault()} data-guided-form>
          {type.parts.map((part) => (
            <Part key={part.id} kit={kit} type={type} part={part} value={answers?.[part.id]} />
          ))}
        </form>
        <GuidedPreview text={text} waiting={waiting} />
      </div>
    </div>
  )
}

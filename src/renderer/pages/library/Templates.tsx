/**
 * Library › Templates: the built-in templates and the user's own, each with the thumbnail of its first page, and the
 * Word templates with a plain icon. Click one to start a new, unsaved document from it.
 */
import { FileText, LayoutTemplate } from 'lucide-react'
import { useEffect } from 'react'
import type { TemplateEntry } from '@shared/api'
import { findType, openGuided, refreshKits, typesByGroup, useGuided } from '../../features/guided'
import { GuidedForm } from '../../features/guided/GuidedForm'
import { newFromTemplate, newFromWordTemplate, refreshTemplates, useTemplates } from '../../features/templates'
import { WORD_TEMPLATES } from '../../word/template'
import { Pane } from '../../ui/Pane'
import { usePages } from '../../store/pages'

function Card({ t }: { t: TemplateEntry }): JSX.Element {
  return (
    <li>
      <button type="button" className="template-card" data-template={t.id} data-template-kind={t.kind} title={`New document from ${t.name}`} onClick={() => void newFromTemplate(t)}>
        <span className="thumb">{t.thumb ? <img src={t.thumb} alt="" draggable={false} /> : <LayoutTemplate />}</span>
        <span className="name">{t.name}</span>
        <span className="what">{t.description}</span>
        <span className="style">{t.style}</span>
      </button>
    </li>
  )
}

function Group({ title, items }: { title: string; items: TemplateEntry[] }): JSX.Element | null {
  if (!items.length) return null
  return (
    <section className="template-group" aria-label={title}>
      <h3>{title}</h3>
      <ul className="template-grid">
        {items.map((t) => (
          <Card key={`${t.kind}:${t.id}`} t={t} />
        ))}
      </ul>
    </section>
  )
}

/** The Word templates: each opens a new, unsaved .docx on the Write page. */
function WordGroup(): JSX.Element {
  return (
    <section className="template-group" aria-label="Word documents">
      <h3>Word documents</h3>
      <ul className="template-grid">
        {WORD_TEMPLATES.map((t) => (
          <li key={t.id}>
            <button type="button" className="template-card" data-word-template={t.id} title={`New Word document from ${t.name}`} onClick={() => void newFromWordTemplate(t.id)}>
              <span className="thumb">
                <FileText />
              </span>
              <span className="name">{t.name}</span>
              <span className="what">{t.description}</span>
              <span className="style">Word</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The kits' document types, listed by group; picking one opens its form. A kit that could not be used says why. */
function GuidedGroup(): JSX.Element | null {
  const { kits, problems } = useGuided()
  if (!kits.length && !problems.length) return null
  return (
    <section className="template-group" aria-label="Guided" data-guided-list>
      <h3>Guided</h3>
      {problems.map((p) => (
        <p key={p.folder} className="guided-problem" role="alert" data-guided-problem={p.folder}>
          {p.message}
        </p>
      ))}
      {typesByGroup(kits).map(({ group, items }) => (
        <div key={group} data-guided-group={group}>
          <h4 className="template-subgroup">{group}</h4>
          <ul className="template-grid">
            {items.map(({ kit, type }) => (
              <li key={`${kit.id}/${type.id}`}>
                <button type="button" className="template-card guided-card" data-guided-type={`${kit.id}/${type.id}`} title={`Answer the questions for a ${type.label}`} onClick={() => void openGuided(kit.id, type.id)}>
                  <span className="name">{type.label}</span>
                  <span className="what">
                    {kit.unit.short} · {type.parts.length} {type.parts.length === 1 ? 'question' : 'questions'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}

export function TemplatesPane(): JSX.Element {
  const { entries, loaded, error } = useTemplates()
  const page = usePages((s) => s.page)
  const guided = useGuided()
  // The list is read when the Library is shown, so a template saved a moment ago is there.
  useEffect(() => {
    if (page === 'library') {
      void refreshTemplates()
      void refreshKits()
    }
  }, [page])
  const builtin = entries.filter((e) => e.kind === 'builtin')
  const own = entries.filter((e) => e.kind === 'user')
  const form = guided.open ? findType(guided.kits, guided.open.kitId, guided.open.typeId) : null
  if (form) {
    return (
      <Pane id="templates" title="Templates">
        <GuidedForm kit={form.kit} type={form.type} />
      </Pane>
    )
  }
  return (
    <Pane id="templates" title="Templates" badge={entries.length ? String(entries.length) : undefined}>
      {error ? (
        <div className="placeholder" role="alert">
          <p>{error}</p>
        </div>
      ) : !loaded ? (
        <div className="placeholder">
          <LayoutTemplate />
          <p>Reading the templates…</p>
        </div>
      ) : (
        <div className="templates" data-templates>
          <GuidedGroup />
          <Group title="Built in" items={builtin} />
          <WordGroup />
          <Group title="Yours" items={own} />
          {!own.length && <p className="templates-hint">Save a document as a template (Ctrl+K, then Save as template) and it appears here.</p>}
        </div>
      )}
    </Pane>
  )
}

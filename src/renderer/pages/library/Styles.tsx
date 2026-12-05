/**
 * Library › Styles: the built-in styles and the user's own (`%APPDATA%\LeafWorks\styles\<id>\`, docs/spec/files.md,
 * Styles). "Use for this document" gives the TG document in front that style (the Style readout does the same); the
 * style it prints in says "In use". Built-in styles can't be edited; Duplicate copies one into the user's folder, where
 * its files can be.
 */
import { Check, Copy, FolderOpen, Palette, RefreshCw } from 'lucide-react'
import { useEffect } from 'react'
import { BUILTIN_STYLES, type StyleManifest } from '@shared/styles/manifest'
import { duplicateStyle, refreshStyles, useStyles } from '../../features/styles'
import { pageLine, switchStyle } from '../../features/styleList'
import { useDocs } from '../../store/documents'
import { usePages } from '../../store/pages'
import { Pane } from '../../ui/Pane'

function StyleRow({ style, dir }: { style: StyleManifest; dir: string | null }): JSX.Element {
  const doc = useDocs((s) => s.docs.find((d) => d.id === s.focused))
  const using = !!doc && !doc.unknownStyle && doc.styleId === style.id
  return (
    <li className={using ? 'style-row lw-in-use' : 'style-row'} data-style-id={style.id} data-style-kind={dir ? 'user' : 'builtin'}>
      <div className="style-text">
        <span className="style-name">{style.name}</span>
        <span className="style-what">{style.description}</span>
        <span className="style-page">{pageLine(style)}</span>
      </div>
      <div className="style-actions">
        {using ? (
          <button type="button" className="btn" disabled title={`${doc.name} prints in ${style.name}`} data-style-in-use={style.id}>
            <Check /> In use
          </button>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={!doc}
            title={doc ? `Print ${doc.name} in the ${style.name} style` : 'Open a TG document first'}
            data-style-use={style.id}
            onClick={() => doc && switchStyle(doc.id, style.id, 'library')}
          >
            <Check /> Use for this document
          </button>
        )}
        <button type="button" className="btn" title={`Copy ${style.name} into your styles folder, to change it`} data-style-duplicate={style.id} onClick={() => void duplicateStyle(style)}>
          <Copy /> Duplicate
        </button>
        {dir && (
          <button type="button" className="btn" title="Show this style's files" data-style-show={style.id} onClick={() => void window.press.files.showInFolder(`${dir}\\style.json`)}>
            <FolderOpen /> Show files
          </button>
        )}
      </div>
    </li>
  )
}

export function StylesPane(): JSX.Element {
  const { listing, error } = useStyles()
  const page = usePages((s) => s.page)
  const docName = useDocs((s) => s.docs.find((d) => d.id === s.focused)?.name)
  // The folder is read again when the Library is shown, so a style added a moment ago is there.
  useEffect(() => {
    if (page === 'library') void refreshStyles()
  }, [page])
  const user = listing?.user ?? []
  return (
    <Pane
      id="styles"
      title="Styles"
      badge={String(BUILTIN_STYLES.length + user.length)}
      actions={
        <button type="button" className="btn" title="Read your styles folder again, and the styles' files" data-styles-reload onClick={() => void refreshStyles()}>
          <RefreshCw /> Reload
        </button>
      }
    >
      <div className="styles" data-styles>
        <p className="templates-hint lw-styles-intro" data-styles-intro>
          <Palette /> A style decides how a document looks when it prints: the cover, the title bands, the fonts and the page. Use for this document gives{' '}
          {docName ? `the document in front, ${docName},` : 'the document in front'} that look; Style in the top bar does the same.
        </p>
        {error && (
          <p className="guided-problem" role="alert">
            {error}
          </p>
        )}
        <section className="template-group" aria-label="Built in">
          <h3>Built in</h3>
          <ul className="style-list">
            {BUILTIN_STYLES.map((s) => (
              <StyleRow key={s.id} style={s} dir={null} />
            ))}
          </ul>
        </section>
        <section className="template-group" aria-label="Yours">
          <h3>Yours</h3>
          {user.length > 0 && (
            <ul className="style-list">
              {user.map((e) => (
                <StyleRow key={e.style.id} style={e.style} dir={e.dir} />
              ))}
            </ul>
          )}
          {listing?.problems.map((p) => (
            <p key={`${p.folder}:${p.message}`} className="guided-problem" role="alert" data-style-problem={p.folder}>
              {p.folder}: {p.message}
            </p>
          ))}
          <p className="templates-hint">
            <Copy /> Duplicate a style to make one of your own; it goes in {listing?.folder ?? 'your styles folder'}, where its files can be changed.
          </p>
        </section>
      </div>
    </Pane>
  )
}

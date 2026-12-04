/**
 * Library › Styles: the built-in styles and the user's own (`%APPDATA%\LeafWorks\styles\<id>\`, docs/spec/files.md,
 * Styles). Built-in styles can't be edited; Duplicate copies one into the user's folder, where its files can be.
 * A document uses a style through its `style:` key.
 */
import { Copy, FolderOpen, Palette, RefreshCw } from 'lucide-react'
import { useEffect } from 'react'
import { BUILTIN_STYLES, type StyleManifest } from '@shared/styles/manifest'
import { duplicateStyle, refreshStyles, useStyles } from '../../features/styles'
import { usePages } from '../../store/pages'
import { Pane } from '../../ui/Pane'

const pt = (n: number): string => `${Math.round(n * 100) / 100}`

/** The page in one line: size and margins in inches. */
function pageLine(s: StyleManifest): string {
  const m = s.page.margin
  const all = [m.top, m.right, m.bottom, m.left]
  const inches = all.every((v) => v === m.top) ? `${pt(m.top / 72)} in margins` : `margins ${all.map((v) => pt(v / 72)).join(' / ')} in`
  return `${s.page.size === 'a4' ? 'A4' : 'Letter'}, ${inches}${s.structure.cover ? ', cover' : ''}`
}

function StyleRow({ style, dir }: { style: StyleManifest; dir: string | null }): JSX.Element {
  return (
    <li className="style-row" data-style-id={style.id} data-style-kind={dir ? 'user' : 'builtin'}>
      <div className="style-text">
        <span className="style-name">{style.name}</span> <code className="style-id">{style.id}</code>
        <span className="style-what">{style.description}</span>
        <span className="style-page">{pageLine(style)}</span>
      </div>
      <div className="style-actions">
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
          {!user.length && (
            <p className="templates-hint">
              <Palette /> Duplicate a style to make one of your own. It goes in {listing?.folder ?? 'your styles folder'}, and a document uses it with its id in the <code>style:</code> key.
            </p>
          )}
        </section>
      </div>
    </Pane>
  )
}

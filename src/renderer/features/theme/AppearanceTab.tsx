// Settings › Appearance: the presets (Light, Dark, High contrast) and your own themes, Duplicate / Import / Export,
// the color editor for your own themes, then the app colour: LeafWorks' own, or Studio's swatches and a hue.
import { useState } from 'react'
import { Copy, Download, Trash, Upload } from 'lucide-react'
import type { ThemeDef } from '@shared/api'
import { notify } from '../../store/notices'
import { updateTheme, useSettings } from '../../store/settings'
import { confirmDialog } from '../../ui/dialogs'
import { Field, TextInput } from '../../ui/Field'
import { Toggle } from '../../ui/Toggle'
import { ACCENT_SWATCHES, accentRgb, resolveAccent, type AccentChoice } from './accent'
import {
  BUILTIN_THEMES,
  THEME_TOKENS,
  TOKEN_LABELS,
  duplicateTheme,
  findTheme,
  importTheme,
  missingTokens,
  themeFileText
} from './themes'

const rgbCss = (choice: AccentChoice, dark: boolean): string => `rgb(${accentRgb(choice, dark).join(',')})`
const swatchName = (c: AccentChoice): string => (typeof c === 'number' ? `Hue ${c}` : c === 'white' ? 'White' : c === 'black' ? 'Black' : 'LeafWorks colour')

/** The theme's name. An empty name isn't kept: a theme needs one to be read back. */
function NameField({ name, onChange }: { name: string; onChange: (name: string) => void }): JSX.Element {
  const [text, setText] = useState(name)
  return (
    <Field label="Name">
      <TextInput
        value={text}
        aria-label="Theme name"
        onChange={(e) => {
          setText(e.target.value)
          if (e.target.value.trim()) onChange(e.target.value.trim())
        }}
        onBlur={() => setText(name)}
      />
    </Field>
  )
}

export function AppearanceTab(): JSX.Element {
  const s = useSettings((st) => st.settings.theme)
  const theme = findTheme(s.id, s.custom)
  const editable = s.custom.some((t) => t.id === theme.id)
  const choice = resolveAccent(theme, s)
  const own = s.accentHue === null && !s.accentSwatch

  const changeCustom = (patch: Partial<ThemeDef>): void =>
    updateTheme({ custom: s.custom.map((t) => (t.id === theme.id ? { ...t, ...patch } : t)) })

  const duplicate = (): void => {
    const copy = duplicateTheme(theme, s.custom)
    updateTheme({ custom: [...s.custom, copy], id: copy.id })
    notify('ok', `Made “${copy.name}”. Change any color below.`)
  }

  const importFile = async (): Promise<void> => {
    let text: string | null
    try {
      text = await window.press.theme.importFile()
    } catch (e) {
      notify('error', `The theme file couldn't be read (${e instanceof Error ? e.message : String(e)}). Try another file.`)
      return
    }
    if (text === null) return
    let raw: unknown
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      notify('error', "That file isn't a LeafWorks theme. Choose a .presstheme.json file.")
      return
    }
    try {
      const t = importTheme(raw, s.custom)
      updateTheme({ custom: [...s.custom, t], id: t.id })
      const missing = missingTokens(raw).length
      if (missing) notify('warn', `Imported “${t.name}”. ${missing} of its colors were missing or invalid, so they come from Light.`)
      else notify('ok', `Imported “${t.name}”.`)
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e))
    }
  }

  const exportFile = async (): Promise<void> => {
    try {
      const path = await window.press.theme.exportFile(theme.name, themeFileText(theme))
      if (path) notify('ok', `Saved “${theme.name}” to ${path}.`)
    } catch (e) {
      notify('error', `The theme couldn't be saved (${e instanceof Error ? e.message : String(e)}). Choose another folder and try again.`)
    }
  }

  const remove = async (): Promise<void> => {
    const ok = await confirmDialog({
      title: 'Delete theme',
      message: `Delete “${theme.name}”? This can't be undone, unless you exported it.`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (!ok) return
    updateTheme({ custom: s.custom.filter((t) => t.id !== theme.id), id: BUILTIN_THEMES[0].id })
    notify('ok', `Deleted “${theme.name}”.`)
  }

  return (
    <div className="stack">
      <div className="section-head">
        Theme
      </div>
      <div className="themes" role="radiogroup" aria-label="Theme">
        {[...BUILTIN_THEMES, ...s.custom].map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={t.id === theme.id}
            className={t.id === theme.id ? 'theme-btn sel' : 'theme-btn'}
            data-theme-id={t.id}
            title={t.name}
            onClick={() => updateTheme({ id: t.id })}
          >
            <span className="prev" aria-hidden="true">
              <i style={{ background: t.tokens.bg }} />
              <i style={{ background: t.tokens.surface }} />
              <i style={{ background: rgbCss('app', t.dark) }} />
            </span>
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <div className="btnrow">
        <button type="button" className="btn sm outline" data-action="duplicate" onClick={duplicate}>
          <Copy />
          Duplicate
        </button>
        <button type="button" className="btn sm outline" data-action="import" onClick={() => void importFile()}>
          <Upload />
          Import
        </button>
        <button type="button" className="btn sm outline" data-action="export" onClick={() => void exportFile()}>
          <Download />
          Export
        </button>
      </div>

      {editable ? (
        <div className="stack" data-theme-editor>
          <NameField key={theme.id} name={theme.name} onChange={(name) => changeCustom({ name })} />
          <Toggle label="Dark theme" on={theme.dark} onChange={(dark) => changeCustom({ dark })} />
          <div className="tok-grid">
            {THEME_TOKENS.map((k) => (
              <label key={k} className="tok">
                <span>{TOKEN_LABELS[k]}</span>
                <input
                  type="color"
                  data-token={k}
                  aria-label={TOKEN_LABELS[k]}
                  value={/^#[0-9a-f]{6}$/i.test(theme.tokens[k]) ? theme.tokens[k] : '#000000'}
                  onChange={(e) => changeCustom({ tokens: { ...theme.tokens, [k]: e.target.value } })}
                />
              </label>
            ))}
          </div>
          <div>
            <button type="button" className="btn sm danger" data-action="delete" onClick={() => void remove()}>
              <Trash />
              Delete theme
            </button>
          </div>
        </div>
      ) : (
        <p className="fine">Built-in themes can't be changed. Duplicate one to make your own.</p>
      )}

      <div className="section-head">
        App colour
      </div>
      <div className="swatches" role="group" aria-label="App colour">
        <button
          type="button"
          className={own ? 'auto sel' : 'auto'}
          data-accent="theme"
          onClick={() => updateTheme({ accentHue: null, accentSwatch: undefined })}
        >
          LeafWorks colour
        </button>
        {ACCENT_SWATCHES.map((c) => {
          const sel = !own && choice === c
          return (
            <button
              key={String(c)}
              type="button"
              className={sel ? 'sel' : ''}
              data-accent={String(c)}
              aria-label={`App colour: ${swatchName(c)}`}
              title={swatchName(c)}
              style={{ background: rgbCss(c, theme.dark) }}
              onClick={() =>
                typeof c === 'number' ? updateTheme({ accentHue: c, accentSwatch: undefined }) : c === 'app' ? updateTheme({ accentHue: null, accentSwatch: undefined }) : updateTheme({ accentSwatch: c })
              }
            />
          )
        })}
      </div>
      <label className="hue">
        Hue
        <input
          type="range"
          min={0}
          max={359}
          aria-label="App colour hue"
          value={typeof choice === 'number' ? choice : theme.hue}
          onChange={(e) => updateTheme({ accentHue: Number(e.target.value), accentSwatch: undefined })}
        />
      </label>
      <p className="fine">The app icon always keeps its own colors.</p>
    </div>
  )
}

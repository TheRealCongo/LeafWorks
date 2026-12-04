// What the thumbnail renderer needs for a document, without Electron: the HTML from toHtml and the style's sheets,
// the same two inputs the Pages view and the PDF export give the render window.
import { promises as fsp } from 'fs'
import path from 'path'
import { styleForDoc } from '@shared/styles/manifest'
import { GENERATED_URL, generatedCss, type Sheet } from '@shared/styles/sheets'
import { toHtml } from '@shared/tg/html'
import { parseTg } from '@shared/tg/parse'
import { styleDir } from '../userStyles'

export interface ThumbInput {
  html: string
  sheets: Sheet[]
  /** The id of the style the document asks for. */
  styleId: string
}

/**
 * Page 1's input for a document's text. `docPath` is where its figures are served from (press-doc://), when the
 * document has a folder. `resources` is the app's resources folder, which holds `styles/<id>/print.css`; a user
 * style's is in `userData`'s styles folder.
 */
export async function thumbInput(text: string, docPath: string | null, resources: string, userData = ''): Promise<ThumbInput> {
  const doc = parseTg(text, docPath)
  const style = styleForDoc(doc)
  const css = await fsp.readFile(path.join(styleDir(style.id, resources, userData), 'print.css'), 'utf8')
  return {
    html: toHtml(doc, style),
    sheets: [
      { url: `press-res://styles/${style.id}/print.css`, text: css },
      { url: GENERATED_URL, text: generatedCss(style, doc) }
    ],
    styleId: style.id
  }
}

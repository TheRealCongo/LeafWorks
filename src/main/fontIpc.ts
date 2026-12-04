// The fonts for the window: the list of faces and a face's bytes (`window.press.fonts`). The window has no file
// access, so the font layer there asks main. This also hands main's own PDF code (agents) the same fonts.
import { setFontSource } from '@shared/pdf/fonts'
import { resourcesDir } from './fileIpc'
import { handle } from './ipc'
import { nodeFontSource } from './systemFonts'

/** Registers `press:fonts.faces` and `press:fonts.read`, and sets main's font source. Run once, after ready. */
export function registerFontIpc(): void {
  const fonts = nodeFontSource(resourcesDir())
  setFontSource(fonts)
  handle('press:fonts.faces', () => fonts.faces())
  handle('press:fonts.read', (id: string) => fonts.read(id))
}

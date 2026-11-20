/** The key of the editor's document plugin, kept apart so the editor's other plugins can read the PressDoc without a cycle. */
import { PluginKey, type EditorState } from '@tiptap/pm/state'
import type { PressDoc } from '@shared/tg/model'

export const tgDocKey = new PluginKey<PressDoc>('tgDoc')

/** The PressDoc for the editor's current state. */
export function editorDoc(state: EditorState): PressDoc {
  return tgDocKey.getState(state) as PressDoc
}

/** Shortcut strings ('Ctrl+K', 'Shift+1', 'Ctrl+Shift+M', 'F8', '?') and matching them against key events. */

export interface KeyLike {
  key: string
  code: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}

/** The key an event names: a letter as typed (or by position on non-Latin layouts), a digit by position, else e.key. */
export function eventKey(e: KeyLike): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase()
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3)
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5)
  return e.key
}

/**
 * Whether the event is the shortcut. Ctrl, Alt and Shift must match exactly, except for a punctuation key such as
 * '?', which is matched by the character typed whatever Shift it needed on the keyboard layout.
 */
export function matchKeys(binding: string, e: KeyLike): boolean {
  const parts = binding.split('+')
  const key = parts.pop() || '+'
  const mods = new Set(parts.map((p) => p.trim().toLowerCase()))
  if (e.metaKey) return false
  if (e.ctrlKey !== mods.has('ctrl') || e.altKey !== mods.has('alt')) return false
  if (key.length === 1 && !/[a-z0-9]/i.test(key)) return e.key === key
  if (e.shiftKey !== mods.has('shift')) return false
  return eventKey(e).toLowerCase() === key.toLowerCase()
}

/** Whether the shortcut would also type a character, such as 'Shift+1' or '?', so it must not fire in a text field. */
export function typesText(binding: string): boolean {
  const parts = binding.split('+')
  const key = parts.pop() || '+'
  const mods = parts.map((m) => m.trim().toLowerCase())
  return key.length === 1 && !mods.includes('ctrl') && !mods.includes('alt')
}

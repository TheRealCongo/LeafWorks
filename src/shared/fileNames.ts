const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/**
 * Makes `name` safe as a file name on Windows: drops the characters Windows forbids, trims trailing dots and
 * spaces, avoids reserved device names (CON, NUL, COM1...) and falls back to `fallback` when nothing is left.
 */
export function safeFileName(name: string, fallback = 'Untitled'): string {
  let s = name.replace(/\s+/g, ' ').replace(ILLEGAL, '').trim().replace(/[. ]+$/, '')
  if (!s) s = fallback
  if (RESERVED.test(s.split('.')[0])) s = '_' + s
  return s.slice(0, 120).replace(/[. ]+$/, '') || fallback
}

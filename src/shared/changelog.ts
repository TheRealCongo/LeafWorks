// Ported from VoxWorks src/shared/changelog.ts (0.6.4): the changelog and welcome readers.
/**
 * CHANGELOG.md, read for What's new: "## x.y.z" sections, newest first. WELCOME.md, read for the welcome tour:
 * "## <Feature>" sections, one page each, in order.
 */

export interface ChangelogEntry {
  version: string
  body: string
}

/** Compares dotted versions (1.10.0 > 1.9.2). Anything after the numbers is ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d) return d < 0 ? -1 : 1
  }
  return 0
}

const withoutComments = (text: string): string => text.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '')

/** The sections, newest first. HTML comments (notes for whoever writes the changelog) are never shown. */
export function parseChangelog(text: string): ChangelogEntry[] {
  const out: ChangelogEntry[] = []
  let cur: { version: string; lines: string[] } | null = null
  for (const line of withoutComments(text).split('\n')) {
    const m = /^## \[?v?(\d+(?:\.\d+)*)\]?/.exec(line)
    if (m) {
      if (cur) out.push({ version: cur.version, body: cur.lines.join('\n').trim() })
      cur = { version: m[1], lines: [] }
    } else if (cur) {
      cur.lines.push(line)
    }
  }
  if (cur) out.push({ version: cur.version, body: cur.lines.join('\n').trim() })
  return out.sort((a, b) => compareVersions(b.version, a.version))
}

/**
 * The notes to show after an update: every version newer than the last one seen, up to this one. With no last
 * version (a new install), or none newer, just this version's. Sections without text are left out.
 */
export function notesSince(entries: ChangelogEntry[], lastSeen: string | null, current: string): ChangelogEntry[] {
  const upTo = entries.filter((e) => compareVersions(e.version, current) <= 0 && e.body)
  if (!lastSeen) return upTo.slice(0, 1)
  const newer = upTo.filter((e) => compareVersions(e.version, lastSeen) > 0)
  return newer.length ? newer : upTo.slice(0, 1)
}

/**
 * What the window opens with, from `Settings.welcomeSeen` (the last version whose tour or notes were seen). None
 * (the first run ever): the first run, which starts with the welcome tour, never the changelog. Older than this
 * version: What's new. The same, or newer (going back to an older build): nothing.
 */
export function openingScreen(welcomeSeen: string, current: string): 'first-run' | 'notes' | null {
  if (!welcomeSeen) return 'first-run'
  return compareVersions(welcomeSeen, current) < 0 ? 'notes' : null
}

export interface TourStep {
  heading: string
  body: string
}

/** WELCOME.md's "## " sections, in order. Anything before the first one (the title) and HTML comments never show. */
export function parseWelcome(text: string): TourStep[] {
  const out: TourStep[] = []
  for (const line of withoutComments(text).split('\n')) {
    const m = /^## (.+)$/.exec(line)
    if (m) out.push({ heading: m[1].trim(), body: '' })
    else if (out.length) out[out.length - 1].body += line + '\n'
  }
  return out.map((s) => ({ heading: s.heading, body: s.body.trim() }))
}

/** Blocks for the welcome and What's new screens: paragraphs and bullet lists, with a bullet's wrapped lines joined. */
export type NoteBlock = { kind: 'p'; text: string } | { kind: 'ul'; items: string[] } | { kind: 'h'; text: string }

export function noteBlocks(body: string): NoteBlock[] {
  const blocks: NoteBlock[] = []
  let para: string[] = []
  let list: string[] | null = null
  const flush = (): void => {
    if (para.length) blocks.push({ kind: 'p', text: para.join(' ') })
    para = []
    if (list) blocks.push({ kind: 'ul', items: list })
    list = null
  }
  for (const raw of body.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim()
    if (!line) {
      flush()
    } else if (/^#{3,6} /.test(line)) {
      flush()
      blocks.push({ kind: 'h', text: line.replace(/^#+ /, '') })
    } else if (/^[-*] /.test(line)) {
      if (para.length) {
        blocks.push({ kind: 'p', text: para.join(' ') })
        para = []
      }
      list = list ?? []
      list.push(line.slice(2))
    } else if (list && /^\s{2,}/.test(raw)) {
      list[list.length - 1] += ' ' + line
    } else {
      if (list) flush()
      para.push(line)
    }
  }
  flush()
  return blocks
}

/** A line of text split at **bold** marks, for the screens that draw it. */
export function boldParts(text: string): { text: string; bold: boolean }[] {
  return text
    .split(/\*\*(.+?)\*\*/g)
    .map((part, i) => ({ text: part, bold: i % 2 === 1 }))
    .filter((p) => p.text)
}

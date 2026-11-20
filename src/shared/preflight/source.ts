// Source preflight: every rule in rules.ts on a PressDoc. Runs on every change (debounced by the caller) and
// from `LeafWorks.exe check doc.md`.

import type { PressDoc } from '../tg/model'
import { blockLabels, renumber } from '../tg/numbering'
import { sourceLines } from '../tg/parse'
import { type StyleManifest, releaseOf, styleForDoc } from '../styles/manifest'
import { type FigureStatus, type Issue, META_ID, RULES, type RuleContext } from './rules'
import { isKitDoc, kitApply } from './kitChecks'
import { simplifyIssues } from './simplify'

export interface PreflightOptions {
  /** The style to check against; by default the one the front matter names. */
  style?: StyleManifest
  /** User styles to look the front matter's style id up in. */
  styles?: StyleManifest[]
  /** Checks a figure path (relative to the document) on disk. Without it only the file type is checked. */
  figures?: (path: string) => FigureStatus
  /** Alt text for the figures by path, from the sidecar. Without it the figure-alt rule has nothing to check. */
  alt?: Readonly<Record<string, string>>
}

export interface PreflightResult { errors: number; warnings: number; issues: Issue[] }

/** Run every source rule. Issues come in document order (front matter first), then in rule order. */
export function preflightSource(doc: PressDoc, opts: PreflightOptions = {}): PreflightResult {
  const style = opts.style ?? styleForDoc(doc, opts.styles)
  const ctx: RuleContext = {
    doc,
    style,
    release: releaseOf(doc),
    labels: blockLabels(doc),
    expected: renumber(doc, { numbering: style.structure.numbering }).doc,
    figures: opts.figures,
    alt: opts.alt
  }
  const order = new Map<string, number>([[META_ID, -1]])
  doc.blocks.forEach((b, i) => order.set(b.id, i))
  const lines = sourceLines(doc)
  const metaLines = new Map<string, number>()
  if (doc.metaSrc !== null) {
    doc.metaSrc.split('\n').forEach((l, n) => {
      const c = l.indexOf(':')
      if (n > 0 && c > 0 && !metaLines.has(l.slice(0, c).trim())) metaLines.set(l.slice(0, c).trim(), n + 1)
    })
  }
  const issues: (Issue & { r: number })[] = []
  RULES.forEach(({ rule }, r) => {
    for (const i of rule(ctx)) issues.push({ ...i, r })
  })
  if (isKitDoc(doc)) kitApply(ctx, issues, RULES.length)
  // Simplify warnings (information, kit documents only) come after the rules, in document order.
  for (const i of simplifyIssues(ctx)) issues.push({ ...i, r: RULES.length })
  for (const i of issues) {
    const line = lines?.get(i.at.id)
    if (line !== undefined) i.at.line = line
    else if (i.at.id === META_ID && doc.metaSrc !== null) i.at.line = metaLines.get(i.at.label ?? '') ?? 1
  }
  issues.sort((a, b) => (order.get(a.at.id) ?? 0) - (order.get(b.at.id) ?? 0) || a.r - b.r)
  const out = issues.map(({ r: _r, ...i }) => i)
  return {
    errors: out.filter((i) => i.severity === 'error').length,
    warnings: out.filter((i) => i.severity === 'warning').length,
    issues: out
  }
}

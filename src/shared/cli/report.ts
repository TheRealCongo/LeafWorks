// What the command line prints for checks and exports: the text lines and the --json objects (docs/spec/agent-tools.md,
// "The command line"). Pure, so tests can check the exact shapes.
import type { Issue } from '../preflight/rules'

export type Severity = 'error' | 'warning' | 'info'

/** An issue as the command line reports it, from a document (`line`), a PDF or a laid-out page (`page`). */
export interface ReportIssue {
  code: string
  severity: Severity
  message: string
  at: { label?: string; line?: number; page?: number }
}

export interface Report {
  ok: boolean
  errors: number
  warnings: number
  issues: ReportIssue[]
}

/** Source issues (preflightSource) as report issues. */
export function fromSource(issues: readonly Issue[]): ReportIssue[] {
  return issues.map((i) => ({
    code: i.code,
    severity: i.severity,
    message: i.message,
    at: { ...(i.at.label ? { label: i.at.label } : {}), ...(i.at.line !== undefined ? { line: i.at.line } : {}) }
  }))
}

/** Export and PDF-check issues (they carry a page, not a line). */
export function fromPages(issues: readonly { code: string; severity: Severity; message: string; page?: number }[]): ReportIssue[] {
  return issues.map((i) => ({ code: i.code, severity: i.severity, message: i.message, at: i.page ? { page: i.page } : {} }))
}

export function reportOf(issues: ReportIssue[]): Report {
  const errors = issues.filter((i) => i.severity === 'error').length
  const warnings = issues.filter((i) => i.severity === 'warning').length
  return { ok: errors === 0, errors, warnings, issues }
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export function summaryLine(r: { errors: number; warnings: number }): string {
  return `${plural(r.errors, 'error')}, ${plural(r.warnings, 'warning')}`
}

/** One line per issue: severity, where, the message and its code. */
export function issueLine(i: ReportIssue): string {
  const where = [i.at.page ? `page ${i.at.page}` : '', i.at.line !== undefined ? `line ${i.at.line}` : '', i.at.label ?? ''].filter(Boolean).join(', ')
  return `  ${i.severity.padEnd(7)} ${where ? where + ': ' : ''}${i.message} [${i.code}]`
}

/** The text of a check: the summary, then the issues. */
export function checkText(name: string, r: Report): string {
  return [`${name}: ${summaryLine(r)}`, ...r.issues.filter((i) => i.severity !== 'info').map(issueLine)].join('\n') + '\n'
}

/** `--json` output for check: {ok, errors, warnings, issues}. */
export function checkJson(r: Report): string {
  return JSON.stringify({ ok: r.ok, errors: r.errors, warnings: r.warnings, issues: r.issues })
}

/** `--json` output for export: the check object, whether the run was clean, and where the PDF is (null when none was made). */
export function exportJson(r: Report, o: { ok: boolean; path: string | null; pages: number | null; blocked?: string }): string {
  return JSON.stringify({ ok: o.ok, path: o.path, pages: o.pages, errors: r.errors, warnings: r.warnings, ...(o.blocked ? { blocked: o.blocked } : {}), issues: r.issues })
}

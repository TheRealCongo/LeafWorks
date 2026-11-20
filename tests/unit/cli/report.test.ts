import { describe, expect, it } from 'vitest'
import { checkJson, checkText, exportJson, fromPages, fromSource, issueLine, reportOf, summaryLine } from '@shared/cli/report'
import { parseTg } from '@shared/tg/parse'
import { preflightSource } from '@shared/preflight/source'

const BROKEN = '# Chapter 1 - One\n<!-- header: One -->\n\n1-1. **First.** See paragraph 1-9 for the time.\n\n1-2. **Second.** Fine.\n'

describe('check output', () => {
  const result = preflightSource(parseTg(BROKEN, 'x.md'))
  const report = reportOf(fromSource(result.issues))

  it('--json is {ok, errors, warnings, issues} with code, severity, message and at {label, line}', () => {
    expect(report.ok).toBe(false)
    const j = JSON.parse(checkJson(report))
    expect(Object.keys(j)).toEqual(['ok', 'errors', 'warnings', 'issues'])
    expect(j.errors).toBeGreaterThanOrEqual(1)
    const issue = j.issues.find((i: { code: string }) => i.code === 'broken-reference')
    expect(Object.keys(issue)).toEqual(['code', 'severity', 'message', 'at'])
    expect(issue.severity).toBe('error')
    expect(issue.message).toContain('1-9')
    expect(issue.at).toEqual({ label: '1-1', line: 4 })
  })

  it('the text names the paragraph and the line, and starts with the counts', () => {
    const text = checkText('x.md', report)
    expect(text.split('\n')[0]).toMatch(/^x\.md: \d+ errors?, \d+ warnings?$/)
    expect(text).toContain('line 4, 1-1: ')
    expect(text).toContain('[broken-reference]')
  })

  it('a clean document is ok with empty issues, and counts say 0', () => {
    const clean = reportOf([])
    expect(JSON.parse(checkJson(clean))).toEqual({ ok: true, errors: 0, warnings: 0, issues: [] })
    expect(summaryLine(clean)).toBe('0 errors, 0 warnings')
    expect(summaryLine({ errors: 1, warnings: 1 })).toBe('1 error, 1 warning')
  })

  it('PDF and page issues carry a page, not a line', () => {
    const issues = fromPages([{ code: 'page-number', severity: 'warning', message: 'Page 3 has no number.', page: 3 }, { code: 'x', severity: 'info', message: 'fyi' }])
    expect(issues[0].at).toEqual({ page: 3 })
    expect(issues[1].at).toEqual({})
    expect(issueLine(issues[0])).toBe('  warning page 3: Page 3 has no number. [page-number]')
    const r = reportOf(issues)
    expect(r).toMatchObject({ ok: true, errors: 0, warnings: 1 })
    // Information is listed in --json but not in the text.
    expect(checkText('a.pdf', r)).not.toContain('fyi')
  })

  it('export --json adds ok, the path, the page count and why nothing was made', () => {
    const r = reportOf([])
    expect(JSON.parse(exportJson(r, { ok: true, path: 'C:\\o.pdf', pages: 46 }))).toEqual({ ok: true, path: 'C:\\o.pdf', pages: 46, errors: 0, warnings: 0, issues: [] })
    const blocked = JSON.parse(exportJson(report, { ok: false, path: null, pages: null, blocked: 'The document has 1 error.' }))
    expect(blocked).toMatchObject({ ok: false, path: null, pages: null, blocked: 'The document has 1 error.' })
  })
})

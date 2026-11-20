import { describe, expect, it } from 'vitest'
import type { Issue } from '../../../src/shared/preflight/rules'
import { nextIssue } from '../../../src/renderer/store/nextIssue'

const issue = (id: string, message = id): Issue => ({ code: 'todo' as Issue['code'], severity: 'warning', message, at: { id } })
const order = ['b1', 'b2', 'b3', 'b4', 'b5']

describe('the next issue', () => {
  const issues = [issue('b2'), issue('b2', 'second on b2'), issue('b4')]

  it('is the first one after the caret block', () => {
    expect(nextIssue(issues, order, 'b1')).toMatchObject({ number: 1, total: 3 })
    expect(nextIssue(issues, order, 'b2')).toMatchObject({ number: 3, total: 3 })
    expect(nextIssue(issues, order, 'b3')?.issue.at.id).toBe('b4')
  })

  it('goes round from the last one to the first', () => {
    expect(nextIssue(issues, order, 'b4')).toMatchObject({ number: 1 })
    expect(nextIssue(issues, order, 'b5')).toMatchObject({ number: 1 })
  })

  it('starts at the first when the caret is nowhere', () => {
    expect(nextIssue(issues, order, null)).toMatchObject({ number: 1 })
    expect(nextIssue(issues, order, 'gone')).toMatchObject({ number: 1 })
  })

  it('goes in document order, whatever order the list is in, and numbers the issues in that order', () => {
    // Errors listed before warnings, as the Preflight pane lists them.
    const byRank = [issue('b4', 'error on b4'), issue('b2', 'warning on b2'), issue('b3', 'warning on b3')]
    expect(nextIssue(byRank, order, 'b1')).toMatchObject({ number: 1, total: 3, issue: { message: 'warning on b2' } })
    expect(nextIssue(byRank, order, 'b2')).toMatchObject({ number: 2, issue: { message: 'warning on b3' } })
    expect(nextIssue(byRank, order, 'b3')).toMatchObject({ number: 3, issue: { message: 'error on b4' } })
    expect(nextIssue(byRank, order, 'b4')).toMatchObject({ number: 1, issue: { message: 'warning on b2' } })
  })

  it('skips issues with no block to go to, such as the front matter', () => {
    const mixed = [issue('meta'), issue('b3')]
    expect(nextIssue(mixed, order, null)).toMatchObject({ number: 2, total: 2 })
    expect(nextIssue([issue('meta')], order, null)).toBeNull()
    expect(nextIssue([], order, 'b1')).toBeNull()
  })
})

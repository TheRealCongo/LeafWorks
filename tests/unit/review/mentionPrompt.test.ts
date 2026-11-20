import { describe, expect, it } from 'vitest'
import { mentionPrompt } from '@shared/review/mentionPrompt'

const base = { agents: ['claude'], docName: 'Guide.md', docId: 'd_1', threadId: 't_9', author: 'Ana', text: '@claude is this still right?' }

describe('the prompt a mention starts a run with', () => {
  it('holds the comment, the quoted words with their label, and how to answer', () => {
    const p = mentionPrompt({ ...base, anchor: { quote: 'Copy a camera card', prefix: '', suffix: '', label: '2-4' } })
    expect(p).toContain('Ana mentioned @claude in a comment on Guide.md.')
    expect(p).toContain('The comment: @claude is this still right?')
    expect(p).toContain('The words it is about (paragraph 2-4): "Copy a camera card"')
    expect(p).toContain('Reply in this thread with reply() (doc "d_1", thread "t_9")')
  })

  it('names both agents, and says so when the comment is about the whole document', () => {
    const p = mentionPrompt({ ...base, agents: ['claude', 'codex'], anchor: { document: true } })
    expect(p).toContain('mentioned @claude and @codex')
    expect(p).toContain('The comment is about the whole document.')
    expect(p).not.toContain('The words it is about')
  })

  it('cuts a very long quote', () => {
    const p = mentionPrompt({ ...base, anchor: { quote: 'word '.repeat(400), prefix: '', suffix: '' } })
    expect(p.length).toBeLessThan(1200)
    expect(p).toContain('..."')
  })
})

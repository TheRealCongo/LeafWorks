import { describe, expect, it, vi } from 'vitest'
import { MAX_SUGGESTIONS, NO_DOWNLOAD_URL, isEditorText, spellingHit, spellingMenuTemplate, wantsSpellingMenu, type SpellActions, type SpellParams } from '../../../src/main/spelling'

const flags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true }
const params = (over: Partial<SpellParams> = {}): SpellParams => ({ misspelledWord: 'wrod', dictionarySuggestions: ['word', 'wood', 'wrote'], isEditable: true, editFlags: flags, ...over })
const actions = (): SpellActions => ({ replace: vi.fn(), add: vi.fn(), cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), selectAll: vi.fn() })

describe('local spell checking', () => {
  it('points the dictionary download at a place that nothing answers', () => {
    const u = new URL(NO_DOWNLOAD_URL)
    expect(['127.0.0.1', 'localhost']).toContain(u.hostname)
    expect(u.pathname.endsWith('/')).toBe(true)
  })

  it('shows the spelling menu only on a misspelt word in an editable place', () => {
    expect(wantsSpellingMenu(params())).toBe(true)
    expect(wantsSpellingMenu(params({ misspelledWord: '' }))).toBe(false)
    expect(wantsSpellingMenu(params({ misspelledWord: '  ' }))).toBe(false)
    expect(wantsSpellingMenu(params({ isEditable: false }))).toBe(false)
  })

  it('lists the suggestions first, then Add to dictionary, then the editing items', () => {
    const a = actions()
    const t = spellingMenuTemplate(params(), a)
    expect(t.map((i) => i.label ?? '-')).toEqual(['word', 'wood', 'wrote', '-', 'Add to dictionary', '-', 'Cut', 'Copy', 'Paste', 'Select all'])
    ;(t[1].click as () => void)()
    expect(a.replace).toHaveBeenCalledWith('wood')
    ;(t[4].click as () => void)()
    expect(a.add).toHaveBeenCalledWith('wrod')
  })

  it('offers at most five suggestions and says when there are none', () => {
    const many = spellingMenuTemplate(params({ dictionarySuggestions: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }), actions())
    expect(many.filter((i) => i.label && i.label.length === 1)).toHaveLength(MAX_SUGGESTIONS)
    const none = spellingMenuTemplate(params({ dictionarySuggestions: [] }), actions())
    expect(none[0]).toMatchObject({ label: 'No suggestions', enabled: false })
  })

  it('tells the editor from a form field: the editor is editable text that is not a form control', () => {
    expect(isEditorText({ isEditable: true, formControlType: 'none' })).toBe(true)
    expect(isEditorText({ isEditable: true, formControlType: 'text-area' })).toBe(false)
    expect(isEditorText({ isEditable: true, formControlType: 'input-text' })).toBe(false)
    expect(isEditorText({ isEditable: false, formControlType: 'none' })).toBe(false)
  })

  it('answers a right-click with the word under the pointer and at most five suggestions', () => {
    const answer = spellingHit({ x: 230, y: 214, misspelledWord: 'wrod', dictionarySuggestions: ['word', 'wood', 'wrote', 'rod', 'wad', 'weed'] })
    expect(answer).toEqual({ x: 230, y: 214, word: 'wrod', suggestions: ['word', 'wood', 'wrote', 'rod', 'wad'] })
    expect(spellingHit({ x: 1, y: 2, misspelledWord: '', dictionarySuggestions: [] })).toEqual({ x: 1, y: 2, word: '', suggestions: [] })
  })

  it('greys out the editing items the page says it cannot do', () => {
    const t = spellingMenuTemplate(params({ editFlags: { canCut: false, canCopy: false, canPaste: true, canSelectAll: true } }), actions())
    const by = (l: string) => t.find((i) => i.label === l)!
    expect([by('Cut').enabled, by('Copy').enabled, by('Paste').enabled, by('Select all').enabled]).toEqual([false, false, true, true])
  })
})

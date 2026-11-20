import { describe, expect, it } from 'vitest'
import { GUIDE_STYLE, PAPER_STYLE, BUILTIN_STYLES, OPORD, releaseOf, styleForDoc, validateStyle } from '@shared/styles/manifest'
import { GUIDE_WORDS, TODO_PATTERNS } from '@shared/styles/wordLists'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_DIR, read } from '../helpers'
import { join } from 'node:path'

/** A Python list of raw-string regexes from check_guide.py, e.g. LEGACY = [r"...", ...]. */
function pythonList(src: string, name: string): string[] {
  const m = new RegExp(`^${name} = \\[([\\s\\S]*?)\\]\\s*(#.*)?$`, 'm').exec(src)!
  return [...m[1].matchAll(/r"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1])
}

describe('word lists', () => {
  const check = read(join(GUIDE_DIR, 'tools', 'check_guide.py'))
  const legacy = pythonList(check, 'LEGACY')
  const named = pythonList(check, 'NAMED')

  it('public is check_guide.py\'s LEGACY, less the eight patterns that name a unit, then NAMED, NAMED with case', () => {
    const kept = ['Reference doctrine is retained', '\\bTODO\\b', '\\bTBD\\b', '\\{Unclassified\\}', '\\[Unclassified\\]', 'Distribution:', 'not an official Department of the Army publication']
    expect(legacy).toHaveLength(15)
    expect(legacy.filter((p) => kept.includes(p))).toEqual(kept)
    expect(legacy.filter((p) => !kept.includes(p))).toHaveLength(8)
    expect(GUIDE_WORDS.public.map((r) => r.pattern)).toEqual([...kept, ...named])
    for (const r of GUIDE_WORDS.public) expect(!!r.caseSensitive).toBe(named.includes(r.pattern))
  })

  it('unit keeps only TODO/TBD and the leftover-template patterns', () => {
    expect(GUIDE_WORDS.unit.map((r) => r.pattern)).toEqual(['\\bTODO\\b', '\\bTBD\\b', 'Reference doctrine is retained', '\\{Unclassified\\}', '\\[Unclassified\\]'])
    expect([...TODO_PATTERNS]).toEqual(['\\bTODO\\b', '\\bTBD\\b'])
  })

  it('every pattern compiles as JavaScript', () => {
    for (const r of [...GUIDE_WORDS.public, ...GUIDE_WORDS.unit]) expect(() => new RegExp(r.pattern)).not.toThrow()
  })
})

describe('built-in styles', () => {
  it('are guide, paper, opord, training-guide and memo, each valid as it stands', () => {
    expect(BUILTIN_STYLES.map((s) => s.id)).toEqual(['guide', 'paper', 'opord', 'training-guide', 'memo'])
    for (const s of BUILTIN_STYLES) {
      const warnings: string[] = []
      expect(validateStyle(s, warnings)).toEqual(s)
      expect(warnings).toEqual([])
      expect(s.id).toMatch(/^[a-z0-9-]{2,40}$/)
    }
  })

  it('Guide matches build_guide.py: Letter, its margins, the five required keys', () => {
    expect(GUIDE_STYLE.page).toEqual({ size: 'letter', margin: { top: 72, right: 57.36, bottom: 56.4, left: 69.36 } })
    expect(GUIDE_STYLE.structure).toEqual({
      cover: true, parts: 'required', numbering: 'tg', requiredMeta: ['title', 'cover_title', 'cover_subtitle', 'authority', 'date'],
      breaks: 'first-chapter-and-appendixes'
    })
    expect(GUIDE_STYLE.colors.amber).toBe('#d9892b')
  })

  it('OPORD numbers its own way', () => {
    expect(OPORD.structure.numbering).toBe('none')
  })
})

describe('styleForDoc and releaseOf', () => {
  it('uses the style key, else Guide with cover_title, else Paper', () => {
    expect(styleForDoc(parseTg('---\ncover_title: X\n---\n')).id).toBe('guide')
    expect(styleForDoc(parseTg('---\ntitle: X\n---\n')).id).toBe('paper')
    expect(styleForDoc(parseTg('---\nstyle: opord\ncover_title: X\n---\n')).id).toBe('opord')
    expect(styleForDoc(parseTg('---\nstyle: mine\n---\n')).id).toBe('paper')
    const mine = { ...PAPER_STYLE, id: 'mine' }
    expect(styleForDoc(parseTg('---\nstyle: mine\n---\n'), [mine])).toBe(mine)
  })

  it('reads release, public by default', () => {
    expect(releaseOf(parseTg('---\nrelease: unit\n---\n'))).toBe('unit')
    expect(releaseOf(parseTg('---\nrelease: other\n---\n'))).toBe('public')
    expect(releaseOf(parseTg(''))).toBe('public')
  })
})

describe('validateStyle', () => {
  it('never throws, and falls back to Paper', () => {
    for (const raw of [null, undefined, 42, 'x', [], {}]) {
      const w: string[] = []
      const s = validateStyle(raw, w)
      expect(s.id).toBe('paper')
      expect(s.structure).toEqual(PAPER_STYLE.structure)
    }
    expect(() => validateStyle({ page: 'x', structure: 7, words: { public: 'x' } })).not.toThrow()
  })

  it('keeps good fields, fills missing ones, drops unknown ones', () => {
    const s = validateStyle({ id: 'team-memo', name: ' Team memo ', page: { size: 'a4', margin: { top: 50 } }, extra: true, structure: { parts: 'none' } })
    expect(s.id).toBe('team-memo')
    expect(s.name).toBe('Team memo')
    expect(s.page).toEqual({ size: 'a4', margin: { top: 50, right: 72, bottom: 72, left: 72 } })
    expect(s.structure).toEqual({ ...PAPER_STYLE.structure, parts: 'none' })
    expect('extra' in s).toBe(false)
  })

  it('skips bad entries and says so', () => {
    const w: string[] = []
    const s = validateStyle({
      id: 'Bad Id!', margin: {}, colors: { ink: '#000', 'bad key': 3 },
      words: { public: [{ pattern: '(' }, { nope: 1 }, { pattern: 'ok', caseSensitive: true, why: 'Because' }] },
      fonts: [{ family: 'X', file: 'x.ttf', style: 'oblique' }, { family: 3 }]
    }, w)
    expect(s.id).toBe('paper')
    expect(s.words.public).toEqual([{ pattern: 'ok', caseSensitive: true, why: 'Because' }])
    expect(s.words.unit).toEqual(PAPER_STYLE.words.unit)
    expect(s.colors).toEqual({ ink: '#000' })
    expect(s.fonts).toEqual([{ family: 'X', file: 'x.ttf' }])
    expect(w).toEqual([
      'The style id must be 2 to 40 of a-z, 0-9 and -; "Bad Id!" was replaced.',
      'colors.bad key was skipped.',
      'words.public[0] is not a valid regular expression (() and was skipped.',
      'words.public[1] has no pattern and was skipped.'
    ])
  })
})

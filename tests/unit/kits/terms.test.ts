import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findSwaps, matchCase, parseTerms, swapSuggestions, type Swap } from '@shared/kits/terms'
import { applyAll, applySuggestion, ownText, placeAll } from '@shared/review/suggestions'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { compareAuthor } from '@shared/review/compare'

const SWAPS: Swap[] = [
  { from: 'radio net', to: 'voice channel', note: 'Reforger has no radio nets; use the in-game voice channel.' },
  { from: 'soldier', to: 'member', note: 'Game units write member.' },
  { from: 'soldiers', to: 'members', note: 'Game units write members.' },
  { from: 'map overlay', to: 'map markers', note: 'Use map markers.' }
]
const AUTHOR = compareAuthor('Reforger terms')
let n = 0
const ctx = () => ({ author: AUTHOR, now: '2026-10-19T10:00:00.000Z', newId: () => `s_${++n}` })
const doc = (body: string) => parseTg(`---\ntitle: T\nkit: example/tg\n---\n\n# Chapter 1 - One\n<!-- header: One -->\n\n${body}\n`)
const texts = (d: ReturnType<typeof doc>): string[] => d.blocks.map((b) => ownText(b))

describe('matchCase', () => {
  it('keeps the capitalisation of the words it replaces', () => {
    expect(matchCase('radio net', 'voice channel')).toBe('voice channel')
    expect(matchCase('Radio net', 'voice channel')).toBe('Voice channel')
    expect(matchCase('Radio Net', 'voice channel')).toBe('Voice Channel')
    expect(matchCase('RADIO NET', 'voice channel')).toBe('VOICE CHANNEL')
    expect(matchCase('Soldiers', 'members')).toBe('Members')
    expect(matchCase('SOLDIERS', 'members')).toBe('MEMBERS')
    expect(matchCase('soldier', 'Member')).toBe('Member') // what the list says, when the text is lower case
    expect(matchCase('A', 'member')).toBe('Member')
  })
})

describe('the terms file', () => {
  it('reads swaps, and says what it left out', () => {
    const r = parseTerms({ swaps: [{ from: 'radio net', to: 'voice channel', note: 'Why.' }, { from: 'x' }, { from: 'Radio Net', to: 'y' }, 'nope', { from: ' soldier ', to: 'member' }] })
    expect(r.terms.swaps).toEqual([
      { from: 'radio net', to: 'voice channel', note: 'Why.' },
      { from: 'soldier', to: 'member', note: '' }
    ])
    expect(r.problems).toHaveLength(3)
    expect(r.problems[0]).toContain('Swap 2')
    expect(r.problems[1]).toContain('twice')
  })

  it('says so when there is no list', () => {
    expect(parseTerms(null).problems[0]).toContain('"swaps"')
    expect(parseTerms({ swaps: 3 }).terms.swaps).toEqual([])
  })

  it('the example kit file is whole: every swap has its words and a reason, none twice, none that swaps a word for itself', () => {
    const raw: unknown = JSON.parse(readFileSync(join(__dirname, '../../../resources/kits/example/terms.json'), 'utf8'))
    const { terms, problems } = parseTerms(raw)
    expect(problems).toEqual([])
    expect(terms.swaps.length).toBeGreaterThanOrEqual(5)
    expect(terms.swaps.some((s) => s.from === 'radio net' && s.to === 'voice channel')).toBe(true)
    for (const s of terms.swaps) {
      expect(s.note.length).toBeGreaterThan(10)
      expect(s.to.toLowerCase()).not.toBe(s.from.toLowerCase())
    }
  })
})

describe('finding swaps', () => {
  it('matches whole words, whatever their case', () => {
    const d = doc('1-1. The Radio Net is busy, the radio-net is not one, and radio nets are many. A soldier and SOLDIERS.')
    const hits = findSwaps(d, SWAPS)
    expect(hits.map((h) => [h.found, h.replacement])).toEqual([
      ['Radio Net', 'Voice Channel'],
      ['soldier', 'member'],
      ['SOLDIERS', 'MEMBERS']
    ])
  })

  it('finds a phrase across the spaces of a wrapped line and inside an apostrophe', () => {
    const d = doc("1-1. The soldier's map  overlay shows it.")
    expect(findSwaps(d, SWAPS).map((h) => [h.found, h.replacement])).toEqual([["soldier", 'member'], ['map  overlay', 'map markers']])
  })

  it('leaves a word that only contains a term alone', () => {
    expect(findSwaps(doc('1-1. Counter-soldiering and radio nets.'), SWAPS)).toEqual([])
  })

  it('takes the longer swap where two start at the same place, and never overlaps', () => {
    const both: Swap[] = [{ from: 'radio', to: 'voice', note: '' }, { from: 'radio net', to: 'voice channel', note: '' }]
    expect(findSwaps(doc('1-1. Use the radio net now.'), both).map((h) => h.found)).toEqual(['radio net'])
  })

  it('looks in paragraphs, notes, bullets and subheads and not in headings, tables or comments', () => {
    const d = doc('### The soldier\n\n- A soldier lists\n\n> **Note.** A soldier note.\n\n1-1. A soldier\n\n<!-- a soldier -->')
    const hits = findSwaps(d, SWAPS)
    expect(hits).toHaveLength(4)
    expect(hits.every((h) => ['subhead', 'bullet', 'note', 'para'].includes(d.blocks[h.block].type))).toBe(true)
  })
})

describe('suggestions for the swaps', () => {
  it('makes one text suggestion for each, with the note as its comment, and accepting them all makes the text right', () => {
    const d = doc('1-1. Each soldier uses the radio net.\n\n1-2. The Soldiers share a map overlay.')
    const { suggestions, skipped } = swapSuggestions(d, SWAPS, ctx())
    expect(skipped).toBe(0)
    expect(suggestions).toHaveLength(4)
    for (const s of suggestions) {
      expect(s).toMatchObject({ kind: 'text', status: 'open', author: AUTHOR, createdAt: '2026-10-19T10:00:00.000Z' })
      expect(s.note).toBeTruthy()
    }
    expect(suggestions.map((s) => [s.anchor.quote, s.markdown, s.note])).toEqual([
      ['soldier', 'member', 'Game units write member.'],
      ['radio net', 'voice channel', 'Reforger has no radio nets; use the in-game voice channel.'],
      ['Soldiers', 'Members', 'Game units write members.'],
      ['map overlay', 'map markers', 'Use map markers.']
    ])
    // They sit where the words are, and each applies.
    expect(placeAll(d, suggestions).placed).toHaveLength(4)
    const all = applyAll(d, suggestions)
    expect(all.failed).toEqual([])
    expect(texts(all.result!.doc).slice(-2)).toEqual(['Each member uses the voice channel.', 'The Members share a map markers.'])
    // The original is untouched.
    expect(texts(d)).toContain('Each soldier uses the radio net.')
  })

  it('quotes the words around a swap that is in its paragraph twice, so each one applies on its own', () => {
    const d = doc('1-1. The radio net for A and the radio net for B.')
    const { suggestions, skipped } = swapSuggestions(d, SWAPS, ctx())
    expect(skipped).toBe(0)
    expect(suggestions).toHaveLength(2)
    expect(suggestions[0].anchor.quote).not.toBe(suggestions[1].anchor.quote)
    const out = applyAll(d, suggestions)
    expect(out.failed).toEqual([])
    expect(texts(out.result!.doc).at(-1)).toBe('The voice channel for A and the voice channel for B.')
    // Accepting only the second leaves the first.
    const second = applySuggestion(d, suggestions[1])
    expect(texts(second.doc).at(-1)).toBe('The radio net for A and the voice channel for B.')
  })

  it('works with two swaps close together', () => {
    const d = doc('1-1. The soldier on the radio net, the soldier at rest.')
    const { suggestions, skipped } = swapSuggestions(d, SWAPS, ctx())
    expect(skipped).toBe(0)
    const out = applyAll(d, suggestions)
    expect(out.failed).toEqual([])
    expect(texts(out.result!.doc).at(-1)).toBe('The member on the voice channel, the member at rest.')
  })

  it('swaps inside bold text, and skips the one that crosses bold and plain text', () => {
    const inBold = doc('1-1. The **radio net** is down.')
    const one = swapSuggestions(inBold, SWAPS, ctx())
    expect(one.suggestions).toHaveLength(1)
    expect(serializeTg(applySuggestion(inBold, one.suggestions[0]).doc)).toContain('The **voice channel** is down.')
    const across = doc('1-1. The radio **net** is down.')
    const two = swapSuggestions(across, SWAPS, ctx())
    expect(two.suggestions).toEqual([])
    expect(two.skipped).toBe(1)
  })

  it('makes nothing when there is nothing to swap', () => {
    expect(swapSuggestions(doc('1-1. The squad moves at dawn.'), SWAPS, ctx())).toEqual({ suggestions: [], skipped: 0 })
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_PARAGRAPH_WORDS, MAX_SENTENCE_WORDS, isKitDocument, sentencesOf, wordCount } from '@shared/preflight/simplify'
import { preflightSource } from '@shared/preflight/source'
import { parseTg } from '@shared/tg/parse'

/** A clean document (no issues) that the tests add paragraphs to, at the end of Appendix A. */
const BASE = readFileSync(join(__dirname, '../../fixtures/preflight/base.md'), 'utf8').replace(/\r\n/g, '\n').trimEnd()
// The kit templates say `release: unit`, so the unit's name in the `kit` key is not read as a public-word fault.
const withKit = (text: string): string => text.replace('\n---\n', '\nrelease: unit\nkit: example/tg\n---\n')
const source = (body: string, kit = true): string => `${kit ? withKit(BASE) : BASE}\n\n${body}\n`
const SIMPLIFY = ['long-sentence', 'long-paragraph', 'late-definition']
const simplify = (body: string, kit = true) => preflightSource(parseTg(source(body, kit))).issues.filter((i) => SIMPLIFY.includes(i.code))

/** n words, the first with a capital. */
const words = (n: number, w = 'word'): string => Array.from({ length: n }, (_, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(' ')
/** n sentences of w words. */
const sentences = (n: number, w: number): string => Array.from({ length: n }, () => `${words(w)}.`).join(' ')

describe('Simplify warnings', () => {
  it('keeps the two limits in one constant each', () => {
    expect(MAX_SENTENCE_WORDS).toBe(30)
    expect(MAX_PARAGRAPH_WORDS).toBe(120)
  })

  it('counts words and sentences', () => {
    expect(wordCount('The 2nd squad -- moves at 0600.')).toBe(6)
    expect(sentencesOf('One. Two! Three? Four e.g. five. Dr. Smith went.')).toEqual(['One.', 'Two!', 'Three?', 'Four e.g. five.', 'Dr. Smith went.'])
    expect(sentencesOf('No end')).toEqual(['No end'])
  })

  it('finds nothing in the clean base document, with or without a kit', () => {
    expect(preflightSource(parseTg(withKit(BASE) + '\n')).issues).toEqual([])
    expect(preflightSource(parseTg(BASE + '\n')).issues).toEqual([])
  })

  it('reports a sentence over 30 words, as information', () => {
    const long = simplify(`A-2. ${words(31)}.`)
    expect(long).toHaveLength(1)
    expect(long[0]).toMatchObject({ code: 'long-sentence', severity: 'info' })
    expect(long[0].message).toContain('31 words')
    expect(long[0].at.label).toBe('A-2')
  })

  it('does not report a sentence of exactly 30 words, or a long paragraph made of short sentences', () => {
    expect(simplify(`A-2. ${words(30)}.`)).toEqual([])
    expect(simplify(`A-2. ${sentences(12, 9)}`)).toEqual([]) // 108 words in 12 sentences
  })

  it('reports a paragraph over 120 words, and not one of exactly 120', () => {
    expect(simplify(`A-2. ${sentences(12, 10)}`)).toEqual([])
    const long = simplify(`A-2. ${sentences(12, 10)} Plus one more.`)
    expect(long.map((i) => i.code)).toEqual(['long-paragraph'])
    expect(long[0].severity).toBe('info')
    expect(long[0].message).toContain('123 words')
  })

  it('reports both for a paragraph that is one long sentence', () => {
    expect(simplify(`A-2. ${words(125)}.`).map((i) => i.code).sort()).toEqual(['long-paragraph', 'long-sentence'])
  })

  it('looks at bullets and notes too, and does not count a paragraph label', () => {
    expect(simplify(`- ${words(31)}.`).map((i) => i.code)).toEqual(['long-sentence'])
    expect(simplify(`> **Note.** ${words(31)}.`).map((i) => i.code)).toEqual(['long-sentence'])
    expect(simplify(`A-2. **Lead.** ${words(28)}.`)).toEqual([]) // 29 words with the lead-in
  })

  it('reports a term used before its bold-italic definition, at the early use', () => {
    const late = simplify('A-2. The squad crosses the Danger Area at dawn.\n\nA-3. A ***danger area*** is open ground the enemy can see.')
    expect(late).toHaveLength(1)
    expect(late[0]).toMatchObject({ code: 'late-definition', severity: 'info' })
    expect(late[0].message).toContain('"danger area"')
    expect(late[0].at.label).toBe('A-2')
  })

  it('reports a term used earlier in the same paragraph, and only once for each term', () => {
    const same = simplify('A-2. A rally point is where we meet. A ***rally point*** is a place named in the order. Reach the rally point first.')
    expect(same).toHaveLength(1)
    const again = simplify('A-2. The cordon holds.\n\nA-3. A ***cordon*** is a ring.\n\nA-4. A ***cordon*** is defined again.')
    expect(again).toHaveLength(1)
  })

  it('accepts a term defined where it is first used, and uses after it', () => {
    expect(simplify('A-2. A ***danger area*** is open ground the enemy can see.\n\nA-3. Cross the danger area fast.')).toEqual([])
    expect(simplify('A-2. A ***linear*** thing.\n\nA-3. Linearly speaking, nothing.')).toEqual([]) // a longer word is not the term
  })

  it('does not take bold or italic alone for a definition', () => {
    expect(simplify('A-2. Use the cordon.\n\nA-3. A **cordon** is a ring, and *cordon* again.')).toEqual([])
  })

  it('checks only a document with a kit key', () => {
    const body = `A-2. ${words(125)}.\n\nA-3. Use the cordon.\n\nA-4. A ***cordon*** is a ring.`
    expect(simplify(body, false)).toEqual([])
    expect(simplify(body).map((i) => i.code).sort()).toEqual(['late-definition', 'long-paragraph', 'long-sentence'])
    expect(isKitDocument(parseTg(withKit(BASE)))).toBe(true)
    expect(isKitDocument(parseTg(BASE))).toBe(false)
    expect(isKitDocument(parseTg(BASE.replace('\n---\n', '\nkit: \n---\n')))).toBe(false)
  })

  it('is information: it never counts as an error or a warning', () => {
    const r = preflightSource(parseTg(source(`A-2. ${words(125)}.`)))
    expect(r.issues.filter((i) => i.severity === 'info').length).toBe(2)
    expect(r.errors).toBe(0)
    expect(r.warnings).toBe(0)
  })

  it('comes after the other issues of the same block', () => {
    const r = preflightSource(parseTg(source(`A-2. See paragraph 9-9. ${words(31)}.`)))
    expect(r.issues.map((i) => i.code)).toEqual(['broken-reference', 'long-sentence'])
  })
})

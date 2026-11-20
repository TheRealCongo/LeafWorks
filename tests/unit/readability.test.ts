import { describe, expect, it } from 'vitest'
import { countSyllables, easeBand, MIN_WORDS, readability, readabilityByPart, readabilityIssues, readabilityOf } from '@shared/preflight/readability'
import { parseTg } from '@shared/tg/parse'
import { guideText } from './helpers'

describe('countSyllables', () => {
  it('counts the words the rule is right about', () => {
    const words: Record<string, number> = {
      a: 1, the: 1, cat: 1, yes: 1, years: 1, make: 1, jumped: 1, queue: 1, barked: 1, were: 1,
      water: 2, table: 2, simple: 2, wanted: 2, reading: 2, away: 2, happy: 2, Leafworks: 2, boxes: 2,
      beautiful: 3, computer: 3, document: 3, delivering: 4, information: 4
    }
    for (const [w, n] of Object.entries(words)) expect(countSyllables(w), w).toBe(n)
  })

  it('ignores case, accents and anything that is not a letter', () => {
    expect(countSyllables('WATER')).toBe(2)
    expect(countSyllables('Séance')).toBe(countSyllables('seance'))
    expect(countSyllables("water's")).toBe(2)
    expect(countSyllables('')).toBe(0)
    expect(countSyllables('123')).toBe(0)
  })

  it('never says a word of letters has no syllable', () => {
    for (const w of ['rhythm', 'nth', 'psst', 'hmm', 'shh']) expect(countSyllables(w), w).toBeGreaterThanOrEqual(1)
  })
})

describe('readability of a text', () => {
  it('scores "The cat sat on the mat." as the formulas give: 6 words, 1 sentence, 6 syllables', () => {
    const r = readability('The cat sat on the mat.')
    expect(r).toMatchObject({ words: 6, sentences: 1, syllables: 6 })
    expect(r.ease).toBeCloseTo(206.835 - 1.015 * 6 - 84.6 * 1, 6) // 116.145
    expect(r.ease).toBeCloseTo(116.145, 3)
    expect(r.grade).toBeCloseTo(0.39 * 6 + 11.8 * 1 - 15.59, 6) // -1.45
    expect(r.grade).toBeCloseTo(-1.45, 3)
  })

  it('scores three short sentences', () => {
    const r = readability('The dog barked. The cat ran away. We were happy.')
    expect(r).toMatchObject({ words: 10, sentences: 3, syllables: 12 })
    expect(r.ease).toBeCloseTo(206.835 - 1.015 * (10 / 3) - 84.6 * 1.2, 6)
    expect(r.ease).toBeCloseTo(101.9317, 3)
    expect(r.grade).toBeCloseTo(-0.13, 2)
  })

  it('scores a longer sentence lower', () => {
    const easy = readability('The cat sat on the mat.')
    const hard = readability('The administrative documentation necessitates comprehensive organizational authorization.')
    expect(hard.ease!).toBeLessThan(easy.ease! - 100)
    expect(hard.grade!).toBeGreaterThan(15)
  })

  it('counts a sentence at ., ! and ?, but not in "Dr.", "e.g." or a decimal', () => {
    expect(readability('One. Two! Three? Four.').sentences).toBe(4)
    expect(readability('Dr. Smith paid 10.5 dollars. He left.')).toMatchObject({ sentences: 2, words: 6 })
    expect(readability('Use a tool, e.g. the pen. Then stop.').sentences).toBe(2)
    expect(readability('He said "stop." Then he left.').sentences).toBe(2)
    expect(readability('Wait... What? Nothing.').sentences).toBe(3)
  })

  it('counts text with no full stop as one sentence, and text after the last one as another', () => {
    expect(readability('Open the lid').sentences).toBe(1)
    expect(readability('Open the lid. Then close it').sentences).toBe(2)
  })

  it('counts hyphenated words and contractions as one word', () => {
    // A, non-linear (non 1 + linear 2), editor 3, can't 1, copy 2, it 1.
    expect(readability("A non-linear editor can't copy it.")).toMatchObject({ words: 6, syllables: 1 + 3 + 3 + 1 + 2 + 1 })
  })

  it('leaves out tokens that have a digit in them', () => {
    expect(readability('Open Shift+1 and press H264 for 10.5 seconds.').words).toBe(6)
    expect(readability('See 1-23 and 4.5.').words).toBe(2)
  })

  it('gives no scores for no words or no sentences', () => {
    for (const t of ['', '   ', '123 456.', '---', '...']) {
      expect(readability(t), JSON.stringify(t)).toMatchObject({ words: 0, ease: null, grade: null })
    }
  })

  it('treats each block as ending its last sentence', () => {
    expect(readabilityOf(['Open the lid', 'Close the lid']).sentences).toBe(2)
    expect(readability('Open the lid\n\nClose the lid').sentences).toBe(1)
  })
})

describe('easeBand', () => {
  it('names the usual bands', () => {
    expect(easeBand(116)).toBe('very easy')
    expect(easeBand(90)).toBe('very easy')
    expect(easeBand(85)).toBe('easy')
    expect(easeBand(72)).toBe('fairly easy')
    expect(easeBand(60)).toBe('plain English')
    expect(easeBand(55)).toBe('fairly difficult')
    expect(easeBand(30)).toBe('difficult')
    expect(easeBand(29.9)).toBe('very difficult')
    expect(easeBand(-20)).toBe('very difficult')
  })
})

describe('readability by part', () => {
  const SIMPLE = 'The cat sat on the mat.'
  const doc = parseTg(
    `Text before any part.\n\n# Preface\n\nP-1. ${SIMPLE}\n\n# Chapter 1 - Cats\n<!-- header: Cats -->\n\nThe deck of the chapter.\n\n## Section I - Mats\n\n1-1. **Sitting.** ${SIMPLE}\n\n- A bullet without a stop\n\n> A note. It has two sentences.\n\n### A subhead that is not prose\n\n| Heading | Words |\n| --- | --- |\n| cells are | not prose |\nTable: Table 1-1. A caption is not prose.\n\n![Figure 1-1. Neither is this.](a.png)\n\n<!-- a comment, never published -->\n\n# Appendix A - Dogs\n<!-- header: Dogs -->\n\n${'A-1. The dog ran. '.repeat(1)}\n`
  )

  it('scores each part from its own prose only', () => {
    const parts = readabilityByPart(doc)
    expect(parts.map((p) => [p.label, p.title, p.stats.words, p.stats.sentences])).toEqual([
      ['The document', undefined, 4, 1],
      ['Preface', undefined, 6, 1],
      // deck 5 words; "Sitting." and the sentence after it 1 + 6 in 2 sentences; bullet 5; note 6 in 2 sentences
      ['Chapter 1', 'Cats', 5 + 7 + 5 + 6, 1 + 2 + 1 + 2],
      ['Appendix A', 'Dogs', 3, 1]
    ])
  })

  it('leaves out the label, and what is not prose', () => {
    const preface = readabilityByPart(doc).find((p) => p.label === 'Preface')!
    expect(preface.stats.ease).toBeCloseTo(116.145, 3)
    expect(preface.stats.grade).toBeCloseTo(-1.45, 3)
  })

  it('says when a part has too little text to score well', () => {
    expect(MIN_WORDS).toBe(30)
    expect(readabilityByPart(doc).every((p) => !p.enough)).toBe(true)
  })

  it('names a part by its id, so a click can go to it', () => {
    const parts = readabilityByPart(doc)
    expect(parts[1].id).toBe(doc.blocks.find((b) => b.type === 'front')!.id)
    expect(parts[2].id).toBe(doc.blocks.find((b) => b.type === 'part' && b.num === '1')!.id)
    expect(parts[0].id).toBe(doc.blocks[0].id)
  })

  it('skips a part with no prose', () => {
    const d = parseTg('# Preface\n\n# Chapter 1 - Empty\n<!-- header: Nothing -->\n\n## Section I - Only a band\n\n# Chapter 2 - Some\n<!-- header: Some -->\n\n2-1. The cat sat on the mat.\n')
    expect(readabilityByPart(d).map((p) => p.label)).toEqual(['Chapter 2'])
  })
})

describe('readability as preflight issues', () => {
  const sentence = 'The cat sat on the mat and the dog ran to the door. '
  const long = parseTg(`# Chapter 1 - Pets\n<!-- header: Pets -->\n\n1-1. ${sentence.repeat(4)}\n\n# Chapter 2 - Short\n<!-- header: Short -->\n\n2-1. The cat sat.\n`)

  it('lists one info issue for each part with enough text, and none for the rest', () => {
    const issues = readabilityIssues(long)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ code: 'readability', severity: 'info', at: { label: 'Chapter 1' } })
    expect(issues[0].at.id).toBe(long.blocks[0].id)
  })

  it('says the scores, the band and the amount of text in plain words', () => {
    const [issue] = readabilityIssues(long)
    expect(issue.message).toMatch(/^Chapter 1 \(Pets\): reading ease \d+ \(very easy\), grade level -?\d+\.\d, from 52 words in 4 sentences\.$/)
    const stats = readability(sentence.repeat(4))
    expect(issue.message).toContain(`reading ease ${stats.ease!.toFixed(0)}`)
    expect(issue.message).toContain(`grade level ${stats.grade!.toFixed(1)}`)
  })

  it('is information, which the error and warning counts leave out', () => {
    const issues = readabilityIssues(long)
    expect(issues.filter((i) => i.severity === 'error' || i.severity === 'warning')).toEqual([])
  })

  it('reports a part for each chapter, appendix and front part of the Studio guide, with believable scores', () => {
    const guide = parseTg(guideText())
    const parts = readabilityByPart(guide)
    expect(parts.map((p) => p.label)).toEqual(['Preface', 'Introduction', ...Array.from({ length: 10 }, (_, k) => `Chapter ${k + 1}`), 'Appendix A', 'Appendix B'])
    for (const p of parts) {
      expect(Number.isFinite(p.stats.ease), p.label).toBe(true)
      expect(Number.isFinite(p.stats.grade), p.label).toBe(true)
      expect(p.stats.words, p.label).toBeGreaterThan(MIN_WORDS)
      expect(p.stats.ease!, p.label).toBeGreaterThan(-20)
      expect(p.stats.ease!, p.label).toBeLessThan(100)
      expect(p.stats.grade!, p.label).toBeGreaterThan(0)
      expect(p.stats.grade!, p.label).toBeLessThan(20)
    }
    const issues = readabilityIssues(guide)
    expect(issues.length).toBeGreaterThanOrEqual(12)
    expect(new Set(issues.map((i) => i.severity))).toEqual(new Set(['info']))
  })
})

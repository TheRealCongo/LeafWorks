// The cover on the Write page (src/shared/tg/cover.ts): which fields each style prints on its cover and which the
// Inspector holds, the plain messages for an empty field, and the questions a guided form leaves.
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_STYLE, MEMO_STYLE, OPORD, PAPER_STYLE, TRAINING_GUIDE_STYLE, validateStyle } from '@shared/styles/manifest'
import { askMessage, coverLayout, coverName, fieldDef, joinQuestions, keptFields, missingMessage, splitQuestions, wholeQuestion } from '@shared/tg/cover'

describe('what each style shows', () => {
  it('prints these fields on the page and keeps these in the Inspector', () => {
    expect(coverLayout(GUIDE_STYLE)).toEqual({ kind: 'guide', page: ['cover_title', 'cover_subtitle', 'authority'], panel: ['title', 'date', 'cover_logo', 'release', 'pdf_subject', 'author'] })
    expect(coverLayout(TRAINING_GUIDE_STYLE)).toEqual({ kind: 'tg', page: ['unit', 'cover_title', 'cover_subtitle', 'authority'], panel: ['title', 'date', 'distribution_1', 'distribution_2', 'release', 'pdf_subject', 'author'] })
    expect(coverLayout(MEMO_STYLE)).toEqual({ kind: 'memo', page: ['office_symbol', 'date', 'subject'], panel: ['title', 'distribution_1', 'distribution_2', 'signature', 'footer', 'unit', 'contents', 'release', 'pdf_subject', 'author'] })
    expect(coverLayout(PAPER_STYLE)).toEqual({ kind: 'strip', page: ['title'], panel: ['release', 'pdf_subject', 'author'] })
    expect(coverLayout(OPORD)).toEqual({ kind: 'strip', page: ['title', 'date'], panel: ['banner', 'release', 'pdf_subject', 'author'] })
  })

  it('gives a user style the layout of what it is, and a place for every field it needs', () => {
    const act = validateStyle({ id: 'act-paper', name: 'ACT Paper', structure: { cover: false, requiredMeta: ['title'] } })
    expect(coverLayout(act)).toEqual(coverLayout(PAPER_STYLE))
    const covered = validateStyle({ id: 'my-guide', name: 'My Guide', structure: { cover: true, requiredMeta: ['title', 'course_code'] } })
    expect(coverLayout(covered).kind).toBe('guide')
    expect(coverLayout(covered).panel).toContain('course_code')
    expect(coverLayout(validateStyle({ id: 'my-memo', name: 'My Memo', publication: 'memo' })).kind).toBe('memo')
  })

  it('names what the reader selects: the cover, the first page or the document details', () => {
    expect(coverName(coverLayout(GUIDE_STYLE).kind)).toBe('Cover')
    expect(coverName(coverLayout(MEMO_STYLE).kind)).toBe('First page')
    expect(coverName(coverLayout(OPORD).kind)).toBe('Document details')
  })

  it('labels a field for the style it is in', () => {
    expect(fieldDef('authority', GUIDE_STYLE).label).toBe('Status')
    expect(fieldDef('authority', TRAINING_GUIDE_STYLE).label).toBe('Authority and status')
    expect(fieldDef('course_code', GUIDE_STYLE).label).toBe('course_code')
  })
})

describe('plain messages', () => {
  it('says what an empty field needs and where to type it', () => {
    expect(missingMessage('cover_subtitle', GUIDE_STYLE)).toBe('The Guide style needs a subtitle: type it under the cover title.')
    expect(missingMessage('title', GUIDE_STYLE)).toBe('The Guide style needs a document title: type it in the Inspector, under Document title.')
    expect(missingMessage('authority', TRAINING_GUIDE_STYLE)).toBe('The Training Guide style needs an authority statement: type it on the cover.')
    expect(missingMessage('distribution_1', TRAINING_GUIDE_STYLE)).toBe('The Training Guide style needs a distribution line: type it in the Inspector, under Distribution line 1.')
    expect(missingMessage('subject', MEMO_STYLE)).toBe('The Memorandum style needs a subject: type it after SUBJECT on the first page.')
    expect(missingMessage('date', MEMO_STYLE)).toBe('The Memorandum style needs a date: type it at the top right of the first page.')
    expect(missingMessage('title', PAPER_STYLE)).toBe('The Paper style needs a document title: type it in Document details at the top of the page.')
  })

  it('says a question is still waiting for its answer', () => {
    expect(askMessage('distribution_1', TRAINING_GUIDE_STYLE, 'Which source did you use?')).toBe('The first distribution line still asks "Which source did you use?": type your answer in its place.')
  })

  it('never uses the words front matter, key or YAML', () => {
    for (const st of [GUIDE_STYLE, PAPER_STYLE, OPORD, TRAINING_GUIDE_STYLE, MEMO_STYLE]) {
      for (const k of st.structure.requiredMeta) expect(missingMessage(k, st)).not.toMatch(/front matter|front-matter|\bkey\b|yaml/i)
    }
  })
})

describe('questions from a guided form', () => {
  it('a value that is only a question shows empty, with the question as its hint', () => {
    expect(wholeQuestion('[What is the title of the guide?]')).toBe('What is the title of the guide?')
    expect(wholeQuestion('  [Who is the guide for?]  ')).toBe('Who is the guide for?')
    expect(wholeQuestion('[A-1]')).toBeNull()
    expect(wholeQuestion('Done [What next?] and more')).toBeNull()
  })

  it('a question inside a line is a blank to type over, and reads back as it was', () => {
    const v = 'Adapted for the game from [Which source did you use?], and more [x] here'
    const parts = splitQuestions(v)
    expect(parts).toEqual([{ text: 'Adapted for the game from ' }, { ask: 'Which source did you use?' }, { text: ', and more [x] here' }])
    expect(joinQuestions(parts)).toBe(v)
  })
})

describe('fields the style does not use', () => {
  it('lists the filled ones that would print in another style', () => {
    const doc = parseTg('---\ntitle: T\nstyle: guide\nkit: example/tg\ndistribution_1: Unit use only\ndistribution_2:\nunknown_key: x\n---\n\nText.\n')
    expect(keptFields(doc, GUIDE_STYLE)).toEqual(['distribution_1'])
    expect(keptFields(doc, TRAINING_GUIDE_STYLE)).toEqual([])
  })
})

// Picking a style for a document (New TG document, the Style readout, Library > Styles): what is written into the
// document, and what the notice afterwards says.
import { describe, expect, it } from 'vitest'
import { parseTg } from '@shared/tg/parse'
import { GUIDE_STYLE, MEMO_STYLE, PAPER_STYLE, TRAINING_GUIDE_STYLE } from '@shared/styles/manifest'
import { emptyRequired, newDocMeta, styleFields, switchNotice } from '@shared/styles/switch'

const SAMPLE = parseTg('---\ntitle: LeafWorks Sample Guide\ncover_title: LEAFWORKS | SAMPLE GUIDE\ncover_subtitle: A short guide\nauthority: A sample.\ndate: 20 November 2026\n---\n\nText.\n')

describe('picking a style', () => {
  it('a new document starts with the style and the fields it needs, empty', () => {
    expect(newDocMeta(GUIDE_STYLE)).toEqual([
      { key: 'style', value: 'guide' },
      { key: 'title', value: '' },
      { key: 'cover_title', value: '' },
      { key: 'cover_subtitle', value: '' },
      { key: 'authority', value: '' },
      { key: 'date', value: '' }
    ])
    expect(newDocMeta(PAPER_STYLE)).toEqual([{ key: 'style', value: 'paper' }, { key: 'title', value: '' }])
  })

  it('a switch writes the style and adds only the needed fields the document lacks; values stay', () => {
    expect(styleFields(SAMPLE, TRAINING_GUIDE_STYLE)).toEqual({ style: 'training-guide', distribution_1: '' })
    expect(styleFields(SAMPLE, PAPER_STYLE)).toEqual({ style: 'paper' })
  })

  it('counts the needed fields that are empty; a question from the guided form is not empty', () => {
    expect(emptyRequired(SAMPLE, TRAINING_GUIDE_STYLE)).toEqual(['distribution_1'])
    expect(emptyRequired(SAMPLE, GUIDE_STYLE)).toEqual([])
    const asked = parseTg('---\ntitle: T\nsubject: [What is the memorandum about?]\n---\n\nText.\n')
    expect(emptyRequired(asked, MEMO_STYLE)).toEqual(['date', 'distribution_1'])
  })

  it('says what is still needed after a switch, or how to take it back', () => {
    expect(switchNotice('Training Guide', 1, null)).toEqual({ kind: 'info', text: 'Switched to Training Guide; F8 takes you to the 1 empty field it needs.' })
    expect(switchNotice('Memorandum', 3, null).text).toBe('Switched to Memorandum; F8 takes you to the 3 empty fields it needs.')
    expect(switchNotice('Paper', 0, null)).toEqual({ kind: 'ok', text: 'Switched to Paper; Ctrl+Z switches it back.' })
    expect(switchNotice('Paper', 0, 'Notes.md').text).toBe('Notes.md now prints as Paper; Ctrl+Z switches it back.')
  })
})

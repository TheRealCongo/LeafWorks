// create_document and get_context for writing-kit types (docs/spec/agent-tools.md): the pure part. The shipped example
// kit and the fixture kit go through the real kit engine.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { kitContext, kitDocument, kitTemplateIds, withKitTemplates, type KitDocumentInput } from '@shared/agent/kitDocs'
import { TOOL_BY_NAME } from '@shared/agent/tools'
import { validateArgs } from '@shared/agent/validate'
import { checkKit } from '@shared/kits'
import type { Kit } from '@shared/kits'
import { parseTg } from '@shared/tg/parse'
import { preflightSource } from '@shared/preflight/source'
import { readKitFolder } from '../../../src/main/kits'
import { fixtureKit } from '../kits/helpers'

const EXAMPLE_FILES = await readKitFolder(join(__dirname, '../../../resources/kits/example'))
const example: Kit = checkKit(EXAMPLE_FILES).kit!
const fixture = fixtureKit()
const KITS = [example, fixture]

const TODAY = new Date(2026, 9, 19)
const input = (over: Partial<KitDocumentInput> = {}): KitDocumentInput => ({ title: 'Route Clearance', today: TODAY, author: 'Profile Name', ...over })
const make = (template: string, over: Partial<KitDocumentInput> = {}) => kitDocument(KITS, template, input(over))
const errorsOf = (text: string) => preflightSource(parseTg(text)).issues.filter((i) => i.severity === 'error')
const lf = (s: string): string => s.replace(/\r\n/g, '\n')

describe('the kit types an agent can start from', () => {
  it('names every type as <kit id>/<type id>, from the kits that are loaded', () => {
    expect(kitTemplateIds([example])).toEqual(['example/tg', 'example/qg', 'example/sop', 'example/drill', 'example/mfr', 'example/opord', 'example/warno', 'example/storyboard'])
    expect(kitTemplateIds(KITS)).toEqual([...kitTemplateIds([example]), 'test/guide', 'test/memo'])
    expect(kitTemplateIds([])).toEqual([])
  })

  it('lists label, part ids with kind and question, and example names, without help text or example bodies', () => {
    const list = kitContext([example])
    const tg = list.find((t) => t.template === 'example/tg')!
    expect(tg).toMatchObject({ label: 'Training Guide', group: 'Doctrine' })
    expect(tg.parts[0]).toEqual({ id: 'title', kind: 'line', question: expect.any(String) })
    expect(tg.parts.find((p) => p.id === 'fundamentals')).toMatchObject({ kind: 'paragraphs' })
    expect(tg.examples).toEqual(['EXCO TG 1 Reporting Contact'])
    expect(list.find((t) => t.template === 'example/mfr')!.parts.find((p) => p.id === 'points')).toMatchObject({ optional: true })
    expect(list.find((t) => t.template === 'example/opord')!.examples).toEqual(['EXCO OPORD Farm Compound Raid'])
    expect(kitContext([fixture]).find((t) => t.template === 'test/memo')!.examples).toEqual([])
    const json = JSON.stringify(list)
    expect(json).not.toContain('"help"')
    expect(json).not.toContain('.md')
    // The whole list stays small: it is part of get_context, which an agent calls first.
    expect(json.length).toBeLessThan(14_000)
  })
})

describe('create_document arguments', () => {
  const def = TOOL_BY_NAME.get('create_document')!
  const bad = (args: unknown): string | null => validateArgs(withKitTemplates(def, KITS), args)
  const base = { path: 'a.md', title: 'T' }

  it('takes the built-in templates and every kit type, and says which ones when the template is wrong', () => {
    expect(bad({ ...base, template: 'memo' })).toBeNull()
    expect(bad({ ...base, template: 'example/tg' })).toBeNull()
    expect(bad({ ...base, template: 'test/memo' })).toBeNull()
    const msg = bad({ ...base, template: 'example/nope' })!
    expect(msg).toContain('Argument "template" must be "blank"')
    expect(msg).toContain('"example/tg"')
    expect(msg).toContain('"example/storyboard"')
    // With no kits loaded only the built-in ones are accepted.
    expect(validateArgs(withKitTemplates(def, []), { ...base, template: 'example/tg' })).toContain('must be "blank"')
  })

  it('follows the kits: a type that is not loaded is not accepted', () => {
    expect(validateArgs(withKitTemplates(def, [fixture]), { ...base, template: 'example/tg' })).not.toBeNull()
    expect(validateArgs(withKitTemplates(def, [fixture]), { ...base, template: 'test/guide' })).toBeNull()
  })

  it('takes answers as text or a list of text, and example as text', () => {
    expect(bad({ ...base, template: 'example/tg', answers: { intro: 'Text.', fundamentals: ['One.', 'Two.'] } })).toBeNull()
    expect(bad({ ...base, template: 'example/tg', example: 'EXCO TG 1 Reporting Contact' })).toBeNull()
    expect(bad({ ...base, template: 'example/tg', answers: { intro: 5 } })).toContain('Argument "answers.intro" is not an answer')
    expect(bad({ ...base, template: 'example/tg', answers: { fundamentals: ['One.', 2] } })).toContain('answers.fundamentals')
    expect(bad({ ...base, template: 'example/tg', answers: 'text' })).toBe('Argument "answers" must be an object, not text.')
    expect(bad({ ...base, template: 'example/tg', example: 3 })).toBe('Argument "example" must be text, not 3.')
  })

  it('does not change the shared tool definition', () => {
    withKitTemplates(def, KITS)
    expect((def.inputSchema.properties as Record<string, Record<string, unknown>>).template.enum).toBeUndefined()
  })
})

describe('a document from answers', () => {
  it('fills the parts, numbers a tg paragraphs part with the TG labels, and sets the kit key', () => {
    const d = make('example/tg', {
      answers: { intro: 'Members clear the route.', source: 'FM 3-90', fundamentals: ['Move in file.', 'Report each checkpoint.'] }
    })
    const text = lf(d.text)
    expect(text).toContain('kit: example/tg')
    expect(text).toContain('\nMembers clear the route.\n')
    // Items are written without numbers; LeafWorks numbers them (section 1, then continuing).
    expect(text).toContain('\n1-1. Move in file.\n\n1-2. Report each checkpoint.\n')
    expect(text).toContain('Adapted for the game from FM 3-90,')
    expect(text).toContain('date: 19 October 2026')
    expect(text).toContain('author: Profile Name')
  })

  it('strips a number an item already starts with, so a list written with numbers is numbered once', () => {
    const text = lf(make('example/tg', { answers: { fundamentals: ['7-9. Move in file.', 'Report.'] } }).text)
    expect(text).toContain('1-1. Move in file.\n\n1-2. Report.')
    expect(text).not.toContain('7-9.')
  })

  it('numbers a list part as 1., 2., 3.', () => {
    const text = lf(make('example/warno', { answers: { prepare: ['Check the radio.', 'Load ammo.'] } }).text)
    expect(text).toContain('1. Check the radio.\n\n2. Load ammo.')
  })

  it('uses the title for the title part, unless answers gives one', () => {
    expect(lf(make('example/tg').text)).toContain('# Chapter 1 - Route Clearance')
    const own = lf(make('example/tg', { answers: { title: 'Other Name' } }).text)
    expect(own).toContain('# Chapter 1 - Other Name')
    expect(own).not.toContain('Route Clearance')
    // A blank answer counts as none.
    expect(lf(make('example/tg', { answers: { title: '   ' } }).text)).toContain('# Chapter 1 - Route Clearance')
  })

  it('leaves [question] for each required part with no answer and counts them', () => {
    const none = make('example/tg')
    const parts = example.types.find((t) => t.id === 'tg')!.parts
    expect(none.unanswered).toBe(parts.length - 1) // every part but the title
    for (const p of parts.filter((p) => p.id !== 'title')) expect(none.text, p.id).toContain(`[${p.question}]`)
    const some = make('example/tg', { answers: { intro: 'Text.', fundamentals: ['One.'], steps: [''] } })
    expect(some.unanswered).toBe(parts.length - 3)
    expect(some.text).not.toContain('[What does the guide train, in a few words?]'.replace('train', 'x'))
    expect(some.text).toContain('[List the steps or rules, one per paragraph.]')
  })

  it('does not count an optional part that was left out, and drops its line', () => {
    const d = make('example/mfr', { answers: { purpose: 'P.', scope: 'S.', topic_title: 'T', topic: 'X.', source: 'FM 3-90', source_title: 'FM', contact: 'Platoon Leader', source_notes: 'N.' } })
    expect(d.unanswered).toBe(0)
    expect(d.text).not.toContain('[')
    expect(d.text).not.toContain('{{')
  })

  it('a document with every required part answered passes preflight with no errors', () => {
    const d = make('example/mfr', { answers: { purpose: 'Set the sponsor rules.', scope: 'This applies to every member.', topic_title: 'Sponsor Duties', topic: 'A sponsor guides one member.', source: 'FM 3-90', source_title: 'Operations', contact: 'Platoon Leader', source_notes: 'Written from the unit SOPs.' } })
    expect(d.unanswered).toBe(0)
    expect(errorsOf(d.text)).toEqual([])
  })

  it('an unanswered document lists the placeholders as preflight errors', () => {
    const d = make('example/mfr', { answers: { purpose: 'Set the rules.', scope: 'Every member.' } })
    const messages = errorsOf(d.text).filter((i) => i.code === 'kit-unanswered').map((i) => i.message)
    const left = example.types.find((t) => t.id === 'mfr')!.parts.filter((p) => !p.optional && !['title', 'purpose', 'scope'].includes(p.id))
    expect(d.unanswered).toBe(left.length)
    // In the text the question is quoted in its brackets; on the cover the message names the field and quotes it.
    for (const p of left) expect(messages.some((m) => m.includes(`[${p.question}]`) || m.includes(`still asks "${p.question}"`)), p.id).toBe(true)
  })

  it('works for a kit that is not the example kit', () => {
    const d = make('test/guide', { answers: { purpose: 'Teach squads.', steps: ['Do this.', 'Do that.'] } })
    expect(lf(d.text)).toContain('kit: test/guide')
    expect(lf(d.text)).toContain('Teach squads.')
  })

  it('sets meta after the document is made: adds a key, replaces one, and lets date and author fill the template', () => {
    const d = make('example/tg', { answers: { intro: 'Text.' }, meta: { date: '1 May 2026', author: 'Sgt Test', classification: 'Unit use', style: 'paper' } })
    const text = lf(d.text)
    expect(text).toContain('date: 1 May 2026\n')
    expect(text).toContain('author: Sgt Test\n')
    expect(text).toContain('classification: Unit use\n')
    expect(text).toContain('style: paper\n')
    expect(text.match(/^style:/gm)).toHaveLength(1)
    expect(text.match(/^---$/gm)).toHaveLength(2)
    expect(text.slice(0, text.indexOf('\n---\n', 4))).not.toContain('Profile Name')
  })

  it('keeps meta values on one line and refuses a key that is not one word', () => {
    expect(lf(make('example/tg', { meta: { subject: 'Two\nLines' } }).text)).toContain('subject: Two Lines\n')
    expect(() => make('example/tg', { meta: { 'a: b': 'x' } })).toThrow(/key "a: b" in meta/)
  })

  // The checkout decides the template's line endings (CRLF on Windows, LF on the Linux CI runner).
  it('keeps the template line endings', () => {
    const text = make('example/mfr').text
    if (EXAMPLE_FILES['templates/mfr.md'].includes('\r\n')) {
      expect(text).toContain('\r\n')
      expect(text).not.toMatch(/(?<!\r)\n/)
    } else {
      expect(text).not.toContain('\r')
    }
  })
})

describe('a document from an example', () => {
  const NAME = 'EXCO New Member Mentors Memorandum for Record'

  it('copies the example with the kit key and no unanswered parts', () => {
    const d = make('example/mfr', { example: NAME })
    expect(d.unanswered).toBe(0)
    expect(lf(d.text)).toContain('kit: example/mfr')
    expect(lf(d.text)).toContain('title: 1st Example Company New Member Mentors Memorandum for Record')
    // The finished examples are the kit's own text and carry no error.
    expect([...new Set(errorsOf(d.text).map((i) => i.code))]).toEqual([])
  })

  it('keeps the example title, and meta.title changes it', () => {
    expect(lf(make('example/mfr', { example: NAME, title: 'Ignored' }).text)).not.toContain('Ignored')
    const renamed = lf(make('example/mfr', { example: NAME, meta: { title: 'Mine' } }).text)
    expect(renamed).toContain('title: Mine\n')
    expect(renamed.match(/^title:/gm)).toHaveLength(1)
  })

  it('takes the name with .md too', () => {
    expect(make('example/mfr', { example: `${NAME}.md` }).unanswered).toBe(0)
  })

  it('refuses answers together with an example', () => {
    expect(() => make('example/mfr', { example: NAME, answers: { purpose: 'x' } })).toThrow(/example or answers, not both/)
    // An empty answers is none.
    expect(() => make('example/mfr', { example: NAME, answers: {} })).not.toThrow()
  })

  it('names the examples when the name is not one of them, and says when the type has none', () => {
    expect(() => make('example/mfr', { example: 'Nope' })).toThrow('"Nope" is not one of the examples of example/mfr. They are: "EXCO New Member Mentors Memorandum for Record"')
    expect(() => make('test/memo', { example: 'Nope' })).toThrow('test/memo has no examples. Leave example out, or give answers.')
    // An example of another type is not one of this type's.
    expect(() => make('example/qg', { example: 'EXCO TG 1 Reporting Contact' })).toThrow(/not one of the examples of example\/qg/)
  })
})

describe('what is refused', () => {
  it('names the type and its parts for an answer id the type does not have', () => {
    expect(() => make('example/mfr', { answers: { purpose: 'x', goal: 'y', aim: 'z' } })).toThrow(
      'example/mfr has no part "goal", "aim". Its parts are: "title", "source", "source_title", "purpose", "scope", "topic_title", "topic", "points", "contact", "signature", "source_notes".'
    )
  })

  it('refuses a list for a part that is not paragraphs', () => {
    expect(() => make('example/mfr', { answers: { purpose: ['a', 'b'] } })).toThrow('The part "purpose" of example/mfr takes text, not a list')
  })

  it('refuses a template that is not a kit type', () => {
    expect(() => make('example/nope')).toThrow(/"example\/nope" is not a template/)
  })
})

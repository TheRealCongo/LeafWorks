import { describe, expect, it } from 'vitest'
import { assemble, typeOf } from '@shared/kits'
import type { Answers, Kit } from '@shared/kits'
import { preflightSource } from '@shared/preflight/source'
import { PAPER_STYLE } from '@shared/styles/manifest'
import { getMeta } from '@shared/tg/model'
import { renumber } from '@shared/tg/numbering'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import { VALUES, fixtureKit, withTemplate } from './helpers'

const kit = fixtureKit()
const FULL_GUIDE = {
  title: 'Hold a checkpoint',
  purpose: 'Teach squads to hold a checkpoint.',
  steps: ['Stop the vehicle.', 'Check the crew.', 'Release the vehicle.'],
  lead: 'Squad Leader'
}

describe('assembling a document', () => {
  it('fills a guide from the answers, with the steps numbered in their chapter', () => {
    expect(assemble(kit, 'guide', { ...FULL_GUIDE, remark: 'Bring a pen.' }, VALUES)).toBe(
      [
        '---',
        'title: Hold a checkpoint',
        'date: 19 October 2026',
        'author: Alex',
        'style: paper',
        'kit: test/guide',
        '---',
        '',
        '# Chapter 1 - Purpose',
        '<!-- header: Purpose -->',
        '',
        'Written for TU, the Test Unit.',
        '',
        '1-1. **Purpose.** Teach squads to hold a checkpoint.',
        '',
        '# Chapter 2 - Steps',
        '<!-- header: Steps -->',
        '',
        '2-1. Stop the vehicle.',
        '',
        '2-2. Check the crew.',
        '',
        '2-3. Release the vehicle.',
        '',
        '# Chapter 3 - Lead',
        '<!-- header: Lead -->',
        '',
        '3-1. **Lead.** The Squad Leader leads it.',
        '',
        'Bring a pen.',
        ''
      ].join('\n')
    )
  })

  it('carries kit: <kit id>/<type id> in the front matter and drops the template key', () => {
    for (const t of kit.types) {
      const text = assemble(kit, t.id, {}, VALUES)
      expect(getMeta(parseTg(text), 'kit')).toBe(`test/${t.id}`)
      expect(getMeta(parseTg(text), 'template')).toBeUndefined()
      expect(text).not.toMatch(/^template:/m)
    }
  })

  it('fills title, date and author from the values, and the unit from the kit', () => {
    const text = assemble(kit, 'memo', { subject: 'Range day', points: ['One.'] }, { title: 'A memo\nabout it', date: '1 May 2026', author: 'Pat' })
    const doc = parseTg(text)
    expect(getMeta(doc, 'title')).toBe('A memo about it')
    expect(getMeta(doc, 'date')).toBe('1 May 2026')
    expect(getMeta(doc, 'author')).toBe('Pat')
    expect(text).toContain('**From:** Pat')
    expect(text.trimEnd().endsWith('Test Unit')).toBe(true) // {{unit.name}}
    expect(assemble(kit, 'guide', FULL_GUIDE, VALUES)).toContain('Written for TU, the Test Unit.') // {{unit.short}}, {{unit.name}}
  })

  it('leaves [question] where a required part is not answered, for every kind', () => {
    const text = assemble(kit, 'guide', {}, VALUES)
    expect(text).toContain('title: [What is the guide called?]')
    expect(text).toContain('1-1. **Purpose.** [What does this guide teach, and to whom?]')
    expect(text).toContain('\n[List the steps, one per paragraph.]\n')
    expect(text).toContain('The [Who leads it?] leads it.')
    // empty, blank and missing answers all count as not answered
    for (const empty of [undefined, '', '   \n ']) {
      expect(assemble(kit, 'guide', { ...FULL_GUIDE, purpose: empty }, VALUES)).toContain('[What does this guide teach, and to whom?]')
    }
    for (const empty of [[], [''], ['  ', '\n']]) {
      expect(assemble(kit, 'guide', { ...FULL_GUIDE, steps: empty }, VALUES)).toContain('[List the steps, one per paragraph.]')
    }
  })

  it('removes the line of an optional part that is not answered, and the gap it leaves', () => {
    const memo = assemble(kit, 'memo', { subject: 'Range day', points: ['One.'] }, VALUES)
    expect(memo).not.toMatch(/Reply by/)
    expect(memo).not.toMatch(/\n\n\n/)
    expect(memo).toBe(
      ['---', 'title: Untitled Test guide', 'date: 19 October 2026', 'author: Alex', 'style: paper', 'kit: test/memo', '---', '', '## Memo', '', '**From:** Alex', '', '**Subject:** Range day', '', '1. One.', '', 'Test Unit', ''].join('\n')
    )
    const guide = assemble(kit, 'guide', FULL_GUIDE, VALUES)
    expect(guide.endsWith('3-1. **Lead.** The Squad Leader leads it.\n')).toBe(true)
    // answered, the line is there
    expect(assemble(kit, 'memo', { subject: 'S', points: ['One.'], reply: 'Friday' }, VALUES)).toContain('**Reply by:** Friday')
  })

  it('removes an optional paragraphs part, and keeps it when it has items', () => {
    const none = assemble(kit, 'memo', { subject: 'S', points: ['One.'], closing: ['', ' '] }, VALUES)
    expect(none).toContain('1. One.\n\nTest Unit\n')
    const some = assemble(kit, 'memo', { subject: 'S', points: ['One.'], closing: ['Thanks.', 'Out.'] }, VALUES)
    expect(some).toContain('1. One.\n\nThanks.\n\nOut.\n\nTest Unit\n')
  })

  it('removes an optional line inside the front matter', () => {
    const k = withTemplate('memo', fixtureKit().files['templates/memo.md'].replace('author: {{author}}', 'author: {{reply}}'))
    const text = assemble(k, 'memo', { subject: 'S', points: ['One.'] }, VALUES)
    expect(text.split('\n').slice(0, 6)).toEqual(['---', 'title: Untitled Test guide', 'date: 19 October 2026', 'style: paper', 'kit: test/memo', '---'])
  })

  it('numbers a list part 1., 2., 3. and takes the number a member typed off the item', () => {
    const text = assemble(kit, 'memo', { subject: 'S', points: ['Bring water.', '2. Bring ammo.', '', '3) Be early.'] }, VALUES)
    expect(text).toContain('1. Bring water.\n\n2. Bring ammo.\n\n3. Be early.\n')
  })

  it('leaves a none part unnumbered, one paragraph per item', () => {
    const text = assemble(kit, 'memo', { subject: 'S', points: ['A'], closing: ['Thanks.', 'Out.'] }, VALUES)
    expect(text).toContain('\n\nThanks.\n\nOut.\n\n')
  })

  it('numbers a tg part through the TG renumbering: labels run on from the chapter, and a typed label is replaced', () => {
    const text = assemble(kit, 'guide', { ...FULL_GUIDE, steps: ['One.', '7-4. Two.', 'Three.', 'Four.'] }, VALUES)
    expect(text).toContain('2-1. One.\n\n2-2. Two.\n\n2-3. Three.\n\n2-4. Four.\n')
    // nothing is left for the editor to renumber
    const doc = parseTg(text)
    expect(renumber(doc, { numbering: 'tg' }).changed).toEqual([])
    expect(serializeTg(doc)).toBe(text)
  })

  it('renumbers the template around the items, and the references to them', () => {
    const k = withTemplate(
      'guide',
      fixtureKit().files['templates/guide.md'].replace('{{steps}}', '2-1. **First.** Static.\n\n{{steps}}\n\n2-2. **Last.** See paragraph 2-1 and paragraph 2-2.')
    )
    const text = assemble(k, 'guide', { ...FULL_GUIDE, steps: ['A.', 'B.'] }, VALUES)
    expect(text).toContain('2-1. **First.** Static.\n\n2-2. A.\n\n2-3. B.\n\n2-4. **Last.** See paragraph 2-1 and paragraph 2-4.\n')
  })

  it('numbers several tg parts in the same chapter in one run', () => {
    const base = fixtureKit()
    const guide = base.types[0]
    const two: Kit = {
      ...base,
      types: [{ ...guide, parts: [...guide.parts, { id: 'more', question: 'More steps?', kind: 'paragraphs', number: 'tg', optional: false }] }, base.types[1]],
      files: { ...base.files, 'templates/guide.md': base.files['templates/guide.md'].replace('{{steps}}', '{{steps}}\n\n{{more}}') }
    }
    const text = assemble(two, 'guide', { ...FULL_GUIDE, steps: ['A.', 'B.'], more: ['C.'] }, VALUES)
    expect(text).toContain('2-1. A.\n\n2-2. B.\n\n2-3. C.\n')
  })

  it('does not renumber a document with no tg part', () => {
    const k = withTemplate('memo', fixtureKit().files['templates/memo.md'] + '\n# Chapter 5 - Late\n<!-- header: Late -->\n\n9-9. **Wrong on purpose.** Not touched.\n')
    expect(assemble(k, 'memo', { subject: 'S', points: ['A'] }, VALUES)).toContain('9-9. **Wrong on purpose.**')
  })

  it('keeps an answer as the member wrote it: paragraphs, marks and braces', () => {
    const purpose = 'Teach **squads**.\n\nUse {{author}} and {{unit.name}} as written.'
    const text = assemble(kit, 'guide', { ...FULL_GUIDE, purpose }, VALUES)
    expect(text).toContain('1-1. **Purpose.** Teach **squads**.\n\nUse {{author}} and {{unit.name}} as written.\n')
    expect(text).not.toContain('Use Alex')
  })

  it('writes a line, a pick and an item on one line, and a line in the front matter without breaks', () => {
    const text = assemble(kit, 'guide', { ...FULL_GUIDE, title: 'Two\r\nlines ', lead: 'Team\nLeader', steps: ['Item\nwith a break.'] }, VALUES)
    expect(text).toContain('title: Two lines\n')
    expect(text).toContain('The Team Leader leads it.')
    expect(text).toContain('2-1. Item with a break.\n')
  })

  it('takes a value a pick offers or the member own text', () => {
    expect(assemble(kit, 'guide', { ...FULL_GUIDE, lead: 'Gunner' }, VALUES)).toContain('The Gunner leads it.')
    expect(assemble(kit, 'guide', { ...FULL_GUIDE, lead: 'Rifleman' }, VALUES)).toContain('The Rifleman leads it.')
  })

  it('lets a part named title, date or author take the place of the value', () => {
    // the fixture guide has a `title` part
    expect(getMeta(parseTg(assemble(kit, 'guide', { ...FULL_GUIDE, title: 'From the part' }, { ...VALUES, title: 'From the values' })), 'title')).toBe('From the part')
    expect(getMeta(parseTg(assemble(kit, 'memo', { subject: 'S', points: ['A'] }, { ...VALUES, title: 'From the values' })), 'title')).toBe('From the values')
  })

  it('fills {{ spaced }} placeholders, keeps unknown ones as written, and fills a placeholder in a line once', () => {
    const k = withTemplate('memo', fixtureKit().files['templates/memo.md'].replace('{{unit.name}}', '{{ unit.name }} {{unit.short}} {{nobody}} {{subject}}'))
    expect(assemble(k, 'memo', { subject: '{{unit.short}}', points: ['A'] }, VALUES)).toContain('Test Unit TU {{nobody}} {{unit.short}}\n')
  })

  it('keeps the template line endings, byte-order mark and missing final newline', () => {
    const crlf = withTemplate('memo', fixtureKit().files['templates/memo.md'].replace(/\n/g, '\r\n'))
    const a = assemble(crlf, 'memo', { subject: 'S', points: ['A', 'B'], closing: ['C'] }, VALUES)
    expect(a.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/) // every break is CRLF
    expect(a.endsWith('Test Unit\r\n')).toBe(true)
    expect(a).toContain('1. A\r\n\r\n2. B\r\n\r\nC\r\n')
    const bom = withTemplate('memo', '\uFEFF' + fixtureKit().files['templates/memo.md'])
    expect(assemble(bom, 'memo', { subject: 'S', points: ['A'] }, VALUES).startsWith('\uFEFF---\n')).toBe(true)
    const bare = withTemplate('memo', fixtureKit().files['templates/memo.md'].trimEnd())
    expect(assemble(bare, 'memo', { subject: 'S', points: ['A'] }, VALUES).endsWith('Test Unit')).toBe(true)
  })

  it('keeps CRLF through the tg renumbering', () => {
    const crlf = withTemplate('guide', fixtureKit().files['templates/guide.md'].replace(/\n/g, '\r\n'))
    const a = assemble(crlf, 'guide', FULL_GUIDE, VALUES)
    expect(a.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
    expect(a).toContain('2-1. Stop the vehicle.\r\n\r\n2-2. Check the crew.\r\n')
  })

  it('gives a template with no front matter one, with the kit key', () => {
    const k = withTemplate('memo', '## Memo\n\n**Subject:** {{subject}}\n\n{{points}}\n\n{{closing}}\n\n{{reply}}\n')
    const text = assemble(k, 'memo', { subject: 'S', points: ['A'] }, VALUES)
    expect(text).toBe('---\nkit: test/memo\n---\n\n## Memo\n\n**Subject:** S\n\n1. A\n')
  })

  it('replaces a kit: key the template has', () => {
    const k = withTemplate('memo', fixtureKit().files['templates/memo.md'].replace('style: paper', 'kit: old/thing\nstyle: paper'))
    const text = assemble(k, 'memo', { subject: 'S', points: ['A'] }, VALUES)
    expect(text.match(/^kit:/gm)).toEqual(['kit:'])
    expect(text).toContain('kit: test/memo')
  })

  it('does not change the kit or the answers', () => {
    const before = JSON.stringify(kit)
    const answers = { ...FULL_GUIDE, steps: ['A', ' B '] }
    const copy = JSON.stringify(answers)
    assemble(kit, 'guide', answers, VALUES)
    expect(JSON.stringify(kit)).toBe(before)
    expect(JSON.stringify(answers)).toBe(copy)
  })

  it('gives the same text for the same answers', () => {
    expect(assemble(kit, 'guide', FULL_GUIDE, VALUES)).toBe(assemble(kit, 'guide', { ...FULL_GUIDE }, { ...VALUES }))
  })

  it('refuses a type the kit does not have, in plain words', () => {
    expect(() => assemble(kit, 'opord', {}, VALUES)).toThrow('The kit test has no document type opord. Pick one from the list.')
    expect(() => typeOf(kit, 'guide')).not.toThrow()
  })

  it('makes a document that passes preflight with no error once every part is answered', () => {
    const style = PAPER_STYLE
    const cases: [string, Answers][] = [
      ['guide', FULL_GUIDE],
      ['memo', { subject: 'Range day', points: ['Bring water.', 'Bring ammo.'] }]
    ]
    for (const [id, answers] of cases) {
      const text = assemble(kit, id, answers, VALUES)
      const r = preflightSource(parseTg(text), { style })
      expect({ id, errors: r.issues.filter((i) => i.severity === 'error').map((i) => i.code) }).toEqual({ id, errors: [] })
    }
  })
})

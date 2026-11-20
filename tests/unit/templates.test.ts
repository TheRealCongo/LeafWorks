import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILTIN_STYLES, styleForDoc } from '@shared/styles/manifest'
import { preflightSource } from '@shared/preflight/source'
import { getMeta } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { serializeTg } from '@shared/tg/serialize'
import {
  BUILTIN_TEMPLATES,
  fillTemplate,
  isTemplate,
  longDate,
  longDateFrom,
  makeTemplateText,
  parseTemplateKey,
  templateInfo,
  templateStyleId
} from '@shared/templates'

const DIR = join(__dirname, '../../resources/templates')
const read = (id: string): string => readFileSync(join(DIR, `${id}.md`), 'utf8')
const VALUES = { title: 'Operation Example', date: '18 October 2026', author: 'Alex' }

/** The style each built-in template is written for. */
const STYLE: Record<(typeof BUILTIN_TEMPLATES)[number], string> = {
  guide: 'guide',
  sop: 'guide',
  opord: 'opord',
  minutes: 'paper',
  memo: 'paper',
  'mod-readme': 'paper'
}

describe('the built-in templates', () => {
  it('are the six files in resources/templates, and nothing else', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')).sort()
    expect(files).toEqual([...BUILTIN_TEMPLATES].sort())
  })

  for (const id of BUILTIN_TEMPLATES) {
    describe(id, () => {
      const text = read(id)

      it('declares itself with a name and a one-line description', () => {
        const info = templateInfo(text)
        expect(info).not.toBeNull()
        expect(info!.name.length).toBeGreaterThan(1)
        expect(info!.description.length).toBeGreaterThan(10)
        expect(info!.description).not.toMatch(/[\r\n]/)
        expect(isTemplate(text)).toBe(true)
      })

      it('uses the style it is written for', () => {
        const doc = parseTg(fillTemplate(text, VALUES))
        expect(styleForDoc(doc).id).toBe(STYLE[id])
        const named = templateStyleId(text)
        if (named) expect(named).toBe(STYLE[id])
      })

      it('makes a document with no template key, no placeholders left and the values in place', () => {
        const filled = fillTemplate(text, VALUES)
        const doc = parseTg(filled)
        expect(getMeta(doc, 'template')).toBeUndefined()
        expect(filled).not.toMatch(/\{\{/)
        expect(getMeta(doc, 'title')).toBe('Operation Example')
        expect(getMeta(doc, 'date')).toBe('18 October 2026')
        expect(getMeta(doc, 'author')).toBe('Alex')
      })

      it('has zero preflight errors under its style, and writes back the same text it was read from', () => {
        const filled = fillTemplate(text, VALUES)
        const doc = parseTg(filled)
        const style = BUILTIN_STYLES.find((s) => s.id === STYLE[id])!
        const r = preflightSource(doc, { style })
        expect(r.issues.filter((i) => i.severity !== 'info').map((i) => `${i.code}: ${i.message}`)).toEqual([])
        expect(serializeTg(doc)).toBe(filled)
      })

      it('has zero preflight errors with the unit word list too, and with an empty author', () => {
        const doc = parseTg(fillTemplate(text, { ...VALUES, author: '' }).replace(/^(---\r?\n)/, '$1release: unit\n'))
        const style = BUILTIN_STYLES.find((s) => s.id === STYLE[id])!
        expect(preflightSource(doc, { style }).errors).toBe(0)
      })
    })
  }

  it('the OPORD template keeps the five paragraphs of Planner\'s OPORD template, in order', () => {
    const doc = parseTg(fillTemplate(read('opord'), VALUES))
    const bands = doc.blocks.filter((b) => b.type === 'band').map((b) => (b.type === 'band' ? b.title.map((r) => r.text).join('') : ''))
    expect(bands.filter((t) => /^\d\./.test(t))).toEqual(['1. Situation', '2. Mission', '3. Execution', '4. Sustainment', '5. Command and signal'])
    expect(bands.filter((t) => /^Annex /.test(t)).length).toBeGreaterThanOrEqual(3)
  })

  it('the Minutes template has the headings the Minutes builder fills in', () => {
    const text = read('minutes')
    expect(text).toMatch(/^\*\*Attendees:\*\*/m)
    expect(text).toMatch(/^##\s+Notes\s*$/m)
    expect(text).toMatch(/^#\s+Appendix A\b/m)
  })

  it('the checks do bite: a template with unfinished text or a broken reference would not pass', () => {
    const style = BUILTIN_STYLES.find((s) => s.id === 'paper')!
    const bad = parseTg(fillTemplate(read('memo'), VALUES) + '\nThis is TBD, see paragraph 9-9.\n')
    const codes = preflightSource(bad, { style }).issues.map((i) => i.code)
    expect(codes).toContain('todo')
    expect(codes).toContain('broken-reference')
  })
})

describe('fillTemplate', () => {
  const T = '---\ntitle: {{title}}\ndate: {{ date }}\nauthor: {{author}}\ntemplate: Name | Does a thing\n---\n\nBy {{author}} on {{date}}: {{title}}. {{unknown}}\n'

  it('fills the placeholders, drops the template key and leaves the rest alone', () => {
    expect(fillTemplate(T, VALUES)).toBe(
      '---\ntitle: Operation Example\ndate: 18 October 2026\nauthor: Alex\n---\n\nBy Alex on 18 October 2026: Operation Example. {{unknown}}\n'
    )
  })

  it('never expands a value again, and puts $ patterns in as they are', () => {
    const out = fillTemplate(T, { title: '{{author}} $& $1', date: 'd', author: 'a' })
    expect(out).toContain('title: {{author}} $& $1\n')
    expect(out).toContain('{{author}} $& $1. {{unknown}}')
  })

  it('keeps CRLF and a BOM, and puts a value on one line', () => {
    const out = fillTemplate('\uFEFF' + T.replace(/\n/g, '\r\n'), { title: 'Two\r\nlines', date: 'd', author: 'a' })
    expect(out.startsWith('\uFEFF---\r\ntitle: Two lines\r\n')).toBe(true)
    expect(out).not.toMatch(/(?<!\r)\n/)
    expect(out).not.toContain('template:')
  })

  it('leaves no trailing space after an empty value', () => {
    expect(fillTemplate(T, { title: 't', date: 'd', author: '' })).toContain('\nauthor:\n')
  })

  it('does not touch a "template:" line outside the front matter, or a document without front matter', () => {
    const body = '---\ntitle: x\n---\n\ntemplate: stays here\n'
    expect(fillTemplate(body, VALUES)).toBe(body)
    expect(fillTemplate('No front matter {{title}}\n', VALUES)).toBe('No front matter Operation Example\n')
  })
})

describe('the template key', () => {
  it('splits the name from the description at the first bar', () => {
    expect(parseTemplateKey('Minutes | Meeting minutes | with a bar')).toEqual({ name: 'Minutes', description: 'Meeting minutes | with a bar' })
    expect(parseTemplateKey('Memo')).toEqual({ name: 'Memo', description: '' })
    expect(parseTemplateKey('  | no name')).toBeNull()
    expect(parseTemplateKey(undefined)).toBeNull()
  })

  it('is read from the front matter only', () => {
    expect(templateInfo('---\ntitle: x\ntemplate: A | b\n---\n')).toEqual({ name: 'A', description: 'b' })
    expect(templateInfo('---\ntitle: x\n---\n\ntemplate: A | b\n')).toBeNull()
    expect(templateInfo('template: A | b\n')).toBeNull()
  })
})

describe('makeTemplateText (Save as template)', () => {
  it('turns title, date and author into placeholders and adds the key', () => {
    const text = '---\ntitle: My memo\ncover_title: X\ndate: 1 May 2026\nauthor: Alex\n---\n\nBody.\n'
    const out = makeTemplateText(text, { name: 'My memo', description: 'A memo' })
    expect(out).toBe('---\ntitle: {{title}}\ncover_title: X\ndate: {{date}}\nauthor: {{author}}\ntemplate: My memo | A memo\n---\n\nBody.\n')
    expect(templateInfo(out)).toEqual({ name: 'My memo', description: 'A memo' })
    // Making a document from it gives the document back, with new values.
    expect(fillTemplate(out, { title: 'T', date: 'D', author: 'A' })).toBe('---\ntitle: T\ncover_title: X\ndate: D\nauthor: A\n---\n\nBody.\n')
  })

  it('replaces an existing key, keeps CRLF and adds front matter when there is none', () => {
    const crlf = '---\r\ntitle: a\r\ntemplate: Old | text\r\n---\r\n\r\nBody.\r\n'
    expect(makeTemplateText(crlf, { name: 'New', description: '' })).toBe('---\r\ntitle: {{title}}\r\ntemplate: New\r\n---\r\n\r\nBody.\r\n')
    const bare = makeTemplateText('Just text.\n', { name: 'Bare', description: 'No front matter' })
    expect(templateInfo(bare)).toEqual({ name: 'Bare', description: 'No front matter' })
    expect(bare.endsWith('\n\nJust text.\n')).toBe(true)
  })
})

describe('dates', () => {
  it('writes the day the way the team does', () => {
    expect(longDate(new Date(2026, 9, 18))).toBe('18 October 2026')
    expect(longDate(new Date(2026, 0, 5))).toBe('5 January 2026')
  })

  it('keeps the day an ISO date names, whatever the time zone', () => {
    expect(longDateFrom('2026-10-18')).toBe('18 October 2026')
    expect(longDateFrom('2026-10-18T23:59:59-08:00')).toBe('18 October 2026')
    expect(longDateFrom('2026-01-05T00:00:01Z')).toBe('5 January 2026')
    expect(longDateFrom('not a date')).toBeNull()
    expect(longDateFrom('')).toBeNull()
  })
})

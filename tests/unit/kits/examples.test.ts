import { describe, expect, it } from 'vitest'
import { exampleName, exampleSection, sectionUnder, startFrom, withKitKey, withoutSourceNote } from '@shared/kits'
import { getMeta } from '@shared/tg/model'
import { parseTg } from '@shared/tg/parse'
import { fixtureKit } from './helpers'

const DOC = [
  '---',
  'title: A guide',
  '# a comment line in the front matter',
  '---',
  '',
  '# Chapter 1 - Purpose',
  '<!-- header: Purpose -->',
  '',
  '1-1. **Purpose.** Teach it.',
  '',
  '## Section I - Basics',
  '',
  '1-2. First idea.',
  '',
  '### A **bold** point',
  '',
  '1-3. Detail.',
  '',
  '## Section II - More',
  '',
  '1-4. Second idea.',
  '',
  '# Appendix A - Words',
  '<!-- header: Words -->',
  '',
  '```',
  '# not a heading',
  '```',
  '',
  'A-1. The last paragraph.',
  ''
].join('\n')

describe('sectionUnder: the text under a heading', () => {
  it('is the text down to the next heading of the same level, lower headings included, without the header comment', () => {
    expect(sectionUnder(DOC, 'Purpose')).toBe(
      ['1-1. **Purpose.** Teach it.', '', '## Section I - Basics', '', '1-2. First idea.', '', '### A **bold** point', '', '1-3. Detail.', '', '## Section II - More', '', '1-4. Second idea.'].join('\n')
    )
  })

  it('stops at a heading of a higher or the same level', () => {
    expect(sectionUnder(DOC, 'Basics')).toBe(['1-2. First idea.', '', '### A **bold** point', '', '1-3. Detail.'].join('\n'))
    expect(sectionUnder(DOC, 'A bold point')).toBe('1-3. Detail.')
    expect(sectionUnder(DOC, 'More')).toBe('1-4. Second idea.')
  })

  it('runs to the end of the file for the last section, and does not read # in a fenced block as a heading', () => {
    expect(sectionUnder(DOC, 'Words')).toBe(['```', '# not a heading', '```', '', 'A-1. The last paragraph.'].join('\n'))
  })

  it('matches the heading with or without its Chapter, Section or Appendix prefix, ignoring case, spaces and **', () => {
    expect(sectionUnder(DOC, 'Chapter 1 - Purpose')).toBe(sectionUnder(DOC, 'Purpose'))
    expect(sectionUnder(DOC, 'section i - basics')).toBe(sectionUnder(DOC, 'Basics'))
    expect(sectionUnder(DOC, 'Appendix A - Words')).toBe(sectionUnder(DOC, 'words'))
    expect(sectionUnder(DOC, '  A   BOLD point ')).toBe('1-3. Detail.')
    expect(sectionUnder(DOC, 'A **bold** point')).toBe('1-3. Detail.')
  })

  it('is null when no heading matches, including words from the front matter or the body text', () => {
    expect(sectionUnder(DOC, 'Conclusion')).toBeNull()
    expect(sectionUnder(DOC, 'a comment line in the front matter')).toBeNull()
    expect(sectionUnder(DOC, 'not a heading')).toBeNull()
    expect(sectionUnder(DOC, 'Teach it')).toBeNull()
    expect(sectionUnder(DOC, '  ')).toBeNull()
  })

  it('takes the first of two headings with the same text', () => {
    expect(sectionUnder('# One\n\nfirst\n\n# One\n\nsecond\n', 'One')).toBe('first')
  })

  it('is an empty string for a heading with nothing under it', () => {
    expect(sectionUnder('# One\n# Two\n\ntext\n', 'One')).toBe('')
  })

  it('reads CRLF text and returns \\n line breaks', () => {
    expect(sectionUnder(DOC.replace(/\n/g, '\r\n'), 'Basics')).toBe(sectionUnder(DOC, 'Basics'))
  })

  it('skips a one-line source note above the front matter', () => {
    expect(sectionUnder('<!-- Source: somewhere -->\n' + DOC, 'Purpose')).toBe(sectionUnder(DOC, 'Purpose'))
    expect(sectionUnder('<!-- Source: somewhere -->\n' + DOC, 'a comment line in the front matter')).toBeNull()
  })

  it('works on a file with no front matter', () => {
    expect(sectionUnder('# Chapter 2 - Steps\n<!-- header: Steps -->\n\n2-1. Go.\n', 'Steps')).toBe('2-1. Go.')
  })
})

describe('exampleSection: the example of a part', () => {
  const kit = fixtureKit()
  const parts = Object.fromEntries(kit.types[0].parts.map((p) => [p.id, p]))

  it('is the text under the part example heading in its file', () => {
    expect(exampleSection(kit, parts.purpose)).toBe('1-1. **Purpose.** This guide teaches a squad to hold a checkpoint.')
    expect(exampleSection(kit, parts.steps)).toBe(
      [
        '2-1. **Stop the vehicle.** Signal the driver to halt at the line.',
        '',
        '2-2. **Check the crew.** Ask each person to show their pass.',
        '',
        '## Section I - Closing out',
        '',
        '2-3. **Release.** Wave the vehicle through.'
      ].join('\n')
    )
  })

  it('is null for a part with no example', () => {
    expect(exampleSection(kit, parts.title)).toBeNull()
    expect(exampleSection(kit, parts.lead)).toBeNull()
  })

  it('is null when the file is no longer in the kit', () => {
    const { 'examples/Finished guide.md': _gone, ...files } = kit.files
    expect(exampleSection({ ...kit, files }, parts.purpose)).toBeNull()
  })
})

describe('startFrom: a copy of a finished example', () => {
  const kit = fixtureKit()

  it('is the example with kit: <kit id>/<type id> and release: unit added to its front matter, and nothing else changed', () => {
    const copy = startFrom(kit, 'guide', 'examples/Another guide.md')
    expect(copy).toBe(kit.files['examples/Another guide.md'].replace('style: paper\n', 'style: paper\nkit: test/guide\nrelease: unit\n'))
    expect(getMeta(parseTg(copy), 'release')).toBe('unit')
    expect(getMeta(parseTg(copy), 'kit')).toBe('test/guide')
  })

  it('gives the copy the style its type\'s template names when the example names none, and leaves a named style alone', () => {
    const bare = (path: string): string => kit.files[path].replace(/^style:.*\n/m, '')
    const unnamed = { ...kit, files: { ...kit.files, 'examples/Another guide.md': bare('examples/Another guide.md') } }
    expect(getMeta(parseTg(unnamed.files['examples/Another guide.md']), 'style')).toBeUndefined()
    const copy = startFrom(unnamed, 'guide', 'examples/Another guide.md')
    expect(getMeta(parseTg(copy), 'style')).toBe('paper')
    expect(copy.match(/^style:/gm)?.length).toBe(1)
    // The template's own style is read, not the example's neighbours: another template, another style.
    const other = { ...unnamed, files: { ...unnamed.files, 'templates/guide.md': kit.files['templates/guide.md'].replace('style: paper', 'style: opord') } }
    expect(getMeta(parseTg(startFrom(other, 'guide', 'examples/Another guide.md')), 'style')).toBe('opord')
    // An example that names a style keeps it.
    const named = { ...other, files: { ...other.files, 'examples/Another guide.md': kit.files['examples/Another guide.md'].replace('paper', 'guide') } }
    expect(getMeta(parseTg(startFrom(named, 'guide', 'examples/Another guide.md')), 'style')).toBe('guide')
    // A template with no style adds none.
    const noStyle = { ...unnamed, files: { ...unnamed.files, 'templates/guide.md': kit.files['templates/guide.md'].replace(/^style:.*\n/m, '') } }
    expect(getMeta(parseTg(startFrom(noStyle, 'guide', 'examples/Another guide.md')), 'style')).toBeUndefined()
  })

  it('keeps a release level the example already names', () => {
    const named = { ...kit, files: { ...kit.files, 'examples/Another guide.md': kit.files['examples/Another guide.md'].replace('style: paper\n', 'style: paper\nrelease: public\n') } }
    const copy = startFrom(named, 'guide', 'examples/Another guide.md')
    expect(getMeta(parseTg(copy), 'release')).toBe('public')
    expect(copy.match(/^release:/gm)?.length).toBe(1)
  })

  it('leaves out the one-line source note above the front matter, so the front matter is first', () => {
    const original = kit.files['examples/Finished guide.md']
    expect(original.startsWith('<!-- Source: ')).toBe(true)
    const copy = startFrom(kit, 'guide', 'examples/Finished guide.md')
    expect(copy.startsWith('---\ntitle: Finished guide\n')).toBe(true)
    expect(copy).not.toContain('Source:')
    expect(getMeta(parseTg(copy), 'title')).toBe('Finished guide')
    expect(getMeta(parseTg(copy), 'kit')).toBe('test/guide')
    expect(copy.slice(copy.indexOf('# Chapter 1'))).toBe(original.slice(original.indexOf('# Chapter 1')))
  })

  it('replaces a kit: key the example already has', () => {
    const k = { ...kit, files: { ...kit.files, 'examples/Another guide.md': kit.files['examples/Another guide.md'].replace('title:', 'kit: other/thing\ntitle:') } }
    const copy = startFrom(k, 'guide', 'examples/Another guide.md')
    expect(copy.match(/^kit:.*$/gm)).toEqual(['kit: test/guide'])
  })

  it('refuses a file that is not one of the type examples, and a type the kit does not have', () => {
    expect(() => startFrom(kit, 'memo', 'examples/Another guide.md')).toThrow("Another guide isn't one of the examples of Test memo. Pick one from the list.")
    expect(() => startFrom(kit, 'nope', 'examples/Another guide.md')).toThrow('has no document type nope')
  })

  it('names the example by its file name', () => {
    expect(exampleName('examples/EXCO TG 1 Reporting Contact.md')).toBe('EXCO TG 1 Reporting Contact')
    expect(exampleName('plain.MD')).toBe('plain')
  })
})

describe('withKitKey', () => {
  it('adds the key after the other keys, or replaces it in place', () => {
    expect(withKitKey('---\na: 1\nb: 2\n---\n\nBody\n', 'k/t')).toBe('---\na: 1\nb: 2\nkit: k/t\n---\n\nBody\n')
    expect(withKitKey('---\na: 1\nkit: old\nb: 2\n---\n\nBody\n', 'k/t')).toBe('---\na: 1\nkit: k/t\nb: 2\n---\n\nBody\n')
    expect(withKitKey('---\nkit: a/b\nb: 2\nkit: c/d\n---\n', 'k/t')).toBe('---\nkit: k/t\nb: 2\n---\n')
  })

  it('writes the key in the file line endings', () => {
    expect(withKitKey('---\r\na: 1\r\n---\r\n\r\nBody', 'k/t')).toBe('---\r\na: 1\r\nkit: k/t\r\n---\r\n\r\nBody')
  })

  it('makes front matter for a text with none, after a byte-order mark if there is one', () => {
    expect(withKitKey('Body\n', 'k/t')).toBe('---\nkit: k/t\n---\n\nBody\n')
    expect(withKitKey('\uFEFFBody\r\n', 'k/t')).toBe('\uFEFF---\r\nkit: k/t\r\n---\r\n\r\nBody\r\n')
  })

  it('fills front matter that has no keys', () => {
    expect(withKitKey('---\n---\n\nBody\n', 'k/t')).toBe('---\nkit: k/t\n---\n\nBody\n')
  })
})

describe('withoutSourceNote', () => {
  it('drops a one-line HTML comment that sits above the front matter, with the blank lines after it', () => {
    expect(withoutSourceNote('<!-- Source: x -->\n\n---\na: 1\n---\n')).toBe('---\na: 1\n---\n')
    expect(withoutSourceNote('\uFEFF<!-- Source: x -->\r\n---\r\na: 1\r\n---\r\n')).toBe('\uFEFF---\r\na: 1\r\n---\r\n')
  })

  it('leaves everything else as it is', () => {
    for (const text of ['---\na: 1\n---\n\n<!-- Source: x -->\n', '<!-- a -->\nBody\n', '<!--\nmulti\n-->\n---\na: 1\n---\n', 'Body']) {
      expect(withoutSourceNote(text)).toBe(text)
    }
  })
})

import { describe, expect, it } from 'vitest'
import { KitError, checkKit, describeProblem, loadKit } from '@shared/kits'
import { FILES, edited, fixtureKit, problemsOf } from './helpers'

/** The one problem the files give, as `file | field`, with the message to look into. */
function only(files: Record<string, string>): { at: string; message: string } {
  const problems = problemsOf(files)
  expect(problems.map((p) => `${p.file} | ${p.field}`)).toHaveLength(1)
  return { at: `${problems[0].file} | ${problems[0].field}`, message: problems[0].message }
}

describe('loading the fixture kit', () => {
  it('gives the unit, the lists, the types and their parts', () => {
    const kit = fixtureKit()
    expect(kit.id).toBe('test')
    expect(kit.unit).toEqual({ name: 'Test Unit', short: 'TU' })
    expect(kit.lists).toEqual({ roles: ['Squad Leader', 'Team Leader', 'Rifleman'] })
    expect(kit.types.map((t) => [t.id, t.label, t.group])).toEqual([
      ['guide', 'Test guide', 'Doctrine'],
      ['memo', 'Test memo', 'Memo']
    ])
    const guide = kit.types[0]
    expect(guide.template).toBe('templates/guide.md')
    expect(guide.examples).toEqual(['examples/Finished guide.md', 'examples/Another guide.md'])
    expect(guide.parts.map((p) => [p.id, p.kind, p.number, p.list, p.optional])).toEqual([
      ['title', 'line', undefined, undefined, false],
      ['purpose', 'text', undefined, undefined, false],
      ['steps', 'paragraphs', 'tg', undefined, false],
      ['lead', 'pick', undefined, 'roles', false],
      ['remark', 'line', undefined, undefined, true]
    ])
    expect(guide.parts[1].example).toEqual({ file: 'examples/Finished guide.md', heading: 'Purpose' })
    expect(guide.parts[0].help).toBe('One line. This becomes the title of the document.')
    expect(kit.types[1].parts.map((p) => [p.id, p.number])).toEqual([['subject', undefined], ['points', 'list'], ['closing', 'none'], ['reply', undefined]])
    expect(kit.types[1].examples).toEqual([])
  })

  it('keeps the kit folder text for the templates, the examples and anything else in it', () => {
    expect(fixtureKit().files['templates/guide.md']).toContain('{{steps}}')
    expect(fixtureKit().files['examples/Another guide.md']).toContain('clear a room')
  })

  it('loadKit returns the same kit', () => {
    expect(loadKit('test', FILES)).toEqual(fixtureKit())
  })

  it('reads a kit.json that starts with a byte-order mark', () => {
    expect(checkKit({ ...FILES, 'kit.json': '\uFEFF' + FILES['kit.json'] }).problems).toEqual([])
  })

  it('does not need "lists" when no part picks from one', () => {
    const files = edited((json, f) => {
      delete json.lists
      json.types[0].parts = json.types[0].parts.filter((p: { kind: string }) => p.kind !== 'pick')
      f['templates/guide.md'] = f['templates/guide.md'].replace('The {{lead}} leads it.', 'Led by the squad.')
    })
    expect(checkKit(files).problems).toEqual([])
    expect(checkKit(files).kit!.lists).toEqual({})
  })
})

describe('kit.json', () => {
  it('is required', () => {
    const { kit, problems } = checkKit({ 'templates/guide.md': 'x' })
    expect(kit).toBeNull()
    expect(problems).toEqual([{ file: 'kit.json', field: 'the file', message: expect.stringContaining("isn't in the kit folder") }])
  })

  it('must be JSON', () => {
    const r = only({ ...FILES, 'kit.json': '{ "id": ' })
    expect(r.at).toBe('kit.json | the file')
    expect(r.message).toContain("isn't valid JSON")
  })

  it('must be one object', () => {
    expect(only({ ...FILES, 'kit.json': '[]' }).at).toBe('kit.json | the file')
    expect(only({ ...FILES, 'kit.json': '"example"' }).at).toBe('kit.json | the file')
  })

  it('needs an id of one plain word', () => {
    for (const id of [undefined, '', 'has space', 'a/b', '1example', 7]) {
      expect(only(edited((j) => (j.id = id))).at).toBe('kit.json | id')
    }
    expect(problemsOf(edited((j) => (j.id = 'example-2_x')))).toEqual([])
  })

  it('needs a unit with a name and a short name', () => {
    expect(only(edited((j) => delete j.unit)).at).toBe('kit.json | unit')
    expect(only(edited((j) => (j.unit = 'EXCO'))).at).toBe('kit.json | unit')
    expect(only(edited((j) => (j.unit = { short: 'TU' }))).at).toBe('kit.json | unit.name')
    expect(only(edited((j) => (j.unit = { name: ' ', short: 'TU' }))).at).toBe('kit.json | unit.name')
    expect(only(edited((j) => (j.unit = { name: 'Test Unit' }))).at).toBe('kit.json | unit.short')
  })

  it('needs lists to be lists of values', () => {
    expect(only(edited((j) => (j.lists = []))).at).toBe('kit.json | lists')
    expect(only(edited((j) => (j.lists.roles = 'Rifleman'))).at).toBe('kit.json | lists.roles')
    expect(only(edited((j) => (j.lists.roles = ['Rifleman', 4]))).at).toBe('kit.json | lists.roles')
    expect(only(edited((j) => (j.lists.roles = ['Rifleman', '']))).at).toBe('kit.json | lists.roles')
  })

  it('needs at least one type', () => {
    expect(only(edited((j) => delete j.types)).at).toBe('kit.json | types')
    expect(only(edited((j) => (j.types = []))).at).toBe('kit.json | types')
    expect(only(edited((j) => (j.types = 'guide'))).at).toBe('kit.json | types')
  })
})

describe('a document type', () => {
  it('must be an object', () => {
    expect(only(edited((j) => (j.types[1] = 'memo'))).at).toBe('kit.json | types[1]')
  })

  it('needs an id of one plain word, different from the other types', () => {
    expect(only(edited((j) => delete j.types[0].id)).at).toBe('kit.json | types[0].id')
    expect(only(edited((j) => (j.types[0].id = 'a b'))).at).toBe('kit.json | types[0].id')
    const dup = only(edited((j) => (j.types[1].id = 'guide')))
    expect(dup.at).toBe('kit.json | types[1].id')
    expect(dup.message).toContain('used by an earlier type')
  })

  it('needs a label and a group', () => {
    expect(only(edited((j) => delete j.types[0].label)).at).toBe('kit.json | types[0].label')
    expect(only(edited((j) => (j.types[0].label = ''))).at).toBe('kit.json | types[0].label')
    expect(only(edited((j) => delete j.types[1].group)).at).toBe('kit.json | types[1].group')
  })

  it('needs a template that is a file in the kit folder', () => {
    expect(only(edited((j) => delete j.types[0].template)).at).toBe('kit.json | types[0].template')
    const gone = only(edited((j) => (j.types[0].template = 'templates/nope.md')))
    expect(gone.at).toBe('kit.json | types[0].template')
    expect(gone.message).toContain('templates/nope.md')
    expect(gone.message).toContain("isn't in the kit folder")
  })

  it('refuses a path that leaves the kit folder', () => {
    for (const path of ['../kit.json', 'templates/../kit.json', '/etc/hosts', 'C:/kit.json', 'templates\\guide.md', 'templates//guide.md', './kit.json']) {
      const r = only(edited((j) => (j.types[0].template = path)))
      expect(r.at).toBe('kit.json | types[0].template')
      expect(r.message).toContain('inside the kit folder')
    }
  })

  it('needs examples to be a list of files in the kit folder', () => {
    expect(only(edited((j) => (j.types[0].examples = 'examples/Finished guide.md'))).at).toBe('kit.json | types[0].examples')
    const gone = only(edited((j) => (j.types[0].examples[1] = 'examples/Missing.md')))
    expect(gone.at).toBe('kit.json | types[0].examples[1]')
    expect(gone.message).toContain('examples/Missing.md')
    expect(problemsOf(edited((j) => delete j.types[0].examples))).toEqual([])
  })

  it('needs at least one part', () => {
    expect(only(edited((j) => (j.types[1].parts = []))).at).toBe('kit.json | types[1].parts')
    expect(only(edited((j) => delete j.types[1].parts)).at).toBe('kit.json | types[1].parts')
  })
})

describe('a part', () => {
  const part = (j: Record<string, any>): Record<string, any> => j.types[0].parts[2] // steps

  it('must be an object', () => {
    expect(only(edited((j) => (j.types[0].parts[1] = 'purpose'))).at).toBe('kit.json | types[0].parts[1]')
  })

  it('needs an id of one plain word, different from the other parts of its type', () => {
    expect(only(edited((j) => delete part(j).id)).at).toBe('kit.json | types[0].parts[2].id')
    expect(only(edited((j) => (part(j).id = 'two words'))).at).toBe('kit.json | types[0].parts[2].id')
    const dup = only(edited((j) => (part(j).id = 'purpose')))
    expect(dup.at).toBe('kit.json | types[0].parts[2].id')
    expect(dup.message).toContain('used by an earlier part')
    // the same id in another type is fine
    const shared = edited((j, f) => {
      j.types[1].parts[0].id = 'purpose'
      f['templates/memo.md'] = f['templates/memo.md'].replace('{{subject}}', '{{purpose}}')
    })
    expect(problemsOf(shared)).toEqual([])
  })

  it('needs a question on one line', () => {
    expect(only(edited((j) => delete part(j).question)).at).toBe('kit.json | types[0].parts[2].question')
    expect(only(edited((j) => (part(j).question = '  '))).at).toBe('kit.json | types[0].parts[2].question')
    const two = only(edited((j) => (part(j).question = 'First\nSecond')))
    expect(two.at).toBe('kit.json | types[0].parts[2].question')
    expect(two.message).toContain('one line')
  })

  it('needs help to be text and optional to be true or false', () => {
    expect(only(edited((j) => (part(j).help = 4))).at).toBe('kit.json | types[0].parts[2].help')
    expect(only(edited((j) => (part(j).optional = 'yes'))).at).toBe('kit.json | types[0].parts[2].optional')
    expect(problemsOf(edited((j) => delete part(j).help))).toEqual([])
  })

  it('needs one of the four kinds', () => {
    for (const kind of [undefined, 'lines', 'steps', 'list', 3]) {
      const r = only(edited((j) => (part(j).kind = kind)))
      expect(r.at).toBe('kit.json | types[0].parts[2].kind')
      expect(r.message).toContain('line, text, paragraphs, pick')
    }
  })

  it('takes number only on paragraphs, and only tg, list or none', () => {
    expect(only(edited((j) => (part(j).number = 'roman'))).at).toBe('kit.json | types[0].parts[2].number')
    expect(only(edited((j) => (j.types[0].parts[0].number = 'tg'))).at).toBe('kit.json | types[0].parts[0].number')
    for (const n of ['tg', 'list', 'none']) expect(problemsOf(edited((j) => (part(j).number = n)))).toEqual([])
    expect(checkKit(edited((j) => delete part(j).number)).kit!.types[0].parts[2].number).toBe('none')
  })

  it('needs a pick to name a list that exists, and a list only on a pick', () => {
    expect(only(edited((j) => delete j.types[0].parts[3].list)).at).toBe('kit.json | types[0].parts[3].list')
    const unknown = only(edited((j) => (j.types[0].parts[3].list = 'ranks')))
    expect(unknown.at).toBe('kit.json | types[0].parts[3].list')
    expect(unknown.message).toContain('"ranks"')
    expect(only(edited((j) => (j.types[0].parts[0].list = 'roles'))).at).toBe('kit.json | types[0].parts[0].list')
  })

  describe('example', () => {
    it('must be an object with a file and a heading', () => {
      expect(only(edited((j) => (j.types[0].parts[1].example = 'Purpose'))).at).toBe('kit.json | types[0].parts[1].example')
      expect(only(edited((j) => delete j.types[0].parts[1].example.file)).at).toBe('kit.json | types[0].parts[1].example.file')
      expect(only(edited((j) => delete j.types[0].parts[1].example.heading)).at).toBe('kit.json | types[0].parts[1].example.heading')
    })

    it('names a file in the kit folder', () => {
      const r = only(edited((j) => (j.types[0].parts[1].example.file = 'examples/Gone.md')))
      expect(r.at).toBe('kit.json | types[0].parts[1].example.file')
      expect(r.message).toContain('examples/Gone.md')
    })

    it('names a heading that is in that file, naming the file and the heading', () => {
      const r = only(edited((j) => (j.types[0].parts[1].example.heading = 'Conclusion')))
      expect(r.at).toBe('examples/Finished guide.md | heading "Conclusion"')
      expect(r.message).toContain("isn't a heading in this file")
      expect(r.message).toContain('types[0].parts[1].example.heading')
    })

    it('names a heading that has text under it', () => {
      const r = only(edited((j, files) => {
        files['examples/Finished guide.md'] += '\n# Chapter 3 - Empty\n<!-- header: Empty -->\n'
        j.types[0].parts[1].example.heading = 'Empty'
      }))
      expect(r.at).toBe('examples/Finished guide.md | heading "Empty"')
      expect(r.message).toContain('no text under it')
    })
  })
})

describe('a template', () => {
  it('may use only placeholders the kit knows', () => {
    const r = only(edited((_j, files) => (files['templates/guide.md'] += '\nSigned {{signature}}.\n')))
    expect(r.at).toBe('templates/guide.md | {{signature}}')
    expect(r.message).toContain('unit.name')
  })

  it('knows title, date, author, unit.name and unit.short without a part', () => {
    expect(problemsOf(edited((_j, files) => (files['templates/memo.md'] += '\n{{ unit.short }} {{title}} {{date}} {{author}}\n')))).toEqual([])
  })

  it('must use every part, or its answer would go nowhere', () => {
    const r = only(edited((_j, files) => (files['templates/guide.md'] = files['templates/guide.md'].replace('The {{lead}} leads it.', 'Nobody leads it.'))))
    expect(r.at).toBe('templates/guide.md | {{lead}}')
    expect(r.message).toContain('Who leads it?')
  })

  it('must have a paragraphs placeholder stand alone on its line', () => {
    const inline = only(edited((_j, files) => (files['templates/guide.md'] = files['templates/guide.md'].replace('{{steps}}', 'Steps: {{steps}}'))))
    expect(inline.at).toBe('templates/guide.md | {{steps}}')
    expect(inline.message).toContain('stand alone')
    // spaces inside the braces and around the line are fine
    expect(problemsOf(edited((_j, files) => (files['templates/guide.md'] = files['templates/guide.md'].replace('{{steps}}', '  {{ steps }}  ')))))
      .toEqual([])
  })

  it('is checked for every type', () => {
    const r = only(edited((_j, files) => (files['templates/memo.md'] = files['templates/memo.md'].replace('{{closing}}', ''))))
    expect(r.at).toBe('templates/memo.md | {{closing}}')
  })
})

describe('refusing a kit', () => {
  it('names the file and the field in plain words, and what to do next', () => {
    let error: unknown
    try {
      loadKit('test', edited((j) => (j.types[0].parts[2].kind = 'steps')))
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(KitError)
    const e = error as KitError
    expect(e.folder).toBe('test')
    expect(e.message).toBe(
      'Couldn\'t use the kit test. kit.json, types[0].parts[2].kind: must be one of line, text, paragraphs, pick, but it is "steps" (type "guide", part "steps"). Fix that and open the Library again.'
    )
  })

  it('counts the other problems', () => {
    const files = edited((j) => {
      j.types[0].parts[2].kind = 'steps'
      j.types[1].group = ''
      delete j.unit.short
    })
    const e = (() => {
      try {
        loadKit('test', files)
      } catch (err) {
        return err as KitError
      }
      throw new Error('should have been refused')
    })()
    expect(e.problems).toHaveLength(3)
    expect(e.message).toContain('(and 2 more)')
    expect(e.problems.map(describeProblem)).toEqual([
      expect.stringMatching(/^kit\.json, unit\.short: /),
      expect.stringMatching(/^kit\.json, types\[0\]\.parts\[2\]\.kind: /),
      expect.stringMatching(/^kit\.json, types\[1\]\.group: /)
    ])
  })

  it('never writes "undefined" or "[object Object]" in a message', () => {
    const files = edited((j) => {
      j.id = {}
      j.unit = { name: [], short: null }
      j.types[0].parts[0].kind = undefined
      j.types[0].parts[1].example = { file: {}, heading: 3 }
      j.types[1].label = {}
    })
    for (const p of problemsOf(files)) {
      expect(describeProblem(p)).not.toMatch(/undefined|\[object Object\]/)
    }
  })

  it('refuses a type that has any problem, and so the whole kit', () => {
    const { kit, problems } = checkKit(edited((j) => delete j.types[1].parts[0].question))
    expect(kit).toBeNull()
    expect(problems).toHaveLength(1)
  })
})

import { describe, expect, it } from 'vitest'
import { TOOLS, TOOL_BY_NAME } from '@shared/agent/tools'
import { withKitTemplates } from '@shared/agent/kitDocs'
import { validateArgs, validateSchema } from '@shared/agent/validate'

const bad = (name: string, args: unknown): string | null => validateArgs(TOOL_BY_NAME.get(name)!, args)

/** One call that is fine, for every tool. */
const VALID: Record<string, unknown> = {
  get_context: {},
  list_documents: { recent: true },
  open_document: { path: 'C:\\Users\\Sam Smith\\Documents\\Guide.md' },
  get_outline: { doc: 'd_1' },
  read_document: { doc: 'guide.md', from: { label: '3-12' }, to: 'end', with_ids: true },
  find: { query: 'save often', regex: false, limit: 10 },
  preflight: {},
  render_page: { page: 2, scale: 1.5 },
  get_comments: { open_only: true },
  create_document: { path: 'new.md', template: 'memo', title: 'Memo', meta: { date: '18 October 2026' } },
  insert_markdown: { at: { label: '2-4' }, where: 'after', markdown: '0-0. A new paragraph.' },
  replace_blocks: { from: { id: 'b_8f2k1' }, to: { id: 'b_8f2k9' }, markdown: 'Text.' },
  replace_text: { find: 'a', replace: '', within: { heading: 'Section II - Setup' }, all: true },
  delete_blocks: { from: { quote: 'save often', occurrence: 2 } },
  move_blocks: { from: { label: '1-3' }, to: { label: '1-4' }, target: 'start', where: 'before' },
  set_meta: { fields: { title: 'New title', cover_logo: null } },
  insert_figure: { at: 'end', where: 'after', image_path: 'figs\\a.png', caption: 'A figure', width: 60 },
  insert_table: { at: { label: '1-1' }, where: 'after', rows: [['A', 'B'], ['1', '2']], widths: [14, 86], caption: 'T' },
  renumber: {},
  save: {},
  export_pdf: { out_path: 'out.pdf', style: 'guide', page: 'a4', pdfa: true },
  decide_changes: { doc: 'Briefing.docx', accept: false },
  add_comment: { at: { quote: 'save often' }, text: '@Sam check this' },
  reply: { thread: 't_1', text: 'Done.' },
  resolve_thread: { thread: 't_1' },
  suggest_edit: { at: { label: '3-12' }, kind: 'text', markdown: 'New words.', note: 'Clearer.' },
  pdf_info: { path: 'a.pdf' },
  pdf_text: { path: 'a.pdf', pages: '1-3,7' },
  pdf_render_page: { path: 'a.pdf', page: 1 },
  pdf_merge: { inputs: [{ path: 'a.pdf' }, { path: 'b.pdf', pages: '2-3' }], out_path: 'ab.pdf' },
  pdf_split: { path: 'a.pdf', ranges: ['1-3', '4-9'], out_dir: 'parts' },
  pdf_pages: {
    path: 'a.pdf',
    ops: [
      { op: 'rotate', pages: '5', degrees: 90 },
      { op: 'delete', pages: '2' },
      { op: 'move', pages: '7', before: 1 },
      { op: 'insert_blank', before: 3, size: 'a4' },
      { op: 'insert_from', before: 4, path: 'annex.pdf', pages: '1-2' }
    ]
  },
  pdf_fill_form: { path: 'form.pdf', values: { Name: 'Sam', Agree: true, Count: 3, Pick: ['a', 'b'] }, flatten: true },
  pdf_annotate: { path: 'a.pdf', items: [{ kind: 'highlight', page: 1, quote: 'text' }, { kind: 'note', rect: [0, 0, 10, 10], text: 'x' }, { kind: 'shape', shape: 'arrow', page: 1, from: [72, 500], to: [200, 450], width: 2 }, { kind: 'stamp', page: 1, rect: [300, 600, 500, 660], label: 'APPROVED' }] },
  pdf_mark_redactions: { path: 'a.pdf', items: [{ quote: 'Sam Smith', reason: 'Name' }] },
  pdf_to_document: { path: 'a.pdf', out_path: 'a.md' },
  pdf_to_word: { path: 'a.pdf', out_path: 'a.docx' },
  pdf_export_comments: { path: 'a.pdf', format: 'xfdf', out_path: 'a.xfdf' },
  pdf_import_comments: { path: 'a.pdf', from: 'review.xfdf', out_path: 'a (reviewed).pdf' }
}

describe('validateArgs: calls that are fine', () => {
  it('has a good call for every tool, and accepts each', () => {
    expect(Object.keys(VALID).sort()).toEqual(TOOLS.map((t) => t.name).sort())
    for (const t of TOOLS) expect(validateArgs(t, VALID[t.name]), t.name).toBeNull()
  })

  it('treats missing arguments as none', () => {
    expect(bad('get_context', undefined)).toBeNull()
    expect(bad('get_context', null)).toBeNull()
  })

  it('takes all six anchor forms wherever an anchor goes', () => {
    const forms = [{ label: '3-12' }, { label: 'Table 2-1' }, { heading: 'Section II' }, { quote: 'x' }, { quote: 'x', occurrence: 2 }, { id: 'b_1' }, 'start', 'end']
    for (const at of forms) expect(bad('add_comment', { at, text: 'hi' }), JSON.stringify(at)).toBeNull()
  })
})

describe('validateArgs: what is missing', () => {
  it('says what to give for a missing anchor', () => {
    expect(bad('insert_markdown', { where: 'after', markdown: 'x' })).toBe(
      'Argument "at" is missing; give an anchor such as {"label": "3-12"}.'
    )
    expect(bad('delete_blocks', {})).toBe('Argument "from" is missing; give an anchor such as {"label": "3-12"}.')
    expect(bad('move_blocks', { from: 'start', where: 'after' })).toBe(
      'Argument "target" is missing; give an anchor such as {"label": "3-12"}.'
    )
  })

  it('names any other missing argument', () => {
    expect(bad('find', {})).toBe('Argument "query" is missing.')
    expect(bad('open_document', { doc: 'x' })).toBe('Argument "doc" is not recognized; the accepted arguments are path.')
    expect(bad('open_document', {})).toBe('Argument "path" is missing.')
    expect(bad('render_page', { doc: 'x' })).toBe('Argument "page" is missing.')
    expect(bad('replace_text', { find: 'a' })).toBe('Argument "replace" is missing.')
  })

  it('accepts an empty string where text is wanted, such as replace_text deleting a word', () => {
    expect(bad('replace_text', { find: 'a', replace: '' })).toBeNull()
  })

  it('names the argument inside a list', () => {
    expect(bad('pdf_merge', { inputs: [{ path: 'a.pdf' }, {}] })).toBe('Argument "inputs[1].path" is missing.')
    expect(bad('pdf_mark_redactions', { path: 'a.pdf', items: [{ quote: 'x' }] })).toBe('Argument "items[0].reason" is missing.')
  })
})

describe('validateArgs: wrong values', () => {
  it('says what type an argument must be', () => {
    expect(bad('render_page', { page: 'three' })).toBe('Argument "page" must be a whole number, not text.')
    expect(bad('render_page', { page: 1.5 })).toBe('Argument "page" must be a whole number, not 1.5.')
    expect(bad('find', { query: 5 })).toBe('Argument "query" must be text, not 5.')
    expect(bad('find', { query: 'x', regex: 'yes' })).toBe('Argument "regex" must be true or false, not text.')
    expect(bad('list_documents', { recent: 1 })).toBe('Argument "recent" must be true or false, not 1.')
    expect(bad('pdf_split', { path: 'a.pdf', ranges: '1-3' })).toBe('Argument "ranges" must be a list, not text.')
    expect(bad('pdf_fill_form', { path: 'a.pdf', values: [] })).toBe('Argument "values" must be an object, not a list.')
    expect(bad('render_page', { page: 1, scale: '2' })).toBe('Argument "scale" must be a number, not text.')
  })

  it('names the item in a list or the key in a map', () => {
    expect(bad('pdf_split', { path: 'a.pdf', ranges: ['1-3', 4] })).toBe('Argument "ranges[1]" must be text, not 4.')
    expect(bad('insert_table', { at: 'end', where: 'after', rows: [['a'], 'b'] })).toBe(
      'Argument "rows[1]" must be a list, not text.'
    )
    expect(bad('create_document', { path: 'a.md', template: 'blank', title: 'T', meta: { date: 5 } })).toBe(
      'Argument "meta.date" must be text, not 5.'
    )
    expect(bad('set_meta', { fields: { title: 5 } })).toBe('Argument "fields.title" must be text or null, not 5.')
    expect(bad('pdf_fill_form', { path: 'a.pdf', values: { Name: { first: 'B' } } })).toBe(
      'Argument "values.Name" must be text, a number, a boolean or a list, not an object.'
    )
    expect(bad('pdf_fill_form', { path: 'a.pdf', values: { Pick: ['a', 2] } })).toBe(
      'Argument "values.Pick[1]" must be text, not 2.'
    )
  })

  it('lists the choices for an argument that takes one of a few words', () => {
    expect(bad('insert_markdown', { at: 'end', where: 'middle', markdown: 'x' })).toBe(
      'Argument "where" must be "before" or "after".'
    )
    expect(bad('suggest_edit', { at: 'end', kind: 'rewrite', markdown: 'x' })).toBe(
      'Argument "kind" must be "text", "insert", "replace" or "delete".'
    )
    expect(bad('create_document', { path: 'a.md', template: 'letter', title: 'T' })).toBeNull()
    // The host adds the built-in templates and the loaded kit types as the choices (kitDocs.ts).
    const withKits = withKitTemplates(TOOL_BY_NAME.get('create_document')!, [])
    expect(validateArgs(withKits, { path: 'a.md', template: 'letter', title: 'T' })).toContain(
      'Argument "template" must be "blank", "guide", "opord", "minutes", "memo", "sop" or "mod-readme".'
    )
    expect(bad('export_pdf', { page: 'legal' })).toBe('Argument "page" must be "letter" or "a4".')
  })

  it('checks the lowest and highest a number can be', () => {
    expect(bad('render_page', { page: 0 })).toBe('Argument "page" must be at least 1.')
    expect(bad('find', { query: 'x', limit: -3 })).toBe('Argument "limit" must be at least 1.')
    expect(bad('render_page', { page: 1, scale: 0 })).toBe('Argument "scale" must be at least 0.1.')
    expect(bad('insert_figure', { at: 'end', where: 'after', image_path: 'a.png', caption: 'c', width: 150 })).toBe(
      'Argument "width" must be at most 100.'
    )
    expect(bad('pdf_annotate', { path: 'a.pdf', items: [{ kind: 'note', page: 0 }] })).toBe('Argument "items[0].page" must be at least 1.')
  })

  it('wants at least one item in a list that needs some', () => {
    expect(bad('pdf_merge', { inputs: [] })).toBe('Argument "inputs" needs at least 1 item.')
    expect(bad('pdf_split', { path: 'a.pdf', ranges: [] })).toBe('Argument "ranges" needs at least 1 item.')
    expect(bad('pdf_annotate', { path: 'a.pdf', items: [{ kind: 'note', rect: [1, 2, 3] }] })).toBe(
      'Argument "items[0].rect" needs at least 4 items.'
    )
  })

  it('says to leave out an argument given as null', () => {
    expect(bad('read_document', { to: null })).toBe("Argument \"to\" is null; leave it out when you don't need it.")
    expect(bad('find', { query: null })).toBe("Argument \"query\" is null; leave it out when you don't need it.")
    expect(bad('set_meta', { fields: { cover_logo: null } })).toBeNull()
  })

  it('names an argument the tool does not have, and the ones it has', () => {
    expect(bad('insert_markdown', { at: 'end', where: 'after', markdown: 'x', text: 'y' })).toBe(
      'Argument "text" is not recognized; the accepted arguments are doc, at, where and markdown.'
    )
    expect(bad('get_context', { doc: 'x' })).toBe('Argument "doc" is not recognized here.')
    expect(bad('pdf_merge', { inputs: [{ path: 'a.pdf', page: 1 }] })).toBe(
      'Argument "inputs[0].page" is not recognized; the accepted fields are path and pages.'
    )
  })

  it('wants an object of named values', () => {
    expect(bad('get_context', 'x')).toBe('The arguments for get_context must be an object of named values.')
    expect(bad('get_context', [])).toBe('The arguments for get_context must be an object of named values.')
  })
})

describe('validateArgs: anchors', () => {
  it('names the field of the form the anchor is meant to be', () => {
    expect(bad('add_comment', { at: { label: 5 }, text: 'x' })).toBe('Argument "at.label" must be text, not 5.')
    expect(bad('add_comment', { at: { quote: 'x', occurrence: 0 }, text: 'x' })).toBe(
      'Argument "at.occurrence" must be at least 1.'
    )
    expect(bad('add_comment', { at: { id: '' , quote: 'x' }, text: 'x' })).toContain('Argument "at.')
    expect(bad('add_comment', { at: { heading: ['x'] }, text: 'x' })).toBe('Argument "at.heading" must be text, not a list.')
  })

  it('says what an anchor looks like when the value is not one', () => {
    const use =
      'use {"label": "3-12"}, {"heading": "Section II - Setup"}, {"quote": "exact text from the document", "occurrence": 2}, ' +
      '{"id": "b_8f2k1"}, "start" or "end".'
    expect(bad('add_comment', { at: '3-12', text: 'x' })).toBe(`Argument "at" is not an anchor; ${use}`)
    expect(bad('add_comment', { at: 'middle', text: 'x' })).toBe(`Argument "at" is not an anchor; ${use}`)
    expect(bad('add_comment', { at: {}, text: 'x' })).toBe(`Argument "at" is not an anchor; ${use}`)
    expect(bad('add_comment', { at: { line: 4 }, text: 'x' })).toBe(`Argument "at" is not an anchor; ${use}`)
    expect(bad('add_comment', { at: 7, text: 'x' })).toBe(`Argument "at" is not an anchor; ${use}`)
    expect(bad('read_document', { from: ['3-12'] })).toBe(`Argument "from" is not an anchor; ${use}`)
  })

  it('refuses an anchor that mixes two forms', () => {
    const why = bad('add_comment', { at: { label: '3-12', heading: 'x' }, text: 'x' })
    expect(why).toMatch(/^Argument "at\.(label|heading)" is not recognized/)
  })
})

describe('validateArgs: page edits', () => {
  const ops = (...list: unknown[]): unknown => ({ path: 'a.pdf', ops: list })

  it('says which part of the op is wrong', () => {
    expect(bad('pdf_pages', ops({ op: 'rotate', pages: '5' }))).toBe('Argument "ops[0].degrees" is missing.')
    expect(bad('pdf_pages', ops({ op: 'rotate', pages: '5', degrees: 45 }))).toBe('Argument "ops[0].degrees" must be 90, 180 or 270.')
    expect(bad('pdf_pages', ops({ op: 'delete', pages: '2' }, { op: 'move', pages: '3' }))).toBe('Argument "ops[1].before" is missing.')
    expect(bad('pdf_pages', ops({ op: 'insert_blank', before: 0 }))).toBe('Argument "ops[0].before" must be at least 1.')
    expect(bad('pdf_pages', ops({ op: 'insert_from', before: 2 }))).toBe('Argument "ops[0].path" is missing.')
    expect(bad('pdf_pages', ops({ op: 'delete', pages: '2', degrees: 90 }))).toBe(
      'Argument "ops[0].degrees" is not recognized; the accepted fields are op and pages.'
    )
  })

  it('lists the ops when the op is missing or unknown', () => {
    const list = '"rotate", "delete", "move", "insert_blank" or "insert_from"'
    expect(bad('pdf_pages', ops({ op: 'spin', pages: '1' }))).toBe(`Argument "ops[0].op" must be ${list}.`)
    expect(bad('pdf_pages', ops({ pages: '1' }))).toBe(`Argument "ops[0].op" is missing; it must be ${list}.`)
  })

  it('shows an example of each op when an op is not an object', () => {
    expect(bad('pdf_pages', ops('rotate 5'))).toBe(
      'Argument "ops[0]" is not a recognized form; use {"op": "rotate", "pages": "5", "degrees": 90}, ' +
        '{"op": "delete", "pages": "2"}, {"op": "move", "pages": "7", "before": 1}, {"op": "insert_blank", "before": 3} ' +
        'or {"op": "insert_from", "before": 4, "path": "annex.pdf", "pages": "1-2"}.'
    )
    expect(bad('pdf_pages', { path: 'a.pdf', ops: [] })).toBe('Argument "ops" needs at least 1 item.')
  })
})

describe('validateArgs: every message', () => {
  it('is one plain sentence that names the argument', () => {
    const calls: [string, unknown][] = [
      ['insert_markdown', {}],
      ['insert_markdown', { at: 3, where: 'after', markdown: 'x' }],
      ['render_page', { page: 'x' }],
      ['render_page', { page: -1 }],
      ['pdf_pages', { path: 'a.pdf', ops: [{ op: 'rotate' }] }],
      ['pdf_pages', { path: 'a.pdf', ops: [3] }],
      ['pdf_merge', { inputs: 'a.pdf' }],
      ['set_meta', { fields: 4 }],
      ['get_context', { x: 1 }],
      ['get_context', 4]
    ]
    for (const [name, args] of calls) {
      const why = bad(name, args)
      expect(why, name).not.toBeNull()
      expect(why, name).toMatch(/^(Argument "[^"]+"|The arguments for \w+) .*\.$/)
      expect(why, name).not.toContain('\n')
      expect(why, name).not.toMatch(/\bundefined\b|\[object|\bat Object\b/)
    }
  })
})

describe('validateSchema', () => {
  it('checks any value against a schema in the supported subset', () => {
    const schema = { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 2 }
    expect(validateSchema(schema, [1, 2], 'pages')).toBeNull()
    expect(validateSchema(schema, [1], 'pages')).toBe('Argument "pages" needs at least 2 items.')
    expect(validateSchema(schema, [1, 0], 'pages')).toBe('Argument "pages[1]" must be at least 1.')
    expect(validateSchema(schema, 'x', 'pages')).toBe('Argument "pages" must be a list, not text.')
  })

  it('takes a type given as a list, and a map whose values have a schema', () => {
    const schema = { type: 'object', additionalProperties: { type: ['string', 'null'] } }
    expect(validateSchema(schema, { a: 'x', b: null })).toBeNull()
    expect(validateSchema(schema, { a: 1 }, 'fields')).toBe('Argument "fields.a" must be text or null, not 1.')
  })

  it('wants exactly one form of a oneOf to fit', () => {
    const schema = { oneOf: [{ type: 'string' }, { type: 'string', enum: ['a'] }] }
    expect(validateSchema(schema, 'a', 'x')).toBe('Argument "x" fits more than one form; give only one.')
    expect(validateSchema(schema, 'b', 'x')).toBeNull()
  })
})

/**
 * The tools Press offers agents over MCP (docs/spec/agent-tools.md). The MCP server, the Agent panel's endpoint
 * runners and the command line share these definitions. Schemas are plain JSON Schema; validate.ts checks arguments
 * against the subset used here (type, properties, required, enum, items, oneOf, additionalProperties, minimum,
 * maximum, minItems).
 */
import { toolsFileOf } from './mcpProtocol'
import { TEMPLATES } from './templates'

/** The example kit's types, named in create_document's text as examples; the kits LeafWorks has loaded decide what is accepted. */
const KIT_EXAMPLES = ['example/tg', 'example/qg', 'example/sop', 'example/drill', 'example/mfr', 'example/opord', 'example/warno', 'example/storyboard']

export interface ToolDef {
  name: string
  title: string
  description: string // written for the model: what it does, when to use it, what it returns
  inputSchema: Record<string, unknown>
  group: 'read' | 'write' | 'review' | 'pdf-read' | 'pdf-write'
}

/** The MCP server's name in initialize, in agent-tools.json and in AI apps' configs. */
export const SERVER_NAME = 'leafworks'

/** Where the server listens first (ClipWorks 47811, RoadWorks 47821, VoxWorks 47831); a free port is the fallback. */
export const DEFAULT_PORT = 47841

/** The `instructions` string returned at initialize. */
export const INSTRUCTIONS =
  'LeafWorks edits TG Markdown documents (numbered-paragraph publications), Word documents (.docx) and PDFs on this PC. ' +
  'Start with get_context. ' +
  'The document tools take a .md or a .docx (doc: a path or an id). A Word document reads and writes as Markdown: ' +
  'headings, lists, quotes, tables and bold/italic; in Suggest mode your edits to it become Word tracked changes. ' +
  'Name places with anchors: {label:"3-12"}, {heading:"Section II - Setup"}, {quote:"exact text"} or {id}. ' +
  'Never type paragraph numbers yourself: start a new numbered paragraph with "0-0." and LeafWorks numbers it and fixes ' +
  'every reference. ' +
  "Write tools may come back as suggestions; that is the user's choice (the Agents switch), not an error. " +
  'PDF tools never change the input file: give out_path, or LeafWorks picks one beside the input. ' +
  'Call preflight before you say a document is done, and render_page to check how a page looks. ' +
  'Start a unit document with create_document and a <kit>/<type> template such as example/tg; fill the [question] placeholders it leaves, then run preflight.'

// Schema pieces

type Schema = Record<string, unknown>

const str = (description: string): Schema => ({ type: 'string', description })
const bool = (description: string): Schema => ({ type: 'boolean', description })
const int = (description: string): Schema => ({ type: 'integer', minimum: 1, description })
const oneOfStrings = (values: string[], description?: string): Schema => ({
  type: 'string',
  enum: values,
  ...(description ? { description } : {})
})

/** An object schema that takes only the properties it names. */
const object = (properties: Schema, required: string[] = [], extra: Schema = {}): Schema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
  ...extra
})

/** A key and value map, such as front-matter fields or form values. */
const map = (values: Schema, description: string): Schema => ({
  type: 'object',
  additionalProperties: values,
  description
})

const REL = "absolute or relative to the focused document's folder"
const DOC = str(`Which document: a .md or .docx path (${REL}) or a document id from get_context. Omit to use the focused document.`)
const PDF_PATH = str(`The PDF's path, ${REL}.`)
const OUT_PATH = str(
  'Where to write the new PDF. Default: "<name> (edited).pdf" beside the input, with a number added when that ' +
    'name is taken.'
)
const PAGES = str('Page numbers, such as "1-3,7".')
const WHERE = oneOfStrings(['before', 'after'], 'Put it before or after.')

/** A place in a document. validate.ts uses `title` and `examples` to say what a missing one looks like. */
const ANCHOR: Schema = {
  title: 'anchor',
  description:
    'A place in the document: a label (TG documents only), a heading, exact quoted text (add occurrence when it appears ' +
    'more than once), a block id (b_... in a TG document, w1, w2... in a Word document), or "start" or "end".',
  examples: [{ label: '3-12' }],
  oneOf: [
    object({ label: str('A paragraph, table, figure, chapter or section label, such as "3-12".') }, ['label'], {
      examples: [{ label: '3-12' }]
    }),
    object({ heading: str('The exact text of a heading or section band.') }, ['heading'], {
      examples: [{ heading: 'Section II - Setup' }]
    }),
    object({ quote: str('Exact text from the document.'), occurrence: int('Which match, counting from 1.') }, ['quote'], {
      examples: [{ quote: 'exact text from the document', occurrence: 2 }]
    }),
    object({ id: str('A block id from read_document with_ids, or from find. Word ids are positions (w3 is the third block): read again after an edit.') }, ['id'], {
      examples: [{ id: 'b_8f2k1' }]
    }),
    oneOfStrings(['start'], 'The start of the document.'),
    oneOfStrings(['end'], 'The end of the document.')
  ]
}
const anchor = (description: string): Schema => ({ ...ANCHOR, description })

/** A place on a PDF page: the text to find, or a rectangle. */
const RECT: Schema = {
  type: 'array',
  items: { type: 'number' },
  minItems: 4,
  description: 'An area on the page as [x0, y0, x1, y1] in PDF points, measured from the bottom-left corner of the page.'
}

/** The page edits of pdf_pages (and of ops.json on the command line). */
const PAGE_OPS: Schema = {
  type: 'array',
  minItems: 1,
  description:
    'Edits applied in order; page numbers refer to the document as it is at that op. `before` is a page number: ' +
    'the change goes in front of that page, and one past the last page means the end.',
  items: {
    oneOf: [
      object(
        {
          op: oneOfStrings(['rotate']),
          pages: PAGES,
          degrees: { type: 'integer', enum: [90, 180, 270], description: 'Turn clockwise by this much.' }
        },
        ['op', 'pages', 'degrees'],
        { examples: [{ op: 'rotate', pages: '5', degrees: 90 }] }
      ),
      object({ op: oneOfStrings(['delete']), pages: PAGES }, ['op', 'pages'], {
        examples: [{ op: 'delete', pages: '2' }]
      }),
      object(
        { op: oneOfStrings(['move']), pages: PAGES, before: int('Put them in front of this page.') },
        ['op', 'pages', 'before'],
        { examples: [{ op: 'move', pages: '7', before: 1 }] }
      ),
      object(
        {
          op: oneOfStrings(['insert_blank']),
          before: int('Insert in front of this page.'),
          size: oneOfStrings(['letter', 'a4'], 'Default: the size of the page before it.')
        },
        ['op', 'before'],
        { examples: [{ op: 'insert_blank', before: 3 }] }
      ),
      object(
        {
          op: oneOfStrings(['insert_from']),
          before: int('Insert in front of this page.'),
          path: PDF_PATH,
          pages: str('Which pages of that PDF, such as "1-3,7". Default: all of them.')
        },
        ['op', 'before', 'path'],
        { examples: [{ op: 'insert_from', before: 4, path: 'annex.pdf', pages: '1-2' }] }
      )
    ]
  }
}

/** What most tools take: a document (optional) and some more. */
const withDoc = (properties: Schema = {}, required: string[] = []): Schema =>
  object({ doc: DOC, ...properties }, required)

export const TOOLS: ToolDef[] = [
  // Read: always run
  {
    name: 'get_context',
    title: 'Get context',
    description:
      'What the user has open: TG documents, Word documents and PDFs (id, kind tg/word/pdf, path, name, dirty), the one in ' +
      'front and its selection, ' +
      'the Agents mode, the styles and templates, the writing-kit types you can start from (kitTemplates: template ' +
      'id, label, parts with their questions, example names), and the command-line path. Call this first.',
    inputSchema: object({}),
    group: 'read'
  },
  {
    name: 'list_documents',
    title: 'List documents',
    description:
      'The open documents and PDFs, and the recent ones too when recent is true. Use it to find a path or id to give ' +
      'the other tools.',
    inputSchema: object({ recent: bool('Also list recently opened files.') }),
    group: 'read'
  },
  {
    name: 'open_document',
    title: 'Open a document',
    description:
      'Opens a .md, .docx or .pdf file in LeafWorks and returns its id. You only need it to show the user a file: ' +
      "the other tools also work on files that aren't open.",
    inputSchema: object({ path: str(`The file to open, ${REL}.`) }, ['path']),
    group: 'read'
  },
  {
    name: 'get_outline',
    title: 'Get the outline',
    description:
      'The shape of a document: parts, sections, labeled paragraphs (label, lead-in title, word count), tables and ' +
      'figures (number, caption), and preflight counts per part. Read it before editing to learn the labels; for a Word ' +
      'document it gives the headings with ids and levels and the counts of blocks, words, tables, pictures, comments and tracked changes.',
    inputSchema: withDoc(),
    group: 'read'
  },
  {
    name: 'read_document',
    title: 'Read a document',
    description:
      'The TG Markdown of the whole document, or of the range from..to, and with with_ids each block after ' +
      '<!-- id: b_... --> (for reading only, never written to the file). A Word document reads as Markdown: ' +
      '# headings, - and 1. lists (two spaces a level), > quotes, | tables |, **bold**, *italic*, ~~strike~~, <u>underline</u>, ' +
      '[links](https://...), <!-- style: Name --> before a paragraph in another style, <!-- page break -->, and ' +
      '{++inserted++} and {--deleted--} for tracked changes, and an HTML comment for what Markdown cannot show (pictures, footnotes, fields).',
    inputSchema: withDoc({
      from: anchor('Where the range starts. Default: the start.'),
      to: anchor('Where the range ends. Default: the end.'),
      with_ids: bool('Put each block id before the block.')
    }),
    group: 'read'
  },
  {
    name: 'find',
    title: 'Find text',
    description:
      'Finds text in a document and returns matches as {id, label, snippet}. Use it to locate a place before you ' +
      'write an anchor.',
    inputSchema: withDoc(
      {
        query: str('The text to find, or a regular expression when regex is true.'),
        regex: bool('Treat query as a regular expression.'),
        limit: int('Stop after this many matches.')
      },
      ['query']
    ),
    group: 'read'
  },
  {
    name: 'preflight',
    title: 'Run the checks',
    description:
      'Runs the document checks and returns {errors, warnings, issues: [{code, severity, message, at: {id, label}, ' +
      'fix?}]}. Call it before you say a TG document is done (TG documents only).',
    inputSchema: withDoc(),
    group: 'read'
  },
  {
    name: 'render_page',
    title: 'Render a page',
    description:
      'A PNG image of one page of the paged result (a TG or Word document), with {pages: total}. Use it to check how a ' +
      'page looks; the long side is at most 1600 px.',
    inputSchema: withDoc(
      {
        page: int('The page number, counting from 1.'),
        scale: { type: 'number', minimum: 0.1, description: 'Zoom; 1 is full size (default 1).' }
      },
      ['page']
    ),
    group: 'read'
  },
  {
    name: 'get_comments',
    title: 'Get comments',
    description:
      'The comment threads and suggestions, with their anchors resolved to labels. Pass open_only to leave out the ' +
      'resolved ones; a Word document gives its comment threads (thread, author, text, the words they are on, replies) and ' +
      'its tracked changes.',
    inputSchema: withDoc({ open_only: bool('Only threads that are not resolved.') }),
    group: 'read'
  },

  // Write: apply in Edit mode and become suggestions in Suggest mode. gate.ts has the three exceptions (create_document,
  // export_pdf and save).
  {
    name: 'create_document',
    title: 'Create a document',
    description:
      'Makes a new .docx Word document (template "blank", the title as its Title paragraph, the body as markdown) or a new .md document, with a title and optional front-matter fields, from a template (' +
      `${TEMPLATES.join(', ')}) or from a writing-kit type written <kit>/<type> (${KIT_EXAMPLES.join(', ')} are the ` +
      'example kit\'s; get_context lists every kit type with its parts and examples): for a kit type, answers gives the ' +
      'text of its parts, and a required part you leave out becomes a [question] placeholder to fill in before ' +
      'preflight, or example copies one of its finished examples instead. It refuses to overwrite a file that ' +
      'exists and returns {ok, path, unanswered}, the number of placeholders left.',
    inputSchema: object(
      {
        path: str(`Where to create it: a .md or .docx path, ${REL}.`),
        // The kit types come from the kits Press has loaded, so the host checks this against them (kitDocs.ts).
        template: str(`The template: ${TEMPLATES.join(', ')}, or a kit type such as ${KIT_EXAMPLES[0]}.`),
        title: str("The document's title."),
        meta: map({ type: 'string' }, 'More front-matter keys and values, such as date or author.'),
        answers: map(
          {
            title: 'answer',
            description: 'The answer to one part.',
            oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }]
          },
          'Kit types only: the answers by part id, from get_context. Text, or a list of paragraphs for a paragraphs part (leave the numbers out; LeafWorks numbers them). Do not combine with example.'
        ),
        example: str("Kit types only: the name of one of the type's finished examples, as get_context lists it. The copy keeps the example's own title (set meta.title to change it). Do not combine with answers."),
        markdown: str('Word documents only: the body, as the Markdown read_document gives.')
      },
      ['path', 'template', 'title']
    ),
    group: 'write'
  },
  {
    name: 'insert_markdown',
    title: 'Insert Markdown',
    description:
      'Inserts TG Markdown blocks (in a Word document, the Markdown read_document gives) before or after an anchor and ' +
      'renumbers. Start each new numbered paragraph with "0-0."; it returns the new ids, labels and label map.',
    inputSchema: withDoc(
      { at: anchor('The block to insert next to.'), where: WHERE, markdown: str('The TG Markdown to insert.') },
      ['at', 'where', 'markdown']
    ),
    group: 'write'
  },
  {
    name: 'replace_blocks',
    title: 'Replace blocks',
    description:
      'Replaces one block, or the range from..to, with TG Markdown (in a Word document, Markdown, and the new blocks have ' +
      'only what it says: no fonts or colours), then renumbers. Use replace_text for a small change inside a paragraph, ' +
      'and for a Word paragraph with a picture or footnote in it, since replace_text keeps them.',
    inputSchema: withDoc(
      {
        from: anchor('The first block to replace.'),
        to: anchor('The last block to replace. Default: only the first.'),
        markdown: str('The TG Markdown that takes its place.')
      },
      ['from', 'markdown']
    ),
    group: 'write'
  },
  {
    name: 'replace_text',
    title: 'Replace text',
    description:
      'Replaces exact text, keeping the words around it and (in a Word document) their formatting. It is an error if ' +
      'there is no match, or more than one match and all is not true.',
    inputSchema: withDoc(
      {
        find: str('The exact text to replace.'),
        replace: str('The text to put there.'),
        within: anchor('Only look inside this block. Default: the whole document.'),
        all: bool('Replace every match.')
      },
      ['find', 'replace']
    ),
    group: 'write'
  },
  {
    name: 'delete_blocks',
    title: 'Delete blocks',
    description:
      'Deletes one block, or the range from..to, and renumbers. A reference to a deleted paragraph becomes a ' +
      'preflight error, so run preflight afterwards.',
    inputSchema: withDoc(
      { from: anchor('The first block to delete.'), to: anchor('The last block to delete. Default: only the first.') },
      ['from']
    ),
    group: 'write'
  },
  {
    name: 'move_blocks',
    title: 'Move blocks',
    description:
      'Moves one block, or the range from..to, before or after the target and renumbers. References follow the ' +
      'paragraphs they point to.',
    inputSchema: withDoc(
      {
        from: anchor('The first block to move.'),
        to: anchor('The last block to move. Default: only the first.'),
        target: anchor('The block to move them next to.'),
        where: WHERE
      },
      ['from', 'target', 'where']
    ),
    group: 'write'
  },
  {
    name: 'set_meta',
    title: 'Set front matter',
    description: 'Sets the front-matter keys of a TG document, such as title, date or style. A value of null removes the key.',
    inputSchema: withDoc({ fields: map({ type: ['string', 'null'] }, 'Keys and values; null removes a key.') }, ['fields']),
    group: 'write'
  },
  {
    name: 'insert_figure',
    title: 'Insert a figure',
    description:
      'Inserts a captioned figure before or after an anchor. In a TG document an image outside its folder is copied into ' +
      'its figures/ folder; in a Word document the picture (PNG, JPEG, GIF or BMP) goes inside the .docx.',
    inputSchema: withDoc(
      {
        at: anchor('The block to insert next to.'),
        where: WHERE,
        image_path: str(`The image file, ${REL}.`),
        caption: str('The caption.'),
        width: {
          type: 'number',
          minimum: 1,
          maximum: 100,
          description: 'Width as a percentage of the text width (default 100).'
        }
      },
      ['at', 'where', 'image_path', 'caption']
    ),
    group: 'write'
  },
  {
    name: 'insert_table',
    title: 'Insert a table',
    description:
      'Inserts a table before or after an anchor. The first row is the header, and widths are relative column ' +
      'widths, one for each column.',
    inputSchema: withDoc(
      {
        at: anchor('The block to insert next to.'),
        where: WHERE,
        rows: {
          type: 'array',
          minItems: 1,
          items: { type: 'array', items: { type: 'string' } },
          description: 'The rows, each a list of cell texts; every row has as many cells as the header.'
        },
        widths: {
          type: 'array',
          items: { type: 'number', minimum: 1 },
          description: 'Relative column widths, such as [14, 12, 74].'
        },
        caption: str('The table caption.')
      },
      ['at', 'where', 'rows']
    ),
    group: 'write'
  },
  {
    name: 'renumber',
    title: 'Renumber',
    description:
      'Recomputes the labels, numerals, captions and references of a TG document, and returns the map from old labels to ' +
      'new. The other write tools already renumber, so you rarely need it.',
    inputSchema: withDoc(),
    group: 'write'
  },
  {
    name: 'save',
    title: 'Save',
    description: 'Saves the document to its file. In Suggest mode the user decides when to save, so it is refused there.',
    inputSchema: withDoc(),
    group: 'write'
  },
  {
    name: 'export_pdf',
    title: 'Export a PDF',
    description:
      'Builds the PDF of a TG or Word document and returns {path, pages, preflight}. It writes a new file and never ' +
      'changes the document.',
    inputSchema: withDoc({
      out_path: str('Where to write the PDF. Default: beside the document.'),
      pdfa: bool('Write PDF/A-2u, the archive standard.'),
      style: str("A style id such as guide. Default: the document's own style."),
      page: oneOfStrings(['letter', 'a4'], "The paper size. Default: the style's.")
    }),
    group: 'write'
  },
  {
    name: 'decide_changes',
    title: 'Accept or reject tracked changes',
    description:
      "Accepts or rejects every tracked change in a Word document, as Word's Accept All and Reject All do. Edit mode " +
      'only: in Suggest mode the user decides.',
    inputSchema: withDoc({ accept: bool('true accepts them all, false rejects them all.') }, ['accept']),
    group: 'write'
  },

  // Review: run unless Agents is Off
  {
    name: 'add_comment',
    title: 'Add a comment',
    description: 'Starts a comment thread at an anchor; a quote anchor is best. @names in the text notify people.',
    inputSchema: withDoc(
      { at: anchor('What the comment is about; a quote anchor is best.'), text: str('The comment.') },
      ['at', 'text']
    ),
    group: 'review'
  },
  {
    name: 'reply',
    title: 'Reply to a thread',
    description: 'Adds a reply to a comment thread.',
    inputSchema: withDoc({ thread: str('The thread id from get_comments.'), text: str('The reply.') }, ['thread', 'text']),
    group: 'review'
  },
  {
    name: 'resolve_thread',
    title: 'Resolve a thread',
    description: 'Marks a comment thread resolved.',
    inputSchema: withDoc({ thread: str('The thread id from get_comments.') }, ['thread']),
    group: 'review'
  },
  {
    name: 'suggest_edit',
    title: 'Suggest an edit',
    description:
      'Proposes a change for the user to accept or reject, in any mode except Off (in a Word document, a tracked change by ' +
      'you, with note as a comment on it). The document stays as it is until the user accepts.',
    inputSchema: withDoc(
      {
        at: anchor('What the suggestion is about.'),
        kind: oneOfStrings(
          ['text', 'insert', 'replace', 'delete'],
          'text changes words inside the anchored text; insert adds blocks; replace swaps blocks; delete removes them.'
        ),
        markdown: str('The new text or blocks, as TG Markdown. Empty for delete.'),
        note: str('Why you suggest it.')
      },
      ['at', 'kind', 'markdown']
    ),
    group: 'review'
  },

  // PDF: pdf-read tools always run; pdf-write tools only create new files
  {
    name: 'pdf_info',
    title: 'PDF info',
    description:
      'Pages and page sizes, title and metadata, whether it is encrypted, which pages have a text layer, the form ' +
      'fields (name, type, value, options) and the annotation count. Use it before the other pdf tools.',
    inputSchema: object({ path: PDF_PATH }, ['path']),
    group: 'pdf-read'
  },
  {
    name: 'pdf_text',
    title: 'PDF text',
    description:
      'The text of each page, or of the pages in pages such as "1-3,7". A page with no text layer comes back empty.',
    inputSchema: object({ path: PDF_PATH, pages: str('Which pages, such as "1-3,7". Default: all.') }, ['path']),
    group: 'pdf-read'
  },
  {
    name: 'pdf_render_page',
    title: 'Render a PDF page',
    description: 'A PNG image of one PDF page, so you can look at it. The long side is at most 1600 px.',
    inputSchema: object(
      {
        path: PDF_PATH,
        page: int('The page number, counting from 1.'),
        scale: { type: 'number', minimum: 0.1, description: 'Zoom; 1 is full size (default 1).' }
      },
      ['path', 'page']
    ),
    group: 'pdf-read'
  },
  {
    name: 'pdf_merge',
    title: 'Merge PDFs',
    description: 'Joins PDFs, or chosen pages of them, in the order given into a new file. The inputs are never changed.',
    inputSchema: object(
      {
        inputs: {
          type: 'array',
          minItems: 1,
          items: object({ path: PDF_PATH, pages: str('Which pages to take, such as "1-3,7". Default: all.') }, ['path']),
          description: 'The PDFs to join, in order.'
        },
        out_path: OUT_PATH
      },
      ['inputs']
    ),
    group: 'pdf-write'
  },
  {
    name: 'pdf_split',
    title: 'Split a PDF',
    description:
      'Splits a PDF into one new file per range, such as ["1-3","4-9"], and returns their paths. The input is never ' +
      'changed.',
    inputSchema: object(
      {
        path: PDF_PATH,
        ranges: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
          description: 'One page range for each new file, such as ["1-3","4-9"].'
        },
        out_dir: str('The folder for the new files. Default: beside the input.')
      },
      ['path', 'ranges']
    ),
    group: 'pdf-write'
  },
  {
    name: 'pdf_pages',
    title: 'Edit PDF pages',
    description:
      'Rotates, deletes, moves or inserts pages, applying the ops in order, and writes a new file. The input is never ' +
      'changed.',
    inputSchema: object({ path: PDF_PATH, ops: PAGE_OPS, out_path: OUT_PATH }, ['path', 'ops']),
    group: 'pdf-write'
  },
  {
    name: 'pdf_fill_form',
    title: 'Fill a PDF form',
    description:
      'Fills form fields from values {field: value} and writes a new file. An unknown field name is an error that ' +
      'lists the real ones.',
    inputSchema: object(
      {
        path: PDF_PATH,
        values: map(
          { type: ['string', 'number', 'boolean', 'array'], items: { type: 'string' } },
          'Field names and values: text, true or false for a check box, or a list of choices.'
        ),
        flatten: bool('Turn the fields into plain page content so they can no longer be edited.'),
        out_path: OUT_PATH
      },
      ['path', 'values']
    ),
    group: 'pdf-write'
  },
  {
    name: 'pdf_annotate',
    title: 'Annotate a PDF',
    description:
      'Adds standard PDF annotations, authored as you, that any reader shows: highlight, underline, strike-through, a ' +
      'note, free text, a stamp of words, or a shape (rectangle, oval, cloud, line, arrow). Name the place with a quote ' +
      'from the page or a rect; a line or arrow goes from one point to another.',
    inputSchema: object(
      {
        path: PDF_PATH,
        items: {
          type: 'array',
          minItems: 1,
          items: object(
            {
              kind: oneOfStrings(['highlight', 'underline', 'strike', 'note', 'free_text', 'stamp', 'shape']),
              page: int('The page number. Default: the first page where the quote is found.'),
              quote: str('Exact text on the page to annotate.'),
              rect: RECT,
              text: str('The words of a note or free text, or a comment on a mark or shape.'),
              label: str('A stamp\'s words, such as "APPROVED".'),
              shape: oneOfStrings(['square', 'circle', 'cloud', 'line', 'arrow'], 'Which shape: a box shape takes rect; a line or arrow takes from and to (the arrow points at to).'),
              from: { type: 'array', items: { type: 'number' }, minItems: 2, description: 'A line or arrow\'s start as [x, y] in PDF points.' },
              to: { type: 'array', items: { type: 'number' }, minItems: 2, description: 'A line or arrow\'s end as [x, y] in PDF points.' },
              width: { type: 'number', minimum: 0.25, maximum: 40, description: 'A shape\'s line width in points (default 2).' },
              color: str('A color such as "#ffd400".')
            },
            ['kind']
          ),
          description: 'The annotations to add.'
        },
        out_path: OUT_PATH
      },
      ['path', 'items']
    ),
    group: 'pdf-write'
  },
  {
    name: 'pdf_mark_redactions',
    title: 'Mark redactions',
    description:
      'Marks text or areas for redaction with Redact annotations. It only marks: a person applies them in the PDF ' +
      'page, and agents cannot.',
    inputSchema: object(
      {
        path: PDF_PATH,
        items: {
          type: 'array',
          minItems: 1,
          items: object(
            {
              page: int('The page number. Default: the first page where the quote is found.'),
              quote: str('Exact text on the page to mark.'),
              rect: RECT,
              reason: str('Why it is redacted.')
            },
            ['reason']
          ),
          description: 'The places to mark.'
        },
        out_path: OUT_PATH
      },
      ['path', 'items']
    ),
    group: 'pdf-write'
  },
  {
    name: 'pdf_to_document',
    title: 'PDF to document',
    description:
      'Converts a PDF into a TG draft at out_path. Larger, bold or capitalized lines become parts, bands and ' +
      'subheads, lines that start with a label become numbered paragraphs, and tables stay as paragraphs with a ' +
      '<!-- check: table --> comment.',
    inputSchema: object(
      { path: PDF_PATH, out_path: str('Where to write the draft: a new .md file.') },
      ['path', 'out_path']
    ),
    group: 'pdf-write'
  },
  {
    name: 'pdf_to_word',
    title: 'PDF to Word',
    description:
      'Converts a PDF into a Word document at out_path: larger or bold lines become headings, list lines become lists, ' +
      'columns become tabs, and pictures are cut from the pages. A scanned PDF with no text layer has nothing to convert.',
    inputSchema: object({ path: PDF_PATH, out_path: str('Where to write the Word document: a new .docx file.') }, ['path', 'out_path']),
    group: 'pdf-write'
  },
  {
    name: 'pdf_export_comments',
    title: 'Export PDF comments',
    description:
      "Writes a PDF's comments (notes, highlights, shapes, replies) as an XFDF or FDF file, which Acrobat and other " +
      'readers import, or as a summary PDF that lists them page by page. The PDF is never changed.',
    inputSchema: object(
      {
        path: PDF_PATH,
        format: oneOfStrings(['xfdf', 'fdf', 'summary'], 'xfdf (default), fdf, or summary (a new PDF).'),
        out_path: str('Where to write it: a new .xfdf or .fdf file (required for those), or a .pdf for summary (default: beside the input).')
      },
      ['path']
    ),
    group: 'pdf-write'
  },
  {
    name: 'pdf_import_comments',
    title: 'Import PDF comments',
    description:
      'Adds the comments in an XFDF or FDF file to a copy of the PDF, skipping ones it already has (by name), and returns ' +
      '{path, added, skipped}. The input PDF is never changed.',
    inputSchema: object({ path: PDF_PATH, from: str(`The .xfdf or .fdf file, ${REL}.`), out_path: OUT_PATH }, ['path', 'from']),
    group: 'pdf-write'
  }
]

export const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]))

/** One entry of the tools list in agent-tools.json: the tools/list answer for a tool. */
export interface ToolFileEntry {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean }
}

/** The content of agent-tools.json and of the shipped resources/mcp/agent-tools.default.json. */
export interface ToolFile {
  version: string
  name: string
  instructions: string
  tools: ToolFileEntry[]
}

/**
 * The tool list BaseWorks' connector answers `initialize` and `tools/list` from while Press is closed: the same
 * content the running server gives for this version (`tools` is the exact tools/list result).
 */
export function toolFile(version: string): ToolFile {
  return toolsFileOf({ name: SERVER_NAME, version }, INSTRUCTIONS, TOOLS) as ToolFile
}

/**
 * A new, empty Word document: the smallest package Word, LibreOffice and LeafWorks all open, written from the published
 * standard with LeafWorks' own default look (Arial 11 pt, plain bold headings, US Letter, one-inch margins). Lists are
 * added to it on first use (docx.ts, ensureList). The Word templates (letter, memo, report, essay) are built from the
 * same parts, with the styles, header or footer each one needs.
 */
import { strToU8, zipSync } from 'fflate'
import { longDate } from '@shared/templates'
import { NS } from './docx'

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

const contentTypes =
  `${XML}<Types xmlns="${NS.ct}">` +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  `<Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/>` +
  `<Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/>` +
  `<Override PartName="/word/settings.xml" ContentType="${CT}.settings+xml"/>` +
  '</Types>'

const rootRels = `${XML}<Relationships xmlns="${NS.rel}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`

const docRels =
  `${XML}<Relationships xmlns="${NS.rel}">` +
  `<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>` +
  `<Relationship Id="rId2" Type="${REL}/settings" Target="settings.xml"/>` +
  '</Relationships>'

const document =
  `${XML}<w:document xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="${NS.wp}" xmlns:a="${NS.a}" xmlns:pic="${NS.pic}"><w:body><w:p/>` +
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
  '<w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr></w:body></w:document>'

const para = (id: string, name: string, priority: number, pPr: string, rPr: string, extra = ''): string =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>` +
  `<w:uiPriority w:val="${priority}"/>${extra}<w:qFormat/><w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`

const border = (side: string): string => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`

/** The document defaults: the font and size of every run, and the spacing of every paragraph. */
const defaults = (font: string, size: number, spacing: string): string =>
  `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:eastAsia="${font}" w:hAnsi="${font}" w:cs="${font}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/><w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>` +
  `<w:pPrDefault><w:pPr>${spacing}</w:pPr></w:pPrDefault></w:docDefaults>`

const LEAF_DEFAULTS = defaults('Arial', 22, '<w:spacing w:after="160" w:line="259" w:lineRule="auto"/>')
const LEAF_TITLE = para('Title', 'Title', 10, '<w:spacing w:after="80" w:line="240" w:lineRule="auto"/><w:contextualSpacing/>', '<w:b/><w:sz w:val="52"/><w:szCs w:val="52"/>')

/** The styles part: LeafWorks' own set, with a template's defaults, its Title and the styles it adds. */
const stylesXml = (docDefaults = LEAF_DEFAULTS, title = LEAF_TITLE, extra = ''): string =>
  `${XML}<w:styles xmlns:w="${NS.w}">` +
  docDefaults +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  title +
  para('Subtitle', 'Subtitle', 11, '<w:spacing w:after="240"/>', '<w:color w:val="595959"/><w:sz w:val="28"/><w:szCs w:val="28"/>') +
  para('Heading1', 'heading 1', 9, '<w:keepNext/><w:keepLines/><w:spacing w:before="360" w:after="80"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/>') +
  para('Heading2', 'heading 2', 9, '<w:keepNext/><w:keepLines/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/>', '<w:b/><w:sz w:val="28"/><w:szCs w:val="28"/>', '<w:unhideWhenUsed/>') +
  para('Heading3', 'heading 3', 9, '<w:keepNext/><w:keepLines/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/>', '<w:b/><w:sz w:val="24"/><w:szCs w:val="24"/>', '<w:unhideWhenUsed/>') +
  para('Quote', 'Quote', 29, '<w:spacing w:before="160"/><w:ind w:left="864" w:right="864"/>', '<w:i/><w:color w:val="404040"/>') +
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>' +
  '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
  '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/>' +
  '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
  '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
  `<w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders></w:tblPr></w:style>` +
  extra +
  '</w:styles>'

const styles = stylesXml()

const settings =
  `${XML}<w:settings xmlns:w="${NS.w}"><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/>` +
  '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>'

/** The bytes of a new, empty .docx. */
export function blankDocx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rootRels),
    'word/_rels/document.xml.rels': strToU8(docRels),
    'word/document.xml': strToU8(document),
    'word/styles.xml': strToU8(styles),
    'word/settings.xml': strToU8(settings)
  })
}

// ---------------------------------------------------------------- templates

export type WordTemplateId = 'letter' | 'memo' | 'report' | 'essay'

export interface WordTemplate {
  id: WordTemplateId
  name: string
  /** One line for the Library card. */
  description: string
}

/** The Word templates Library › Templates offers, in the order it shows them. */
export const WORD_TEMPLATES: readonly WordTemplate[] = [
  { id: 'letter', name: 'Letter', description: 'A business letter in block form: addresses, date, greeting and signature.' },
  { id: 'memo', name: 'Memo', description: 'A memo with To, From, Date and Subject lines over a rule.' },
  { id: 'report', name: 'Report', description: 'A report with a title, three heading levels, captions and page numbers.' },
  { id: 'essay', name: 'Essay', description: 'An MLA essay: Times New Roman 12 pt, double spaced, with Works Cited.' }
]

const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A paragraph in a style (none for Normal), with direct properties after the style; a tab in the text is a w:tab. */
const p = (style: string, text = '', direct = ''): string => {
  const pPr = style || direct ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${direct}</w:pPr>` : ''
  const runs = text
    .split('\t')
    .map((t) => (t ? `<w:r><w:t xml:space="preserve">${escapeXml(t)}</w:t></w:r>` : ''))
    .join('<w:r><w:tab/></w:r>')
  return `<w:p>${pPr}${runs}</w:p>`
}

/** A PAGE field, as Word writes a simple one (its saved result is worked out again when the page is drawn). */
const PAGE = '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>'

/**
 * A built-in style a template adds to LeafWorks' set (id and name as Word has them, so Word lists it as its own). The
 * quick ones are in the Word bar's style list; `next` is the style Enter gives the next paragraph (Normal by default).
 */
const style = (id: string, name: string, priority: number, pPr: string, o: { rPr?: string; next?: string; quick?: boolean } = {}): string =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="${o.next ?? 'Normal'}"/><w:uiPriority w:val="${priority}"/><w:unhideWhenUsed/>` +
  `${o.quick === false ? '' : '<w:qFormat/>'}<w:pPr>${pPr}</w:pPr>${o.rPr ? `<w:rPr>${o.rPr}</w:rPr>` : ''}</w:style>`
const HEADER_FOOTER = '<w:tabs><w:tab w:val="center" w:pos="4680"/><w:tab w:val="right" w:pos="9360"/></w:tabs><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/>'
const HEADER = style('Header', 'header', 99, HEADER_FOOTER, { quick: false })
const FOOTER = style('Footer', 'footer', 99, HEADER_FOOTER, { quick: false })
const NO_SPACING = style('NoSpacing', 'No Spacing', 1, '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/>', { next: 'NoSpacing' })

interface Parts {
  styles: string
  body: string
  /** The header and footer of every page, when the template has them (paragraphs). */
  header?: string
  footer?: string
}

function letter(author: string, date: string): Parts {
  return {
    styles: stylesXml(
      LEAF_DEFAULTS,
      LEAF_TITLE,
      NO_SPACING +
        style('Date', 'Date', 99, '<w:spacing w:before="240" w:after="240"/>') +
        style('Salutation', 'Salutation', 99, '<w:spacing w:before="240"/>') +
        style('Closing', 'Closing', 99, '<w:keepNext/><w:spacing w:before="240" w:after="720"/>') +
        style('Signature', 'Signature', 99, '<w:spacing w:after="0"/>')
    ),
    body:
      p('NoSpacing', author) +
      p('NoSpacing', '[Street address]') +
      p('NoSpacing', '[City, State ZIP]') +
      p('NoSpacing', '[Email or phone]') +
      p('Date', date) +
      p('NoSpacing', '[Recipient name]') +
      p('NoSpacing', '[Title]') +
      p('NoSpacing', '[Company]') +
      p('NoSpacing', '[Street address]') +
      p('NoSpacing', '[City, State ZIP]') +
      p('Salutation', 'Dear [Recipient name]:') +
      p('', '[Say why you are writing in the first paragraph.]') +
      p('', '[Give the details in the paragraphs after it, and close with what you would like to happen next.]') +
      p('Closing', 'Sincerely,') +
      p('Signature', author)
  }
}

function memo(author: string, date: string): Parts {
  return {
    styles: stylesXml(LEAF_DEFAULTS, LEAF_TITLE, style('MessageHeader', 'Message Header', 99, '<w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs><w:spacing w:after="120"/><w:ind w:left="1440" w:hanging="1440"/>')),
    body:
      p('Title', 'Memo') +
      p('MessageHeader', 'To:\t[Names]') +
      p('MessageHeader', `From:\t${author}`) +
      p('MessageHeader', `Date:\t${date}`) +
      p('MessageHeader', 'Subject:\t[Subject]') +
      // The rule under the header lines: an empty paragraph with a bottom border.
      p('', '', '<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="1" w:color="auto"/></w:pBdr><w:spacing w:after="240"/>') +
      p('', '[Start with what the reader needs to know or do.]') +
      p('', '[Give the background and the details after it.]')
  }
}

function report(author: string, date: string): Parts {
  return {
    styles: stylesXml(LEAF_DEFAULTS, LEAF_TITLE, style('Caption', 'caption', 35, '<w:spacing w:after="200" w:line="240" w:lineRule="auto"/>', { rPr: '<w:i/><w:color w:val="404040"/><w:sz w:val="18"/><w:szCs w:val="18"/>' }) + FOOTER),
    body:
      p('Title', '[Report title]') +
      p('Subtitle', '[Subtitle]') +
      p('', `${author}, ${date}`) +
      p('Heading1', 'Summary') +
      p('', '[Say in a few sentences what the report found and what it recommends.]') +
      p('Heading1', '[Section heading]') +
      p('', '[Write the section here.]') +
      p('Heading2', '[Subsection heading]') +
      p('', '[Write the subsection here.]') +
      p('Heading3', '[Smaller heading]') +
      p('', '[Write the details here.]') +
      p('Caption', 'Figure 1: [Say what the figure or table shows.]'),
    footer: `<w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r>${PAGE}</w:p>`
  }
}

function essay(author: string, date: string): Parts {
  const surname = author.startsWith('[') ? '[Surname]' : (author.trim().split(/\s+/).pop() ?? '[Surname]')
  const noIndent = '<w:ind w:firstLine="0"/>'
  return {
    // MLA: Times New Roman 12 pt, double spaced throughout with no extra space, a half-inch first-line indent.
    styles: stylesXml(
      defaults('Times New Roman', 24, '<w:spacing w:after="0" w:line="480" w:lineRule="auto"/><w:ind w:firstLine="720"/>'),
      para('Title', 'Title', 10, '<w:ind w:firstLine="0"/><w:jc w:val="center"/>', ''),
      HEADER + style('Bibliography', 'Bibliography', 37, '<w:ind w:left="720" w:hanging="720"/>', { next: 'Bibliography' })
    ),
    body:
      p('', author, noIndent) +
      p('', '[Instructor name]', noIndent) +
      p('', '[Course]', noIndent) +
      p('', date, noIndent) +
      p('Title', '[Title of the essay]') +
      p('', '[Begin the essay here. Each paragraph starts half an inch in.]') +
      p('Title', 'Works Cited', '<w:pageBreakBefore/>') +
      p('Bibliography', '[Last name, First name. Title of the Source. Publisher, Year.]'),
    header: `<w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="right"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(surname)} </w:t></w:r>${PAGE}</w:p>`
  }
}

const BUILD: Record<WordTemplateId, (author: string, date: string) => Parts> = { letter, memo, report, essay }

/**
 * The bytes of a new document from a Word template, with the writer's name and today's date filled in (a bracketed
 * placeholder where there is no name). Letter, memo and report keep LeafWorks' page and look; the essay follows MLA.
 */
export function templateDocx(id: WordTemplateId, fill: { author?: string | null; date: Date }): Uint8Array {
  const author = fill.author?.trim() || '[Your name]'
  const parts = BUILD[id](author, longDate(fill.date))
  const types: string[] = []
  const rels: string[] = []
  const refs: string[] = []
  const files: Record<string, Uint8Array> = {}
  for (const [kind, root, xml] of [['header', 'hdr', parts.header], ['footer', 'ftr', parts.footer]] as const) {
    if (!xml) continue
    // rId1 and rId2 are the styles and the settings.
    const rId = `rId${3 + rels.length}`
    types.push(`<Override PartName="/word/${kind}1.xml" ContentType="${CT}.${kind}+xml"/>`)
    rels.push(`<Relationship Id="${rId}" Type="${REL}/${kind}" Target="${kind}1.xml"/>`)
    refs.push(`<w:${kind}Reference w:type="default" r:id="${rId}"/>`)
    files[`word/${kind}1.xml`] = strToU8(`${XML}<w:${root} xmlns:w="${NS.w}" xmlns:r="${NS.r}">${xml}</w:${root}>`)
  }
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes.replace('</Types>', `${types.join('')}</Types>`)),
    '_rels/.rels': strToU8(rootRels),
    'word/_rels/document.xml.rels': strToU8(docRels.replace('</Relationships>', `${rels.join('')}</Relationships>`)),
    'word/document.xml': strToU8(document.replace('<w:body><w:p/>', `<w:body>${parts.body}`).replace('<w:sectPr>', `<w:sectPr>${refs.join('')}`)),
    'word/styles.xml': strToU8(parts.styles),
    'word/settings.xml': strToU8(settings),
    ...files
  })
}

// The kit checks: what a document made from a writing kit (docs/spec/kits.md) is checked for besides the generic
// rules. They run only on a document whose front matter has `kit: <kit id>/<type id>`; every other document is
// checked as before.
//
//   check                                                 rule
//   ----------------------------------------------------  ---------------------------------------------------
//   a part of the guided form left unanswered             kit-unanswered (error), here
//   memorandum: headings 1..n, subparagraphs n.1 on,      kit-numbering (error), here
//     appendix paragraphs A-1 on
//   references to a memorandum's appendix paragraphs      broken-reference is dropped for them, here
//   markup the publication styles do not support          unsupported-markup, raised to an error here
//
// Chapter and appendix order, paragraph series, leftover template wording and TODO/TBD are the generic rules'.

import { plainText } from '../tg/inline'
import { getMeta, type PressDoc } from '../tg/model'
import { findRefs } from '../tg/refs'
import { askMessage, isQuestion } from '../tg/cover'
import { type Issue, type IssueCode, META_ID, type Rule, type RuleContext, eachText, locate } from './rules'

/** The front matter's `kit` value of a document made from a writing kit: `<kit id>/<type id>`, such as `example/tg`. */
export const KIT_KEY = /^[A-Za-z][\w-]*\/[A-Za-z][\w-]*$/

/** True when the document says it was made from a writing kit. */
export function isKitDoc(doc: PressDoc): boolean {
  return KIT_KEY.test((getMeta(doc, 'kit') ?? '').trim())
}

function issue(code: IssueCode, message: string, at: Issue['at']): Issue {
  return { code, severity: 'error', message, at }
}

// ---------------------------------------------------------------- unanswered parts

/** `[<question>]`: bracketed text of three words or more that ends like a question or a sentence. */
const BRACKETED = /\[([^[\]\n]+)\]/g

/** A part of the guided form that was not answered leaves its question in square brackets. */
export const kitUnanswered: Rule = (ctx) => {
  const out: Issue[] = []
  eachText(ctx, (text, at) => {
    BRACKETED.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = BRACKETED.exec(text)) !== null) {
      const inner = m[1].trim()
      if (!isQuestion(inner)) continue
      // On the cover (a front-matter value) the field is named as the Write page shows it.
      const message = at.id === META_ID && at.label
        ? askMessage(at.label, ctx.style, inner)
        : `"[${inner}]" is a question from the guided form that was never answered. Write the answer in its place, or take the line out.`
      out.push(issue('kit-unanswered', message, at))
    }
  })
  return out
}

// ---------------------------------------------------------------- memorandum numbering

interface Numbered { key: string; n: number; i: number }

/** The first position at which `nums` is not 1, 2, 3...; -1 when it is. */
function firstBreak(nums: number[]): number {
  return nums.findIndex((n, k) => n !== k + 1)
}

/** The memorandum's numbers as written: paragraph headings, subparagraph headings and appendix paragraphs. */
function memoNumbers(doc: PressDoc): { heads: Numbered[]; subs: Numbered[]; appx: Numbered[]; appendixes: Set<string> } {
  const heads: Numbered[] = []
  const subs: Numbered[] = []
  const appx: Numbered[] = []
  const appendixes = new Set<string>()
  doc.blocks.forEach((b, i) => {
    if (b.type === 'band' && !b.section) {
      const m = /^(\d+)\.\s+\S/.exec(plainText(b.title))
      if (m) heads.push({ key: '', n: Number(m[1]), i })
    } else if (b.type === 'subhead') {
      const m = /^(\d+)\.(\d+)\s+\S/.exec(plainText(b.text))
      if (m) subs.push({ key: m[1], n: Number(m[2]), i })
    } else if (b.type === 'para' && !b.numbered) {
      // A bold run-in label ("**A-3. Title.** text") is not a TG label, so Press sees plain text.
      const m = /^([A-Z])-(\d+)\.\s/.exec(plainText(b.text))
      if (m) appx.push({ key: m[1], n: Number(m[2]), i })
    } else if (b.type === 'part' && b.kind === 'appendix') appendixes.add(b.num)
  })
  return { heads, subs, appx, appendixes }
}

function byKey(list: Numbered[]): Map<string, Numbered[]> {
  const groups = new Map<string, Numbered[]>()
  for (const x of list) groups.set(x.key, [...(groups.get(x.key) ?? []), x])
  return groups
}

/** A memorandum's numbers: headings 1..n, subparagraphs n.1 onward, appendix paragraphs A-1 onward. */
export const kitNumbering: Rule = (ctx) => {
  const out: Issue[] = []
  const { heads, subs, appx, appendixes } = memoNumbers(ctx.doc)
  const at = (x: Numbered): Issue['at'] => locate(ctx, x.i)

  const bad = firstBreak(heads.map((h) => h.n))
  if (bad >= 0) out.push(issue('kit-numbering', `Paragraph headings are numbered ${heads.map((h) => h.n).join(', ')}; they must run 1 to ${heads.length} in order.`, at(heads[bad])))

  for (const [para, list] of byKey(subs)) {
    const k = firstBreak(list.map((s) => s.n))
    if (k >= 0) out.push(issue('kit-numbering', `Subparagraphs of paragraph ${para} are ${list.map((s) => `${para}.${s.n}`).join(', ')}; they must run ${para}.1 to ${para}.${list.length} in order.`, at(list[k])))
    if (!heads.some((h) => String(h.n) === para)) out.push(issue('kit-numbering', `Subparagraphs ${para}.x have no paragraph ${para} heading.`, at(list[0])))
  }

  for (const [letter, list] of byKey(appx)) {
    const k = firstBreak(list.map((p) => p.n))
    if (k >= 0) out.push(issue('kit-numbering', `Appendix ${letter} paragraphs are ${list.map((p) => `${letter}-${p.n}`).join(', ')}; they must run ${letter}-1 to ${letter}-${list.length} in order.`, at(list[k])))
    if (!appendixes.has(letter)) out.push(issue('kit-numbering', `Paragraphs ${letter}-x have no Appendix ${letter}.`, at(list[0])))
  }
  return out
}

/** The kit rules, in the order their issues are listed after the generic ones. */
export const KIT_RULES: { code: IssueCode; rule: Rule }[] = [
  { code: 'kit-unanswered', rule: kitUnanswered },
  { code: 'kit-numbering', rule: kitNumbering }
]

// ---------------------------------------------------------------- the one call

/**
 * What a kit does to a document's issues, in place: adds the kit rules' issues (ranked from `rank`, after the
 * generic rules), drops `broken-reference` errors for references to a memorandum's appendix paragraphs (bold run-in
 * labels such as A-12, which LeafWorks does not read as labels but which resolve), and makes `unsupported-markup` an
 * error, as the publication styles need. Call it only when `isKitDoc(ctx.doc)`.
 */
export function kitApply(ctx: RuleContext, issues: (Issue & { r: number })[], rank: number): void {
  const appendixParas = new Set(memoNumbers(ctx.doc).appx.map((p) => `${p.key}-${p.n}`))
  if (appendixParas.size) {
    for (const r of findRefs(ctx.doc)) {
      if (r.kind !== 'paragraph' || r.target !== null || !appendixParas.has(r.label)) continue
      const message = `paragraph ${r.label} doesn't exist; correct or remove the reference.`
      const k = issues.findIndex((i) => i.code === 'broken-reference' && i.at.id === r.id && i.message === message)
      if (k >= 0) issues.splice(k, 1)
    }
  }
  for (const i of issues) if (i.code === 'unsupported-markup') i.severity = 'error'
  KIT_RULES.forEach(({ rule }, k) => {
    for (const i of rule(ctx)) issues.push({ ...i, r: rank + k })
  })
}

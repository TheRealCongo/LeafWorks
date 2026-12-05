# TG Markdown

The document format LeafWorks edits. This spec is normative: when code and this file disagree, one of them is a bug,
and the fix says which.

TG Markdown is the dialect of ClipWorks' user guide. It is defined by `parse()` in that guide's
`tools/build_guide.py`, which is copied, with the guide, to `tests/fixtures/studio-guide/` (`SOURCE.txt` there names
the commit). LeafWorks extends it in three ways, and only these three:
- Raw blocks, for markup TG doesn't have.
- Front-matter keys that `build_guide.py` ignores.
- Labels, section numerals and table and figure numbers worked out by LeafWorks.

**Parity rule:** for any file that `build_guide.py` accepts, LeafWorks' parser yields the same blocks. Drop Press-only
blocks (`comment`, and the `raw` blocks that files `build_guide.py` accepts never contain) and map LeafWorks' blocks
to `build_guide.py`'s tuples as described under "Parity test" below.

## The file

- UTF-8. A byte-order mark is kept if the file has one.
- Line endings are read as LF or CRLF. LeafWorks writes the style the file already uses; a new file uses CRLF on
  Windows and LF elsewhere.
- The trailing newline (present or not) is kept.

## Front matter

An optional block at the very top:

```
---
title: ClipWorks User Guide
cover_title: CLIPWORKS | USER GUIDE
...
---
```

- Each line is `key: value`. The value is everything after the first colon, trimmed, and is never parsed further.
- Lines starting with `#` are comments; blank lines are skipped.
- Keys keep their order. Unknown keys are kept and written back untouched.

| Key | Used by | Meaning |
|---|---|---|
| `title` | both | The document's name: the running footer, PDF Title |
| `cover_title` | both | The cover title. `A \| B` makes two lines. |
| `cover_subtitle` | both | The line under the cover title |
| `authority` | both | The Status block text on the cover |
| `date` | both | Publication date, as written ("14 October 2026"). It also becomes the PDF's creation and modification date, so rebuilding the same source gives the same metadata. |
| `pdf_subject` | both | PDF Subject |
| `author` | both | PDF Author (may be empty) |
| `style` | LeafWorks | Style id (`guide`, `paper`, `opord`, `training-guide`, `memo`, or a user style). Without it, LeafWorks uses `guide` when `cover_title` is present, otherwise `paper`. An id LeafWorks doesn't have prints as `paper`, with a Preflight warning (`unknown-style`). LeafWorks never writes this key unless the user picks a style (New TG document, the Style readout, Library › Styles). |
| `release` | LeafWorks | `public` or `unit`: picks the word list (see Preflight). Default `public`. |
| `cover_logo` | LeafWorks | Relative path to an image for the cover. Without it, the Guide style draws no logo. |
| `banner` | LeafWorks | The OPORD style's classification-style line, printed at the top and bottom of every page. Empty or missing: no line. |
| `template` | LeafWorks | Only in a template file (`resources/templates/<id>.md`, or the user's own): `<name> \| <one-line description>`. Making a document from a template drops it. |

The style says which keys are required (`docs/spec/files.md`). For Guide those are `title`,
`cover_title`, `cover_subtitle`, `authority` and `date`.

## Blocks

After the front matter, the file is read line by line, after trimming each line:

| Line | Block | Notes |
|---|---|---|
| blank | ends the current paragraph | |
| `<!-- widths: 14 12 74 -->` | `widths` | Relative column widths for the next table. Numbers separated by spaces. |
| `<!-- header: A Few Words -->` | sets the header of the part just before it | Must come right after a Chapter or Appendix heading; 1 to 3 words. Every Chapter and Appendix must have one. |
| `<!-- pagebreak -->` | `pagebreak` | |
| `<!-- anything else -->` | `comment` | Editorial; never published. **One line only**: a comment spread over several lines is not recognized, and its later lines become paragraph text. |
| `# Preface`, `# Introduction` | `front` | |
| `# Chapter N - Title`, `# Appendix X - Title` | `part` | N is a number, X is a capital letter. The separator is space, hyphen, space. |
| `## Text` | `band` | A section title. In chapters it is written `Section I - Title`. |
| `### Text` | `subhead` | |
| `Table: Caption` | `caption` | Belongs to the table just before it |
| `> text` (one or more lines) | `note` | Consecutive `> ` lines join with a space |
| `- text` | `bullet` level 1 | |
| `  - text` (2+ spaces) | `bullet` level 2 | |
| a line indented 2+ spaces after a bullet, not itself a bullet | continues that bullet | Joined with a space |
| `![Caption](path){width=N}` | `figure` | `{width=N}` is optional (default 100), as a percentage of the text width. The path is relative to the document. |
| `\| a \| b \|` lines | `table` | Consecutive lines. Rows made only of `---` cells (with optional `:`) are dropped. The first row is the header. Every row must have as many cells as the header. |
| any other line | paragraph text | Consecutive lines join with a space into one `para` |
| a line starting `#`, `- ` or `* ` that matches none of the above | LeafWorks: `raw` | `build_guide.py` stops with "unsupported TG markup". LeafWorks keeps the line as a raw block and preflight reports `unsupported-markup`. |
| a fenced code block (` ``` ` to ` ``` `) | LeafWorks: `raw` | Kept verbatim with its fences. `build_guide.py` would treat these lines as paragraph text, so a document that must also build with `build_guide.py` cannot contain them. |

A raw block is shown in the editor as a grey, monospaced block: editable as plain text, never reformatted.

## Inline text

Only three marks, as `build_guide.py`'s `inline()` defines them:

| Markup | Mark |
|---|---|
| `**text**` | bold |
| `*text*` | italic. Not next to a word character or another `*`; it must not start or end with a space. |
| `[text](https://...)` | link. Only `http` and `https`. |

Everything else is literal text, including `_`, backticks and HTML. `&`, `<` and `>` are escaped in the output.
The editor offers only these three marks. Pasted rich text is reduced to them.

## Labels and numbering

A **labeled paragraph** begins with its label, then a space, then the text. By convention a bold lead-in title
follows:

```
1-23. **Change a shortcut.** Open Settings > Shortcuts...
```

- The label pattern is `((?:[PI]|\d+|[A-Z])-\d+\.)\s+(.*)`, matched against the whole paragraph.
- **The series** is decided by the part the paragraph sits in:

  | Part | Series |
  |---|---|
  | Preface | `P` |
  | Introduction | `I` |
  | Chapter N | `N` |
  | Appendix X | `X` |

- Labels run 1, 2, 3, ... with no gaps, counted separately in each part.
- **The deck:** an unlabeled paragraph right after a part's header comment is that part's deck. Other unlabeled
  paragraphs are allowed: lead-ins before lists and tables, and text in front parts.
- **Section bands** in a chapter or appendix are written `Section <roman> - Title`. Numerals restart at I in each
  part.
- **Tables** are numbered by their captions: `Table: Table <series>-<n>. Text.`
- **Figures** are numbered by their captions: `![Figure <series>-<n>. Text.](...)`.
- Table and figure numbers run per part, separately for tables and for figures.

**LeafWorks works these numbers out.** The model stores each paragraph's label, each section's numeral and each
table's and figure's number as derived values. `renumber(doc)` sets all of them from the structure. The
serializer writes the derived value into the text, so the file always reads correctly to a person, to git and to
`build_guide.py`.

`renumber` returns a map from every old label to its new label, in the forms `1-23`, `Table I-1`, `Figure 2-1`,
`Section 2-III` (the part, then the numeral), `Chapter 4` and `Appendix B`. The map is used to rewrite references.

A paragraph whose text starts like a label but whose series is wrong for its part (say `4-2.` in Chapter 3)
counts as labeled. Renumber corrects it.

## References

A reference is text in a paragraph, note, bullet, cell or caption that names a numbered target:

| Pattern | Example |
|---|---|
| `paragraph <label>` / `paragraphs <label>[, <label>]... (and\|or\|through\|to) <label>` | "paragraph 1-23", "paragraphs 1-21 and 1-22" |
| `Chapter <n>` / `Chapters <n> (and\|through\|to) <n>` | "Chapter 10", "Chapters 2 through 9" |
| `Appendix <X>` | "Appendix B" |
| `Figure <series>-<n>` | "Figure 3-2" |
| `Table <series>-<n>` | "Table I-1" |

- **Rewriting.** After renumbering, every label inside a reference is rewritten through the map; the rest of the
  sentence is not touched.
- **Captions are not references.** A table or figure's own caption number is its number.
- **Outside citations.** A sentence that also contains `(ATP|TC|FM|ADP|AR|GTA) <digit>` is citing another
  publication. Its references are left alone, matching `check_guide.py`'s `EXTERNAL` rule.
- **Missing targets.** A reference to a label that no longer exists is a preflight error (`broken-reference`).
  Renumber never guesses a new target.

In the editor, references are underlined and Ctrl+click goes to the target. In the PDF they are links.

## Writing it back (serialization)

1. **Unchanged blocks are written from their source.** Every parsed block keeps the exact source text it came
   from (`src`, which includes its internal line breaks). A block that hasn't changed since loading, including
   its derived numbers, is written from `src`. This is what makes the round trip exact and diffs small.
2. **Renumbered blocks are patched, not rewritten.** If a block's only changes are its derived number (label,
   numeral, table or figure number) or rewritten references, it is written from `src` with just those spans
   replaced. A hand-wrapped paragraph keeps its wrapping when it is renumbered.
3. **Changed and new blocks are written in canonical form:**
   - a paragraph on one line
   - `- ` bullets, with level 2 indented two spaces
   - tables as `| a | b |` with `| --- | --- |` after the header row, preceded by `<!-- widths: ... -->` when
     widths are set
   - figures as `![Caption](path){width=N}`, leaving `{width=N}` off when N is 100
   - `Table: ...` straight after its table
   - `<!-- header: ... -->` straight after its part heading
4. **Spacing between blocks.** One blank line between blocks, except that a caption follows its table directly and
   a header comment follows its heading directly.
5. **Spacing that came from the file.** The blank lines between two unchanged neighbours are kept as they were.
   LeafWorks stores each block's trailing blank lines in `gapAfter`.
6. **Front matter** is written from source when unchanged. Otherwise it is written in the original key order, with
   new keys at the end.

Round-trip invariants (each one is a unit test):

- `serializeTg(parseTg(src)) === src` for every fixture.
- `parseTg(serializeTg(doc))` equals `doc`, ignoring `src` and `gapAfter`, for every generated doc.
- Inserting one paragraph into the user guide fixture and serializing changes only:
  - the lines of the new paragraph and its blank line
  - the labels of later paragraphs in the same part
  - the references to those labels

## Parity test

`tools/dump_blocks.py <file.md>` imports `parse` from the fixture's `build_guide.py` and prints
`{"meta": {...}, "blocks": [[kind, value], ...]}` as JSON. Tuples become arrays and `None` becomes `null`.

`tests/unit/tg/parity.test.ts` runs it on the user guide fixture (CI has Python 3), maps LeafWorks' blocks to the same
shape, and deep-compares:

| LeafWorks block | `build_guide.py` |
|---|---|
| `para` | `["para", text]`. Text is the source lines joined by spaces, label included. |
| `front` | `["front", "Preface" \| "Introduction"]` |
| `part` | `["part", ["CHAPTER 3" \| "APPENDIX B", title, header]]` |
| `band`, `subhead`, `note`, `caption` | `[kind, text]` |
| `bullet` | `["bullet", [level, text]]` |
| `figure` | `["figure", [caption, path, width]]` |
| `table` | `["widths", [...]]` first when widths are set, then `["table", rows]` |
| `pagebreak` | `["pagebreak", null]` |
| `comment` | dropped |

A fixture written next to the test (`tests/fixtures/tg/parity.json`) lets the test run without Python. CI also
regenerates it and fails if it differs.

## Preflight rules on the source

These run on the PressDoc on every change (debounced 300 ms) and from `LeafWorks.exe check doc.md`. Each issue
is `{code, severity, message, at: {id, label?}, fix?}`. Severity is `error`, `warning` or `info`. Errors fail
`check`; warnings don't. `info` is never counted as an issue (the ISSUES readout leaves it out): it reports facts,
such as reading ease.

| Code | Severity | Rule | From |
|---|---|---|---|
| `missing-meta` | error | A front-matter key the style requires is missing or empty | `build_guide.py` |
| `unknown-style` | warning | The `style` key names a style LeafWorks doesn't have (a typo, a style's name, a Bifrost Press style, a user style that didn't load), so the document prints as Paper | |
| `missing-header` | error | A Chapter or Appendix has no `<!-- header: -->`, or it is longer than 3 words | `build_guide.py` |
| `chapter-order` | error | Chapters are not 1..n in order | `check_guide.py` |
| `appendix-order` | error | Appendixes are not A, B, C... in order | `check_guide.py` |
| `label-sequence` | error | A part's labels are not 1..n, or have the wrong series. Fix: renumber. | `check_guide.py` |
| `orphan-series` | error | Labels whose series has no matching part | `check_guide.py` |
| `broken-reference` | error | A reference points at nothing | `check_guide.py` |
| `table-shape` | error | A row's cell count differs from the header's, or the widths count differs from the columns | `build_guide.py` |
| `table-caption` | warning | A table has no `Table:` caption, or its number is wrong. Fix: renumber. | |
| `figure-missing` | error | A figure's file doesn't exist or isn't an image | `build_guide.py` |
| `figure-width` | error | Width is not 1 to 100 | |
| `unsupported-markup` | error in Guide, warning elsewhere | A raw block | `build_guide.py` |
| `prohibited-word` | error | A word on the style's list for this `release`. Patterns are regular expressions; case-insensitive unless marked case-sensitive. | `check_guide.py` `LEGACY`, `NAMED` |
| `todo` | error | `TODO` or `TBD` | `check_guide.py` |
| `empty-block` | warning | An empty paragraph, bullet or cell (except table cells, which may be empty) | |
| `long-lead-in` | warning | A paragraph ending in `:` is not followed by a list or table | |
| `figure-alt` | warning | A figure has no alt text in the sidecar (runs only when the sidecar's alt texts are given) | |
| `caption-empty` | warning | A figure has no caption text | |
| `link-bare-url` | warning | A link's text is its own address | |
| `readability` | info | Reading ease and grade for each part (Flesch, Flesch-Kincaid) | |

The page-level checks (footer numbers, a band or header at a page bottom, contents page numbers) run on the PDF
(`src/shared/preflight/pdf.ts`).

# Writing kits

A writing kit is a folder of plain files that teaches LeafWorks one unit's publications: which documents exist, the
questions that build each one, the template the answers go into, finished examples to learn from, and pick-lists.
LeafWorks ships one kit, `resources/kits/example/`: an example kit for a made-up unit, 1st Example Company (EXCO). The
unit name lives only in `kit.json`, so a unit's own kit changes it there. No model is involved anywhere in this spec.

## Folder

```
resources/kits/example/
  kit.json                 the unit, the lists and the document types (below)
  templates/<type>.md      one template per document type
  examples/<name>.md       one finished, made-up document per type, each starting with a one-line source note in an
                           HTML comment
  terms.json               the game term swaps (below)
```

## The example kit

Eight document types, with the same parts and numbering a unit's own kit would use:

| Type | Label | Group | Template style | Example |
|---|---|---|---|---|
| `tg` | Training Guide | Doctrine | `training-guide` | EXCO TG 1 Reporting Contact |
| `qg` | Qualification Guide | Doctrine | `training-guide` | EXCO QG 1 Vehicle Driver Qualification |
| `sop` | Standard Operating Procedure | Doctrine | `memo` | EXCO Mission Day Standard Operating Procedure |
| `drill` | Battle Drill | Doctrine | `training-guide` | EXCO Drill 1 React to Direct Fire Contact |
| `mfr` | Memorandum for Record | Memo | `memo` | EXCO New Member Mentors Memorandum for Record |
| `opord` | Operation Order | S3 | `opord` | EXCO OPORD Farm Compound Raid |
| `warno` | Warning Order | S3 | `opord` | EXCO WARNO Farm Compound Raid |
| `storyboard` | Storyboard | S3 | `paper` | EXCO Storyboard Bridge Checkpoint |

The examples are short and plainly fictional: no real unit, person, server, map grid or call sign. Public doctrine
titles (ATP 3-21.8, FM 6-0, AR 25-50) appear only as sources.

## kit.json

```json
{
  "id": "example",
  "unit": { "name": "1st Example Company", "short": "EXCO" },
  "lists": { "roles": ["Squad Leader", "Team Leader", "Rifleman"], "equipment": ["Rifle"] },
  "types": [
    {
      "id": "tg",
      "label": "Training Guide",
      "group": "Doctrine",
      "template": "templates/tg.md",
      "examples": ["examples/EXCO TG 1 Reporting Contact.md"],
      "parts": [
        { "id": "title", "question": "What is the guide called?", "help": "One line.", "kind": "line" },
        { "id": "intro", "question": "What does this guide teach, and where does it come from?", "kind": "text",
          "example": { "file": "examples/EXCO TG 1 Reporting Contact.md", "heading": "Chapter 1 - Reporting Contact" } },
        { "id": "steps", "question": "List the steps, one per paragraph.", "kind": "paragraphs", "number": "tg" },
        { "id": "lead", "question": "Who leads it?", "kind": "pick", "list": "roles" }
      ]
    }
  ]
}
```

- `group` is only for listing: Doctrine (TG, QG, SOP, battle drill), S3 (OPORD, WARNO, storyboard), Memo (MFR).
- Part kinds:
  - `line`: one line of text.
  - `text`: one or more paragraphs, written as the member types them.
  - `paragraphs`: a list; each item becomes its own paragraph. `number` says how they are numbered: `tg` (TG labeled
    paragraphs, set by the TG renumbering in `src/shared/tg/numbering.ts`), `list` (1., 2., 3. as a numbered list) or
    `none`.
  - `pick`: one value from `lists[list]`, or the member's own text.
- `example` (optional on any part): the file and the heading whose section is shown beside the question.
- `optional: true` (optional on any part): an empty answer removes the placeholder's line instead of leaving a gap.
- A kit that breaks these rules is refused with a plain message naming the file and the field.

## Templates

A template is a LeafWorks Markdown document like the Library's templates: front matter with `title`, `date`, `author`,
`style` and `template`, and `{{placeholders}}` in the body. Besides `{{title}}`, `{{date}}` and `{{author}}` it takes
`{{unit.name}}`, `{{unit.short}}` and `{{<part id>}}`. A `paragraphs` placeholder stands alone on its line. The
publication templates also write `unit: {{unit.name}}`, which the Training Guide cover and the Memorandum footer print.

The document a kit makes carries `kit: <kit id>/<type id>` (for example `kit: example/tg`) in its front matter. That
key switches on the kit checks and the plain-writing warnings for it, so documents outside a kit (the user guide in
the tests, the sample guide) are never checked against kit rules. A kit's documents are the unit's own: templates set
`release: unit`, and Start from adds it to a copy that names no release level, so the unit's word list applies, not
the public one.

The example kit's templates name the publication styles: `tg.md`, `qg.md` and `drill.md` use `training-guide`
(Training Guide), `mfr.md` and `sop.md` use `memo` (Memorandum); `opord.md` and `warno.md` use `opord` and
`storyboard.md` uses `paper`. Start from does the same for a finished example as for the release level: the examples
carry no `style:` key, so a copy that names none gets the style its document type's template names. An example that
names a style keeps it, and a template with no style adds none.

## Making the document

1. Fill the placeholders from the answers. An unanswered required part leaves `[<question>]` in its place, which the
   kit checks list as an error, so a half-finished document can't pass preflight.
2. Expand `paragraphs` parts, then run the TG renumbering for `tg` parts.
3. The result opens in Write as a new, unsaved document. From then on it is a normal document.

## The kit checks

A document with a `kit:` key gets these on top of the generic preflight rules (`src/shared/preflight/kitChecks.ts`):

- `kit-unanswered` (error): a `[<question>]` left by the guided form.
- `kit-numbering` (error): a memorandum's paragraph headings run 1 to n, subparagraphs n.1 onward and appendix
  paragraphs A-1 onward.
- A reference to a memorandum's appendix paragraph (a bold run-in label such as **A-2.**) counts as resolved, and
  `unsupported-markup` is an error instead of a warning.

## terms.json

```json
{ "swaps": [ { "from": "radio net", "to": "voice channel", "note": "The game has no radio nets; name the in-game voice channel instead." } ] }
```

Matching is whole words, case-insensitive; the swap keeps the original's capitalisation. "Swap Reforger terms" offers
each swap found in a kit document as a suggestion.

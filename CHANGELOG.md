<!--
People see the newest section the first time they open an update, and a new install gets the welcome tour instead
(WELCOME.md). The release workflow uses the section for the tag's version as the GitHub release notes and fails
without one. Write plain words: a few short lines on what changed for them, with no internal names (code, files,
branches). Each section starts with "## <version>".
-->
# Changelog

What changed in each version of LeafWorks, in plain language.

## 0.6.0

### Styles and the cover

- **Pick a style when you start.** New TG document asks which style to use first: Guide, Paper, OPORD, Training
  Guide, Memorandum or one of your own.
- **Change it any time.** Click Style in the top bar to choose another, or use Use for this document on a style in
  Library > Styles.
- **Type the cover on the page.** The cover is drawn at the top of the Write page as it prints: click a line and type.
  What doesn't print on the cover, such as the distribution lines and the signature, is in the Inspector, and the
  Outline starts with a Cover row.
- **Help with what's missing.** Guided documents show their unanswered questions as empty fields, and Issues and F8
  take you to a detail the style still needs.
- **Styles from elsewhere.** A document that names a style LeafWorks doesn't have says it prints as Paper and offers
  Training Guide or Memorandum instead.

### Fixes

- Changing a document's style or cover details undoes with Ctrl+Z, marks the document unsaved, and shows in the Style
  readout at once.
- A change an AI app makes to those details is no longer lost when the document is closed without saving: LeafWorks
  asks first.
- A style name LeafWorks doesn't know gets a warning in Issues instead of quietly printing as Paper.

## 0.5.0

### Word documents

- **Open and edit Word documents.** LeafWorks opens .docx files on the Write page with a Word bar above the text:
  paragraph styles, font and size, bold, italic, underline, colour, highlight, lists, indents, line spacing and Page
  setup. Only what you change is rewritten, so the rest of the file stays as Word made it.
- **New Word documents and templates.** New Word document starts a blank one, and Library > Templates now has four
  Word templates: a letter, a memo, a report and an MLA essay.
- **Pages as they print.** Word documents open in Print Layout: each page is a sheet of its paper size, with its header
  and footer shown faintly and its page number, and tables that run onto the next page move there by whole rows. Switch
  to one continuous page with the toggle beside the zoom, or View: Continuous view in Ctrl+K.
- **Tables, pictures and contents.** Insert tables, pictures, links, symbols and page breaks (Ctrl+Enter), add or
  delete rows and columns, and Table of contents builds one from the headings with their page numbers, or updates the
  one the document has. Resize a picture by dragging its handles, or set its exact size in Picture size (inches,
  centimetres or percent); Word and LibreOffice open it at that size.
- **Merged cells.** Merge cells in a Word table across and down: select the cells and choose Merge cells. Split cell
  splits a cell into the columns and rows you give. Word and LibreOffice open the table as it shows. Insert and delete
  row and column work with merged cells too: a new row keeps the cells' widths, and a column goes in or out at its
  place in the grid. A table with merged cells breaks across pages as in Word, in Print Layout and in the PDF.
- **Styles.** Modify style changes a paragraph style's font, size, colour, spacing and indents, and every paragraph in
  that style follows. Undo takes a style change back, and saving writes it into that style only.
- **Right-click, spelling and the outline.** Right-click a word for spelling suggestions, Cut, Copy and Paste. The
  Outline pane lists the document's headings: click one to go there.
- **Comments and tracked changes.** A document's comments are listed beside the page: add one with Ctrl+Alt+M, reply,
  resolve or reopen. Track changes marks what you type and delete for Accept or Reject, and Accept and Reject work on
  changes made in Word too. Cut, dragged words and pictures, Find and replace, Ctrl+Backspace and Ctrl+Delete are
  tracked, and so are tabs, line and page breaks, pictures, symbols and links you insert. Paragraphs are tracked too: a
  new one from Enter is marked for Accept or Reject, and Backspace or Delete between two paragraphs marks the join,
  which Accept makes. Formatting, tables (inserting one, adding or deleting rows and columns, merging or splitting
  cells) and the table of contents are not tracked.
- **PDF and printing.** Export PDF (Ctrl+E) and Print (Ctrl+P) lay the pages out as Print Layout shows them, with
  footnotes, and pictures keep the proportions they were saved with. On the Proof page, Export has the Word
  document's own Export PDF button and the PDF/A choice. Find and replace (Ctrl+F, Ctrl+H) works in Word documents too.
- **Kept safe like your other documents.** Word documents get recovery copies after a crash, History keeps the file
  before every save, and a change made outside LeafWorks reloads the document or asks first.

### PDF tools

- **Edit the text of a PDF.** With Edit text (E), click a line, type and press Enter to change the words in the PDF
  itself, one line at a time. The rest of the page stays where it is, so LeafWorks warns you when the new words are
  longer than the old ones and may run into what follows, and it tells you when you click away from a change without
  pressing Enter. Letters the line's font lacks come from an installed font or a Liberation font, within each font's
  licence. Ctrl+Z and Ctrl+Y now undo and redo changes on the PDF page.
- **Recognize text in scans.** Recognize text, in a scan's banner or under Tools > Convert, reads English text on
  this PC (nothing is sent anywhere), so Find, copy and search work on scanned pages. Other languages come later.
- **Redaction keeps the rest of the page.** Apply redactions now removes only what is under the marks, so the
  redacted copy can still be searched and copied, and its fonts no longer hold the removed letters. Text after a mark
  stays where it was. A page that can't be cleaned that way becomes a picture of itself, and the Redact tab says which
  pages and why.
- **Archive PDFs.** Save as PDF/A (archive), under Tools > Convert, makes an archive copy of any PDF and lists what it
  fixed. Export PDF can write PDF/A too (the PDF/A chip in Export, or Settings > PDF), for Word documents as well.
  PDF/A files open view-only with Enable editing in the banner, saving an edited one keeps it PDF/A or says why it
  can't, and the PDF's properties show the PDF/A level it claims.
- **Passwords and digital IDs.** Protect with a password and Remove the password; a PDF/A file you protect stops
  claiming PDF/A, because PDF/A files can't be encrypted. Sign with a digital ID (.pfx) saves a signed copy, and Check
  signatures says whether a signature is intact.
- **Text in any language in forms.** Form fields take Greek, Cyrillic, Chinese, Japanese and Korean text, and it
  shows in any reader. PDF tools use the fonts on your PC and respect each font's licence.
- **More tools.** Shapes (rectangle, oval, cloud, line, arrow), Add a picture, links, new form fields with their
  properties and tab order, Reduce file size, Convert to a Word document, Split PDF by file size, Compare PDFs by look,
  Read aloud, Search PDFs in a folder, Actions that run steps on many PDFs, an Accessibility check, comments to and
  from FDF or XFDF files, and Sharp (400 dpi) printing. The two summaries now say what they make: Summarize notes in a
  draft, and Summarize comments in a PDF.

### Everywhere

- **Open with.** LeafWorks adds itself to Windows' Open with list for Word documents, PDFs and Markdown files the first
  time you open LeafWorks, however you installed it, and it stays there after you close it. It never becomes their
  default program.
- **AI apps and Word.** AI apps connected to LeafWorks can read and edit Word documents (as tracked changes when
  Agents is on Suggest), turn a PDF into a Word document, and export or import a PDF's comments. Settings > Agents
  shows the setup for an AI app BaseWorks doesn't list.
- **Settings > PDF** names every single-letter tool key, Edit text's E included.

## 0.4.0

- **Your own styles.** Library > Styles lists the built-in styles and your own. Duplicate copies a style into your
  styles folder, %APPDATA%\LeafWorks\styles, under a new name, where you can change how its pages look. Show files
  opens it, and Reload reads the folder again after you change a file. A document uses your style when its style line
  names it (the name in small type under the style's title).
- **They work like the built-in ones.** Your styles draw the Draft and Pages views, the PDF and the template pictures,
  and AI apps connected to LeafWorks can use them too.
- **Mistakes are shown.** A folder in your styles folder that can't be used is listed under Yours with the reason.

## 0.3.0

- **A new look: the Spine.** A green strip runs down the left of the window with the app name, buttons to open the
  other Works apps (or bring one forward if it is already open), Settings and Help. The page tabs moved from the bottom
  bar to the top bar, next to a "Search commands" button for Ctrl K. Under it a toolbar holds New, Open and Export, the
  document zoom, and the Panels buttons that used to be the pane tabs in the top bar. The bottom bar is now a status
  bar with the Agents switch, the running job and the version.
- **Help is in the spine.** Welcome tour, What's new and All shortcuts are in the Help menu; the Settings gear moved
  there too. Ctrl K also lists "Open ClipWorks" and the other Works apps.
- **Light, Dark and High contrast.** LeafWorks starts in Light. If you had Console, Midnight or OD green, you now have
  Dark; Paper is now Light. Your own themes and theme files still work.
- **App colour.** The accent colour is now the app colour, LeafWorks green until you pick another in Settings >
  Appearance. Buttons, the spine and the current tab use it.
- **New fonts and plain labels.** Text is set in Schibsted Grotesk and numbers in Spline Sans Mono, and labels are in
  sentence case instead of capitals. Documents and PDFs look the same as before.
- **Press is now LeafWorks.** A new name and a new icon, and it is open source under the MIT licence. LeafWorks is
  one of the Works apps: BaseWorks installs it and keeps it up to date, and it also runs on its own.
- **A made-up example kit.** The guided forms come with an example kit for a fictional unit, 1st Example Company, with
  the same eight document types: training guide, qualification guide, SOP, battle drill, MFR, OPORD, WARNO and
  storyboard, each with a short made-up example to start from. It replaces the unit kit that came before.
- **Plainer style names.** The styles are now Guide, Paper, OPORD, Training Guide and Memorandum. Training Guide and
  Memorandum take the unit's name from the document. A document that names a style from before the rename opens in
  Paper until you set its style line to guide, paper, training-guide or memo.
- **New file names.** Packages are now .leafworks files and links start with leafworks://. Packages saved as .press
  files still open, import and open with a double-click.
- LeafWorks keeps its settings, history and recovery copies in a folder of its own, %APPDATA%\LeafWorks.

## 0.2.0

- **Unit publications print in their own format.** Training guides, qualification guides and battle drills use the new
  Training Guide style; memoranda for record and SOPs use the new Memorandum style. Both draw the classification and
  distribution lines at the top of every page and the black title bands, and memoranda get the office symbol,
  MEMORANDUM FOR RECORD, SUBJECT and contents block.
- **Start from and the guided forms use the new styles.** A document made with Library > Templates > Guided, or copied
  with Start from, gets its type's style.
- **AI apps can start kit documents.** An AI app connected to LeafWorks can make any of the kit's document types, from
  its own answers or as a copy of a finished example, instead of only the general templates.
- Memorandum headings stay with the text after them at a page break, and long lists in a memorandum can run onto the
  next page instead of leaving a gap.

## 0.1.0

The first version of LeafWorks. BaseWorks installs it and keeps it up to date.

### Write

- **Write documents in the TG format.** Open a guide or start from a template. Paragraphs, chapters, tables and
  figures are numbered for you, and when you add or move one, every number and every "paragraph 1-23" reference after
  it follows. Saving changes only the parts you edited.
- **Edit at ease.** A strip of commands for the block you are in: add or delete rows and columns, turn a paragraph
  into a subhead, insert a table with its caption, insert a reference to a numbered block. Find and replace can be
  limited to one kind of block or to your selection. The Outline folds and follows you as you scroll. One undo takes
  back an edit together with its renumbering.
- **Your work stays safe.** A history of snapshots you can restore from. If a file changes on disk while you work,
  LeafWorks reloads it or helps you merge. After a crash, the next start offers the text it saved. The spelling checker runs on
  your PC and nothing goes online.
- Five themes and an accent color of your own. Your own themes can be exported, imported and deleted.

### Proof and export

- **See the pages as they print.** The Proof page shows the pages exactly as the PDF will have them. Preflight lists
  what to fix, with a reading-ease score, and F8 jumps to the next issue.
- **Make the PDF.** Export PDF (Ctrl+E) writes the PDF beside your document, with bookmarks, and checks it before it
  finishes. A slow export shows its progress and can be cancelled; nothing is written then. Three styles come with
  LeafWorks: Guide, Paper and OPORD.
- **Pack a document.** Export > Package makes a package file with the document and its figures, and can leave out the
  review notes. Import shows what is in a package and the new folder it will go into, and never writes over anything
  that is already on the disk.

### PDFs

- **Open and read.** Open a PDF from the bottom bar, Ctrl+O, Recent, Explorer or by dropping it on the window. Several
  PDFs sit in tabs. Zoom, page box, thumbnails, Find with matches listed by page, selectable text, and the page you
  left is where it reopens. An encrypted PDF asks for its password, a damaged one that can be rebuilt offers Open
  anyway, and a scan shows as pictures.
- **Mark up and fill in.** Highlight, underline, notes, free text, ink and stamps, written with your name. Draw a
  signature once and keep it. Fill in forms and flatten them on save. Mark text for redaction, then apply it. Saving
  over the original asks first and keeps a copy in the history. A signed PDF can only be saved as a copy.
- **Organize.** Merge, delete, rotate, move, split and extract pages, insert blank pages or pages from another PDF,
  crop, add a header, footer and running number, and remove hidden information. Convert a PDF to a draft document in
  Write, export its pictures and text, or print it. Tool dialogs can copy the matching command line.
- **Turn published doctrine into your own (CST).** Highlight a PDF in the four CST colours: Cut, Full, Tighter and Own
  guide. Convert to document leaves out what you cut, marks what to tighten, and makes each Own guide part its own
  draft. In a kit document, Swap Reforger terms offers game wording (voice channel, member, map markers) as suggestions
  you accept or reject.

### Agents and the command line

- **Let an AI app work with you.** AI apps connect to LeafWorks through LeafWorks.exe mcp; Settings > Agents shows the
  setup, or BaseWorks' connector does it for you. The tools read and edit documents, run the checks, draw a page,
  export a PDF and work with PDFs. The Agents switch in the bottom bar decides what they may do: Off refuses writes,
  Suggest turns them into suggestions in a review file and leaves your document alone, Edit makes the change. Everything
  one run changes is a single undo step, and Ctrl+J opens the Agent panel.
- **Use LeafWorks from a script.** LeafWorks.exe export, check, renumber, package and pdf merge, split,
  pages, text, fill, info, stamp, sanitize and export-images run with no window. A command exits 0 when
  it is all right, 1 when it found something to fix (a broken reference makes check name the paragraph and the line),
  and 2 when it could not run.

### Templates and guided documents

- **Start from a template.** Guide, SOP, OPORD, Minutes, Memo and Mod readme are in the Library, and each one
  exports to a PDF that passes the checks. Save any document as a template of your own, with its figures.
- **Write a publication by answering questions.** Library > Templates > Guided has a training guide, qualification
  guide, SOP, battle drill, MFR, OPORD, WARNO and storyboard. LeafWorks asks for each part in plain words, shows how a
  finished example wrote it, and builds the document as you answer, with the numbering, header and standard
  paragraphs done for you. Start from copies a finished example instead.
- **Kit checks.** Documents made this way are checked as you write: unanswered questions and paragraph numbering are
  listed in Preflight, along with long sentences and terms used before they are defined.

### With the other Works apps

- **Minutes and pictures.** A transcript sent from VoxWorks opens as new minutes. Frames from RoadWorks and
  stills from ClipWorks go into your open document as figures. This works with or without BaseWorks.
- **One work folder.** When BaseWorks installed LeafWorks, new documents go in its work folder.

### Install and first run

- **Open files and links.** Open a Markdown file, a PDF or a package with LeafWorks from Explorer, drop it on the
  window, or follow a link that names a document and a paragraph. Starting LeafWorks again while it runs hands the
  files to the window that is open.
- **A first run that gets you started.** Pick your name and color, read a short tour, and open a sample guide that is
  copied into your work folder. Settings has a General tab for your profile and your work folder. The tour and this
  list are always in the command palette (Ctrl+K).

### Review

- **Comment and suggest.** Comment on any text and answer in threads. Switch to Suggest and your edits become
  suggestions others accept or reject from the text or the Suggestions list (Alt+F8 goes to the next one). Mention
  @claude or @codex in a comment to have an AI app answer in the thread.
- **Compare versions.** Compare two versions side by side and turn the differences into suggestions. Activity shows
  what each AI app run changed, with one button to undo it.

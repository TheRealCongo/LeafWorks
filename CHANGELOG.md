<!--
People see the newest section the first time they open an update, and a new install gets the welcome tour instead
(WELCOME.md). The release workflow uses the section for the tag's version as the GitHub release notes and fails
without one. Write plain words: a few short lines on what changed for them, with no internal names (code, files,
branches). Each section starts with "## <version>".
-->
# Changelog

What changed in each version of LeafWorks, in plain language.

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

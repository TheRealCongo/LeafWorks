---
title: Bifrost Studio User Guide
cover_title: BIFROST STUDIO | USER GUIDE
cover_subtitle: How-To Guide
authority: A user guide for Bifrost Studio, the non-linear video editor for Windows. It describes version 0.1.0 as of 14 October 2026. Labels, ranges, and messages were checked against the program itself; where a later version differs, the program is correct.
date: 14 October 2026
pdf_subject: How to install Bifrost Studio and use every page, tool, and setting, from importing footage to delivering the finished file
author:
---

# Preface

P-1. **Purpose.** This guide shows how to install Bifrost Studio and use it, from importing footage to delivering the finished file.

P-2. **Scope.** It covers the installer and the optional AI models, the window and project files, each of the eight pages (Media, Photo, Cut, Edit, Graphics, Color, Audio, and Deliver), the AI tools that run on your own computer, and connecting an AI agent to help you edit.

P-3. **How to read it.** Chapter 1 gets you started. Chapters 2 through 9 each cover one page, in the order the page tabs appear. Chapter 10 collects the AI tools and agents. Appendix A lists every default shortcut, and Appendix B covers problems and known limits.

P-4. **Conventions.** This guide uses the following conventions:

- On-screen labels are written the way the program shows them, often in capitals, such as ADD TO RENDER QUEUE.
- A path through menus uses ">", such as right-click > Clean up audio....
- A setting written as "0 to 100 (20)" has that range and starts at 20.
- Shortcuts are the defaults. If you change them (paragraph 1-23), your keys will differ.

# Introduction

I-1. **What Bifrost Studio is.** Bifrost Studio is a non-linear video editor. One project holds your media, timelines, titles, grades, and mix, and every page works on the same project. It runs on Windows and keeps your media where it is; projects refer to files rather than copying them.

I-2. **The eight pages.** The page tabs run along the bottom of the window. Each page is a different view of the same project, so you can move between them at any time. Table I-1 shows where each job is done:

<!-- widths: 14 12 74 -->
| Page | Keys | What you do there |
| --- | --- | --- |
| Media | Shift+1 | Browse drives, copy camera cards, preview and log footage, organize bins, transcribe, find people, search the pictures. |
| Photo | Shift+2 | Adjust, rate, and export still photos. |
| Cut | Shift+3 | Assemble an edit quickly from source clips or a source tape. |
| Edit | Shift+4 | Full editing: trimming, effects, titles, keyframes, speed, multicam, compound clips, subtitles. |
| Graphics | Shift+5 | Build titles and graphics from nodes: text, shapes, particles, 3D layers, planar tracking. |
| Color | Shift+6 | Grade with nodes, wheels, curves, qualifiers, windows, tracking, AI mattes, and scopes. |
| Audio | Shift+7 | Mix sound: faders, pan, effects, buses, voiceover, sound library, text to speech. |
| Deliver | Shift+8 | Render files with presets and a render queue. |
Table: Table I-1. The pages and what each is for.

I-3. **What you see is what you render.** The viewers show the same picture the render writes, with the same colour handling. A few effects that build each frame from several others show in the viewer only when playback is stopped: frame blend and optical flow speed changes, temporal noise reduction, and motion blur. Renders always include them.

I-4. **Nothing is final until you save.** Almost every action can be undone with Ctrl+Z, including the AI tools. Bifrost Studio does not save automatically, so save often (paragraph 1-21).

I-5. **What you need.** Windows 10 or 11, 64-bit, and an internet connection to install and update. A graphics card helps playback, effects, and the AI tools. The AI tools are optional; editing, grading, mixing, and delivery work without them.

# Chapter 1 - Getting Started
<!-- header: Install and Setup -->

Install the program, choose the AI models you want, and learn the window, projects, and settings.

## Section I - Install Bifrost Studio

1-1. **Before you start.** Bifrost Studio comes as Bifrost-Studio-Setup.exe, a small setup program that downloads the program itself (about 230 MB) from Bifrost Studio's releases on GitHub. ffmpeg, which reads and writes the media, comes with it, so nothing else needs installing. The README.txt beside the program has a short quick start and the third-party licences; this guide covers everything else.

1-2. **Start the installer.** Run Setup and let it download:

- Run Bifrost-Studio-Setup.exe. Windows may warn that the program is unrecognized, because it is not code-signed. Choose More info, then Run anyway.
- Setup downloads the newest version, checks every part against its checksum, and unpacks it to a temporary folder. If the download fails or arrives damaged, Setup says so; check the internet connection and run it again.
- The installer window opens. When you finish or cancel, Setup removes its temporary folder.

1-3. **Installer settings.** Work down the window, then press INSTALL. Table 1-1 lists each part:

<!-- widths: 24 76 -->
| Part | What to set |
| --- | --- |
| INSTALL LOCATION | The folder to install in. The default is your own Programs folder (%LOCALAPPDATA%\Programs), which needs no administrator rights. BROWSE... picks another. The line below shows the final path; a Bifrost Studio subfolder is added unless the folder already has that name. |
| SHORTCUTS | Desktop shortcut and Start menu shortcut, both ON at first. |
| AI MODELS (OPTIONAL) | Closed at first. Click the heading to open it and tick the models you want (paragraph 1-4). |
| CANCEL and INSTALL | CANCEL closes the installer. INSTALL copies the program; every control locks while it runs. |
Table: Table 1-1. Installer settings.

1-4. **Choose AI models.** Each AI tool (Chapter 10) needs an open-source model, about 1.3 GB for all nine. The installer first checks this computer (Checking this computer...), then sets the list as follows:

- Models this computer can run start ticked.
- Models it cannot run are greyed out, with the reason shown in place of the size.
- Models already on this computer show Already installed and stay ticked.
- The summary line shows how many models will download and their total size, or None to download.
- Untick any you don't want. A tool whose model you left out offers the download the first time you use it.

1-5. **Finish.** The progress bar shows Copying..., Making shortcuts..., and then each model as it downloads. When it is done, the installer shows Installed. Opening Bifrost Studio... and the installed copy starts. If a model fails to download, the installer names it, waits about four seconds, and opens the program anyway; that tool offers the download later.

1-6. **Installer errors.** Table 1-2 lists the installer's error messages and what to do about each:

<!-- widths: 48 52 -->
| Message | What to do |
| --- | --- |
| Choose a full folder path, such as C:\Users\you\AppData\Local\Programs. | Type or browse to a complete path that starts with a drive letter. |
| Choose a folder outside the one this copy is running from. | Pick another folder; Setup's temporary folder can't be the install folder. |
| Bifrost Studio cannot write there. Choose a folder of your own (such as the suggested one), or run it as administrator to install for everyone. | Pick a folder you own, or run the installer as administrator. |
Table: Table 1-2. Installer errors.

1-7. **Scripted install.** To install without the installer window, for example on several computers, run Bifrost-Studio-Setup.exe from a command prompt with these options; Setup shows only its download progress:

- --install-to="D:\Apps" sets the install folder and starts the install.
- --no-shortcuts skips both shortcuts.
- --models=all, --models=none, or a list such as --models=yunet,esrgan picks the models. The default is none. The model keys are in Table 10-1.
- A scripted install does not check the hardware before it downloads. If the download or the install fails, Setup exits with code 1.

1-8. **Remove it.** Delete the install folder and its shortcuts. Downloaded AI models are kept separately, in %APPDATA%\bifrost-studio\models; delete that folder too if you want them gone. Your saved projects and media are not touched.

## Section II - First Start and the System Check

1-9. **First start.** The window opens maximized (it can be made no smaller than 1180 x 720) with a new project named Untitled Project on the Edit page. Later starts open on the last page you used. Once you have recent projects, the Project Manager opens at start (paragraph 1-17).

1-10. **System check.** On first start, Bifrost Studio reads this computer's graphics card, its WebGPU support, memory, and processor, and shows a SYSTEM CHECK popup:

- The report lists Graphics, Memory, and Processor, then either the AI tools this computer can't run, each with a plain reason, or All the AI tools can run on this computer.
- It reads only what Windows reports. Nothing leaves the computer.
- It appears again only if the graphics card, its WebGPU support, or the memory changes.
- To see it at any time, open Settings. CHECK AGAIN runs it again.
- Each tool's requirements are in Table 10-2.

1-11. **If ffmpeg is missing.** A FFMPEG NOT FOUND popup means the copy of ffmpeg included in resources\bin is missing or damaged. Reinstall, or install ffmpeg on the PATH (or set BIFROST_FFMPEG and BIFROST_FFPROBE to the two programs), then restart.

## Section III - The Window

1-12. **Top bar.** From left to right, the top bar holds:

- The BIFROST STUDIO name.
- Panel tabs for the current page. A lit tab means the panel is shown; click it to hide or show that panel (Table 1-3).
- Readouts for PROJECT (the name, with an asterisk when there are unsaved changes), TIMELINE, FORMAT (width, height, and frame rate, such as 1920 1080 30), and TIMECODE. Timelines start at 01:00:00:00.

<!-- widths: 16 84 -->
| Page | Panels you can show or hide |
| --- | --- |
| Media | MEDIA STORAGE, METADATA |
| Photo | PHOTO POOL, INSPECTOR, ALBUM |
| Cut | MEDIA POOL |
| Edit | MEDIA POOL, EFFECTS, INDEX, SOURCE, INSPECTOR (EFFECTS and INDEX start hidden) |
| Graphics | INSPECTOR, NODES |
| Color | GALLERY, NODES, CLIPS, SCOPES |
| Audio | METERS, MIXER, INSPECTOR |
| Deliver | RENDER SETTINGS, RENDER QUEUE |
Table: Table 1-3. Panels on each page.

1-13. **Bottom bar.** The bottom bar is the same on every page:

- Left: NEW (Ctrl+N), OPEN (Ctrl+O), SAVE (Ctrl+S), IMPORT (Ctrl+I), Undo, and Redo.
- Centre: the page tabs MEDIA, PHOTO, CUT, EDIT, GRAPHICS, COLOR, AUDIO, and DELIVER (Shift+1 to Shift+8). Hover over a tab to see its shortcut.
- Right: SNAP (snapping, N), LINK (linked selection, Ctrl+Shift+L), then icons for Keyboard customization, Project manager, and Settings.

In a window narrower than about 1500 pixels, NEW, OPEN, SAVE, and IMPORT show their icons only; hover over one to see its name.

1-14. **Messages.** Short messages appear at the bottom of the window for a few seconds, such as Project saved or Nothing to undo. This guide quotes them where they tell you something useful.

1-15. **Undo.** Ctrl+Z undoes and Ctrl+Shift+Z or Ctrl+Y redoes, up to 150 steps. Undo covers timelines, title and graphics comps, grades, tags, bins, smart bins, groups, and people, and each clip's rating, flag, colour, notes, logging fields, name, and transcript. Removing clips from the media pool can be undone too. AI tool results are ordinary edits, so Ctrl+Z undoes them too. Opening or creating a project clears the history.

1-16. **Cinema viewer and shortcuts.** Press P or Ctrl+F to fill the window with the page's viewer; P or Escape returns. Shortcuts do not work while you type in a text field or while a dialog is open. Appendix A lists every default.

## Section IV - Projects

1-17. **Project Manager.** The folder icon in the bottom bar opens the PROJECT MANAGER:

- Up to 24 recent projects, each card showing the name, file path, format, number of timelines and clips, and when it was last saved. The open project is marked OPEN.
- A project whose file has moved or been deleted shows File missing.
- Right-click a card for Reveal in Explorer or Remove from list.
- Buttons: CONNECT AI AGENT... (paragraph 10-14), EXPORT ARCHIVE... (paragraph 1-20), OPEN..., and NEW PROJECT.

1-18. **New project.** NEW, Ctrl+N, or NEW PROJECT starts a project named Untitled Project at 1920 x 1080, 30 fps, and 48 kHz audio. It has one timeline, Timeline 1, with the tracks Video 1, Video 2, Audio 1, and Audio 2, and one bin, Master. If the open project has unsaved changes, you are asked to save it first.

1-19. **Save and open.** Projects are .bfproj files. Ctrl+S saves. The first save, and Save As (Ctrl+Shift+S), ask where to save, and the project takes its name from the file name. Ctrl+O opens a project. The project file refers to your media where it is; it does not copy it.

1-20. **Archive a project.** EXPORT ARCHIVE... copies the project and everything it uses into one folder named after the project, ending in .bfarchive. It holds the project file plus media and luts folders. Use it to move a project to another computer or to store a finished job. An archive opened from a new location relinks itself.

1-21. **No autosave.** Bifrost Studio does not save automatically or keep backups. Save often. If you close the window with unsaved changes, UNSAVED CHANGES offers CANCEL, DON'T SAVE, and SAVE.

## Section V - Settings, Shortcuts, and Updates

1-22. **Settings.** The gear icon opens SETTINGS. Press APPLY to keep changes; the accent colour changes as soon as you pick it. Table 1-4 lists the sections:

<!-- widths: 24 76 -->
| Section | Settings |
| --- | --- |
| ACCENT COLOUR | Eight swatches (orange is the default) and a Hue slider, 0 to 359. Saved for you on this computer, not in the project. |
| PROJECT FORMAT | Resolution: 1920 x 1080, 3840 x 2160, 2560 x 1440, 1280 x 720, 1080 x 1920, or 1080 x 1080. Timeline fps: 23.976, 24, 25, 29.97, 30, 50, 59.94, or 60. Frame rate is locked once the timeline has clips. |
| COLOR MANAGEMENT | Color science and Output space (paragraph 7-30). Each clip's input space is set from the media pool. |
| SYSTEM CHECK | The hardware report and CHECK AGAIN (paragraph 1-10). |
Table: Table 1-4. Settings.

1-23. **Change a shortcut.** The key icon opens KEYBOARD CUSTOMIZATION:

- Click a shortcut, then press the new keys. The button reads PRESS KEYS... while it waits.
- Backspace clears the shortcut. Escape cancels.
- If the keys belong to another action, they move to this one and the other action is cleared.
- Changed shortcuts show in the accent colour with a RESET button. RESET ALL restores every default; DONE closes.
- Ctrl+Y (redo), Ctrl+F (cinema viewer), and Escape (leave the cinema viewer) are fixed and cannot be changed.

1-24. **Updates.** Each time it starts, Bifrost Studio checks its releases on GitHub for a newer version. Only the release list is downloaded; nothing about you or your projects is sent. What happens next:

- With no newer version, or no internet connection, nothing shows and the program works as usual.
- When a newer version changes only the program itself, it downloads in the background (usually under 10 MB) and is checked against its checksum. UPDATE READY appears in the bottom bar; press it, then RESTART, to use the new version. You are asked about unsaved changes first. If you carry on instead, the update is applied the next time you start.
- When a newer version also needs a new runtime or ffmpeg, or your account can't change the install folder, UPDATE AVAILABLE appears instead. DOWNLOAD SETUP downloads the newest Setup in your browser; close Bifrost Studio, run Setup, and install to the same folder.

# Chapter 2 - The Media Page
<!-- header: Import and Organize -->

Browse your drives, copy camera cards, preview and log footage, and organize the media pool.

2-1. **Layout.** The Media page (Shift+1) has four panes, shown in Figure 2-1: MEDIA STORAGE for browsing folders, the VIEWER, METADATA for the clip you are looking at, and the MEDIA POOL, which holds the project's media. MEDIA STORAGE and METADATA can be hidden from the top bar.

![Figure 2-1. The Media page with a sample folder open in MEDIA STORAGE.](figures/page-media.png){width=100}

## Section I - Media Storage

2-2. **Browse.** The left column lists places: Videos, Desktop, Pictures, Music, Home, and each drive. The path above the file list shows where you are; click any part of it to go there, or use the Up button. The list shows folders and media files only, with NAME, TYPE, and SIZE.

2-3. **Preview and add.** Use the storage list as follows:

- Click a file to preview it in the viewer and see its metadata. Ctrl+click selects more files.
- Double-click a folder to open it, or a file to add it to the media pool.
- Drag files onto the media pool to add them.
- ADD TO MEDIA POOL adds the selected files. ADD FOLDER adds every media file in the open folder.

2-4. **Copy a camera card.** CLONE copies the open folder, such as a camera card, to another folder or drive and checks every copy against its original. It reports how many files were copied and verified, lists any that failed, and writes the checksums to bifrost-clone.md5 in the copy. HIDE closes the progress window while it works.

## Section II - Viewer and Metadata

2-5. **Viewer.** The viewer plays the clip you clicked in storage or the pool. Its controls are previous frame, play/pause (Space), next frame, IN (I), OUT (O), and SUBCLIP. Set an in and out point, then press SUBCLIP to add that part to the media pool as a new clip. A still image starts with in at 0 and out at 5 seconds.

2-6. **Metadata.** METADATA shows the file's details: name, type, path, duration, resolution, frame rate, codecs, format, size, bit rate, created date, and Preview, which says whether the viewer plays the file directly or from a proxy (paragraph 2-14). For clips in the pool you can also log the following:

- CLIP: a star rating and notes.
- SHOT AND SCENE: Scene, Shot, Take, Camera, Description, Keywords, and Comments. The pool's search and smart bins find these.
- Clip color and Flag, each with 16 colours (Table 2-3).
- An offline clip shows a banner with RELINK... (paragraph 2-13).

## Section III - Media Pool

2-7. **Bins.** The bin list sits at the left of the pool. Master holds every clip not in another bin. Work with bins as follows:

- + NEW BIN adds a bin.
- Right-click a bin to rename or delete it. Master cannot be deleted; a deleted bin's clips move to Master.
- Drag clips onto a bin to move them there.
- Imported clips go into the selected bin, or into Master when a smart bin is selected.

2-8. **Smart bins.** A smart bin lists every clip that matches its rules; it does not hold clips itself. + NEW SMART BIN opens the rules: Name, Media type, Rating at least, Name or metadata contains, Flag, and Clip color. Name or metadata contains takes one piece of text and matches clips whose name or logged metadata contain it. Double-click a smart bin to edit its rules; DELETE removes it. Facial recognition makes a smart bin for each person (paragraph 2-18).

2-9. **Search.** The search box (Search clips and metadata) filters the open bin by clip name and logged metadata. IN PICTURES searches what is in the pictures instead (paragraph 2-19).

2-10. **Import.** Use IMPORT, Ctrl+I, or drag files from Explorer onto the pool. The import dialog can show Media, Camera RAW, or All files. A file already in the same bin is not added twice.

2-11. **Badges.** Thumbnails carry the badges in Table 2-1:

<!-- widths: 22 78 -->
| Badge | Meaning |
| --- | --- |
| VID, AUD, IMG | Video, audio, or still image. |
| MC and a number | A multicam clip and its number of angles. |
| CMP | A compound clip, a timeline used as one clip. |
| +A | A video clip synced to separately recorded sound. |
| 3D | A stereo 3D pair. |
| OFFLINE | The file can't be found. Relink it (paragraph 2-13). |
| DECODING | A camera RAW photo is being decoded. |
| PROXY | A playback copy is being made (paragraph 2-14). |
| ERROR | The file could not be read. |
Table: Table 2-1. Media pool badges.

2-12. **Right-click a clip.** Select one or more clips and right-click for the entries in Table 2-2:

<!-- widths: 40 60 -->
| Entry | What it does |
| --- | --- |
| Clip color... and Flag... | Mark the clips with a colour (Table 2-3). |
| Relink selected clips... | Find files that have moved (paragraph 2-13). |
| Find people (facial recognition) | Name who appears in the clips (paragraph 2-18). |
| Scene cut detection (make subclips) | Add each shot of a clip as a subclip (paragraph 2-15). |
| Create multicam clip (sync by in point) or (sync by audio) | Group camera angles into one multicam clip (paragraph 5-32). |
| Transcribe audio, Open transcription, Clear transcription | Speech to text (paragraph 2-17). |
| Create stereo 3D clip and Split stereo 3D clip | Pair or unpair left and right eye clips (paragraph 2-16). |
| Auto sync audio based on waveform and Unsync audio | Pair camera clips with separately recorded sound (paragraph 2-16). |
| Open compound clip timeline | Open a compound clip to edit inside it (paragraph 5-36). |
| Input color space... | The camera colour space of the clip (paragraph 7-31). |
| Reveal in Explorer | Show the file in Explorer. |
| Rename clip | Rename the clip in the project. The file keeps its name. |
| Generate proxy or Rebuild proxy | Make a playback copy of a video clip (paragraph 2-14). |
| Remove from media pool | Take the clip out of the project, and off any timeline that uses it (Delete after clicking the pool). The file is not deleted. |
Table: Table 2-2. The media pool's clip menu.

<!-- widths: 18 82 -->
| Kind | Colours |
| --- | --- |
| Clip color | Orange, Apricot, Yellow, Lime, Olive, Green, Teal, Navy, Blue, Purple, Violet, Pink, Tan, Beige, Brown, Chocolate |
| Flag | Blue, Cyan, Green, Yellow, Red, Pink, Purple, Fuchsia, Rose, Lavender, Sky, Mint, Lemon, Sand, Cocoa, Cream |
Table: Table 2-3. Clip colours and flag colours.

## Section IV - Media Tasks

2-13. **Relink offline media.** When a file moves, its clips show OFFLINE in the pool and MEDIA OFFLINE in red in the viewer and on the timeline. To relink, select the clips, right-click, choose Relink selected clips..., and pick a folder. Bifrost Studio looks for files with the same names in that folder and up to eight folder levels below it.

2-14. **Proxies.** Video the viewer can't play directly gets a proxy automatically: a smaller H.264 copy, 720 lines or fewer, used only for playback. Renders read the original file. Camera RAW photos are decoded once into a full-quality copy, which both the viewer and renders use. Generate proxy or Rebuild proxy makes a proxy by hand. The Preview row in METADATA shows Direct, Proxy, or Building proxy.

2-15. **Split footage into shots.** Scene cut detection (make subclips) finds the cuts inside a clip and adds each shot to the pool as a subclip named after the clip, such as name shot 01. To split a clip that is already on the timeline, use the timeline's Scene cut detection (split clip) instead (paragraph 5-17).

2-16. **Sync sound and stereo pairs.** These menu entries pair clips:

- Auto sync audio based on waveform: select camera clips and the separately recorded sound, then run it. Each camera clip is paired with the recording whose sound matches its own, and shows +A. Unsync audio removes the pairing.
- Create stereo 3D clip (first selected = left eye): select exactly two video clips, the left eye first. If the eyes differ in size or frame rate, you are warned, but they are paired anyway. Split stereo 3D clip separates them.
- A stereo pair takes one grade for both eyes. Convergence is set in the Edit page inspector (paragraph 5-22), the viewers can show either eye or both (paragraph 5-4), and the Deliver page chooses how to write it (Table 9-3).

2-17. **Transcribe speech.** Speech to text runs on your computer:

- Select clips, right-click, and choose Transcribe audio. The first time, Bifrost Studio offers to download the speech model (574 MB). A TRANSCRIBING window shows progress.
- Open transcription opens the TRANSCRIPTION window. The words appear in paragraphs, with a new paragraph after a pause of more than 1.5 seconds, each starting with its timecode.
- Click a word to select it, or drag across words to select a passage. Type in Search the transcript and press Enter to find words; press Enter again for the next match.
- INSERT puts the selected words' part of the clip into the timeline at the playhead. APPEND adds it to the end. A tenth of a second is kept either side of the words.
- Clear transcription removes the words from the clip. Transcribing from the pool detects the language automatically.

2-18. **Find people.** Facial recognition names who appears in which clips:

- Select clips, right-click, and choose Find people (facial recognition). A FACIAL RECOGNITION window shows progress.
- PEOPLE FOUND lists each person with a face picture, the number of clips, and how often they were seen. Type a name for each, then press APPLY.
- Their clips get a people tag, and each person gets a smart bin. Names are remembered for the next search.
- If no one is found, the message reads No faces found that are large enough to recognise.

2-19. **Search the pictures.** Object search finds moments by describing what is in the picture:

- Type a description in the pool's search box, such as a red ball, then press IN PICTURES.
- The first search of each clip learns what is in it (Learning what's in the clips (once per clip)...). Later searches are quick.
- The results window lists the best matches first, up to 12, with a frame and timecode for each. Click one to open the clip at that moment in the viewer.
- It finds things that fill much of the picture, such as a map, a face, or a field. Small or partly hidden things are often missed.

# Chapter 3 - The Photo Page
<!-- header: Still Photos -->

Adjust, rate, and export still photos without leaving the project.

3-1. **Layout.** The Photo page (Shift+2) works on the still images in the project. It has the PHOTO POOL (photos only), the VIEWER, the INSPECTOR, and the ALBUM strip along the bottom, shown in Figure 3-1. It reads JPG, PNG, TIFF, and WebP photos.

![Figure 3-1. The Photo page with a photo selected.](figures/page-photo.png){width=100}

3-2. **Look through photos.** Click a photo in the pool or the album to open it. The Left and Right arrow keys step through the album. Hold HOLD FOR ORIGINAL to see the photo without your changes. P or Ctrl+F fills the window with the photo.

3-3. **Adjust.** The INSPECTOR sliders change the photo; the original file is never changed. Drag a label sideways to adjust it and double-click it to reset; RESET returns the sliders to 0. Table 3-1 lists the sliders:

<!-- widths: 16 34 50 -->
| Section | Slider | Range |
| --- | --- | --- |
| LIGHT | Exposure | -4 to 4 (0) |
| LIGHT | Contrast, Highlights, Shadows | -100 to 100 (0) |
| COLOR | Saturation, Vibrance, Temperature, Tint | Centred at 0 |
Table: Table 3-1. Photo adjustments.

3-4. **Rate and filter.** Set a star rating under RATING, or press 0 to 5. The album's filter shows ALL PHOTOS or only those rated 1+ STARS up to 5+ STARS.

3-5. **Export.** Under EXPORT, set the Format (JPEG, PNG, TIFF, or WebP) and Size (Original size, or a long edge of 3840, 2048, or 1080 pixels), then:

- EXPORT PHOTO saves the open photo.
- EXPORT ALBUM saves every photo the album shows, so filter it first to export only your best.
- Both ask for a folder and name each file after the photo with _edit added, such as floor_edit.jpg.

# Chapter 4 - The Cut Page
<!-- header: Quick Assembly -->

Assemble an edit quickly: pick shots, place them, and trim later on the Edit page.

4-1. **Layout.** The Cut page (Shift+3) is built for speed, shown in Figure 4-1. The MEDIA POOL shows every clip in the project as large thumbnails. The VIEWER has three modes. Below it is a toolbar and two timelines: a thin overview of the whole edit (click it to jump, or drop clips on it) and a detail timeline that scrolls with the playhead.

![Figure 4-1. The Cut page in TIMELINE mode.](figures/page-cut.png){width=100}

## Section I - Viewer Modes

4-2. **Three modes.** The chips at the top of the viewer switch modes:

- SOURCE CLIP: click a clip in the pool to load it. Mark IN and OUT, then place it. Space, I, and O work on the source.
- SOURCE TAPE: every clip in the bin end to end, as one tape. Previous clip and Next clip jump between them, playback runs straight through, and clicking the bar jumps anywhere. Mark the part you want and place it.
- TIMELINE: the viewer plays the edit.

4-3. **What gets placed.** In SOURCE CLIP and SOURCE TAPE, the buttons place the viewer's clip between its in and out points (Nothing in the source viewer if there is none). In TIMELINE mode they place the clips selected in the pool (Select clips in the media pool). Double-clicking a pool clip always appends it to the end.

## Section II - Build the Edit

4-4. **Toolbar.** Table 4-1 lists the toolbar buttons:

<!-- widths: 26 74 -->
| Button | What it does |
| --- | --- |
| SMART INSERT (F9) | Inserts at the playhead and pushes later clips along. |
| APPEND (Shift+F12) | Adds to the end of the edit. |
| PLACE ON TOP (F12) | Places the picture on the first free track above the current shot. |
| OVERWRITE (F10) | Replaces whatever is at the playhead for the length of the clip. |
| CLOSE UP | Places a 150% close-up of the source over the current shot. |
| SOURCE OVERWRITE | Places the source on the track above, lined up by timecode with the shot under the playhead. Both must have timecode. |
| SPLIT CLIP (Ctrl+B) | Cuts the clips at the playhead. |
| RIPPLE DELETE (Shift+Del) | Deletes the selected clips and closes the gap. |
| TITLE | Adds a title at the playhead (Chapter 6). |
| DISSOLVE | Adds a one-second dissolve at the cut nearest the playhead. |
Table: Table 4-1. Cut page toolbar.

4-5. **More edits.** F11 (replace), Shift+F11 (fit to fill), and Shift+F10 (ripple overwrite) also work here (paragraph 5-7).

4-6. **Boring detector.** BORING DETECTOR marks shots that may slow the edit down. It asks for Mark shots longer than (seconds), default 10, and Mark jump cuts shorter than (seconds), default 0.5. It adds red Boring markers and yellow Jump cut markers, replacing any it added before, and reports how many it marked.

4-7. **Quick export.** QUICK EXPORT renders the whole timeline with a preset (paragraph 9-15). The timeline picker beside it switches timelines (paragraph 5-40).

# Chapter 5 - The Edit Page
<!-- header: Editing -->

Trim, layer, and finish the edit: effects, titles, keyframes, speed, multicam, compound clips, and subtitles.

5-1. **Layout.** The Edit page (Shift+4) has the MEDIA POOL, the SOURCE viewer, the TIMELINE viewer, the INSPECTOR, and the timeline across the bottom, shown in Figure 5-1. The EFFECTS library and the INDEX are hidden at first; show them from the top bar.

![Figure 5-1. The Edit page with a clip loaded in the source viewer.](figures/page-edit.png){width=100}

## Section I - Viewers

5-2. **Source viewer.** Double-click a clip in the pool to load it here. Its controls are previous frame, play/pause, next frame, IN, OUT, and SUBCLIP (Make a subclip from the in and out marks). An IN and OUT readout shows the marked range. On this page the I and O keys mark the timeline; use the IN and OUT buttons to mark the source.

5-3. **Timeline viewer.** The transport has the timecode, Go to start (Home), Previous frame (Left), Stop (K), Play/Pause (Space), Next frame (Right), Go to end (End), and Loop playback. The bar above it scrubs the timeline and shows the timeline's in and out range.

5-4. **Stereo viewing.** When the timeline holds stereo 3D clips, a menu appears at the top right of the viewer: 3D: LEFT EYE, 3D: RIGHT EYE, 3D: SIDE BY SIDE, 3D: TOP / BOTTOM, 3D: ANAGLYPH (COLOR), 3D: ANAGLYPH (MONO), and 3D: DIFFERENCE.

5-5. **Multicam viewer.** The SOURCE pane's MULTICAM chip shows every angle of the multicam clip under the playhead (paragraph 5-34).

## Section II - Place Clips

5-6. **What gets placed.** The edit buttons place the source viewer's clip between its in and out points. With nothing loaded there, they place the clips selected in the pool (Choose a clip in the media pool first). Clips go on the lowest video track and its paired audio track, and the playhead moves to the end of the new clip.

5-7. **Edit buttons.** Table 5-1 lists the edit buttons:

<!-- widths: 30 70 -->
| Button and key | What it does |
| --- | --- |
| Insert clip (F9) | Inserts at the playhead and pushes later clips on every track along. |
| Overwrite clip (F10) | Replaces whatever is at the playhead. |
| Place on top (F12) | Places the picture on the first free track above. |
| Append at end (Shift+F12) | Adds to the end of the timeline. |
| REPL, replace (F11) | Replaces the clip under the playhead, keeping its length. |
| FIT, fit to fill (Shift+F11) | Fills the timeline's in to out range, changing the source's speed to fit. |
| RIPL, ripple overwrite (Shift+F10) | Swaps the clip under the playhead for the source range and moves later clips to suit. |
Table: Table 5-1. Edit buttons.

5-8. **Edit messages.** Replace needs a clip under the playhead (No clip under the playhead to replace). Fit to fill needs timeline in and out points (Fit to fill needs timeline in and out points (I and O)).

5-9. **Drag and drop.** Drag clips from the pool or from Explorer onto the timeline to overwrite where they land. Hold Alt as you drop to insert instead.

## Section III - The Timeline

5-10. **Tools.** Table 5-2 lists the editing tools:

<!-- widths: 24 76 -->
| Tool | What dragging does |
| --- | --- |
| Selection (A) | Moves clips, which overwrite what they land on and can move to another track of the same kind. Dragging an edge trims it without moving neighbours. |
| Trim (T) | Dragging an edge ripples: later clips move with it. Dragging exactly on a cut rolls it. Dragging the upper half of a clip slips its contents; the lower half slides the clip between its neighbours. |
| Blade (B) | Click a clip to cut it there. A red line follows the mouse and snaps to the playhead. |
Table: Table 5-2. Timeline tools.

5-11. **Mouse.** Use the mouse on the timeline as follows:

- The wheel scrolls sideways, Ctrl+wheel zooms, and Alt+wheel scrolls through tracks.
- Click the ruler to move the playhead. Click empty space to park the playhead there.
- Drag on empty space to box-select. Ctrl or Shift keeps the existing selection, and Ctrl+click adds or removes one clip.
- Double-click a marker to edit it, or a compound clip to open it.

5-12. **Select and nudge.** Ctrl+A selects all, Escape deselects, and comma and period nudge the selected clips a frame left or right. Ctrl+C copies and Ctrl+V pastes at the playhead.

5-13. **Delete and split.** Delete (or Backspace) removes clips and leaves a gap. It acts on the panel you clicked last: if that was the media pool, the selected pool clips are removed from the project instead, and from the timeline too (you are asked first when they are in use, as for Remove from media pool). Shift+Delete removes them and closes the gap on unlocked tracks, unless another clip still sits in that span. Ctrl+B (or Ctrl+\) splits the selected clips at the playhead, or every clip on unlocked tracks if nothing is selected. D switches a clip off and on.

5-14. **Snapping and linking.** N switches snapping, which lines clips up with nearby edits and the playhead as you drag. Ctrl+Shift+L switches linked selection, which keeps a clip's picture and sound together.

5-15. **Tracks.** Each track header has these controls:

- Video and subtitle tracks: Lock track and Enable track.
- Audio tracks: Lock track, S (solo), and M (mute).
- Right-click a header for Add video track, Add audio track, Rename track, and Delete track. A timeline needs at least one track of each kind.
- The TRACK menu in the toolbar also adds tracks. The VIEW menu sets track height (small, medium, large) and shows or hides video thumbnails and audio waveforms.

5-16. **On the clip.** A selected clip has small square fade handles at its top corners; drag them to fade. An audio clip's volume line can be dragged up or down (-60 to 24 dB). Alt+click the line to add a volume keyframe; right-click it to delete one or all. Clip labels show a diamond when the clip is graded, FX when it has effects, its speed (such as 50%, -100%, or FREEZE), and MEDIA OFFLINE when its file is missing.

5-17. **Right-click a clip.** Table 5-3 lists the clip menu. Entries act on every selected clip when the clicked clip is part of the selection:

<!-- widths: 40 60 -->
| Entry | What it does |
| --- | --- |
| Split at playhead (Ctrl+B) | Cuts the clip at the playhead. |
| Clip color... | One of 16 colours (Table 2-3). |
| Scene cut detection (split clip) | Splits the clip at each cut in its footage. |
| Enable / Disable clip (D) | Switches the clip off or on. |
| New compound clip... | Makes the selected clips one clip (paragraph 5-36). |
| Link clips / Unlink clips | Joins or separates picture and sound. |
| Add cross dissolve at start or end | A dissolve on video, a crossfade on audio. |
| Change clip speed... | Speed and reverse (paragraph 5-30). |
| Keyframe curve editor... | Curves for this clip (paragraph 5-28). |
| Smart Reframe (follow faces) | Refits the shot to the frame, following faces (paragraph 10-6). |
| Super Scale... | Upscales the picture 2x, 3x, or 4x (paragraph 10-6). |
| Music Remixer (split into stems) | Splits music into drums, bass, other, and vocals (paragraph 8-16). |
| Clean up audio... | Noise, hum, sibilance, and level (paragraph 8-14). |
| Normalize audio levels... | Sets clip gain to a target peak (paragraph 8-15). |
| Freeze frame | Freezes the clip on one frame. |
| Fade in 1 s and Fade out 1 s | Quick fades. |
| Delete (Del) and Ripple delete (Shift+Del) | Removes the clip, leaving or closing the gap. |
Table: Table 5-3. The timeline's clip menu.

5-18. **Right-click empty space or the ruler.** Right-click empty timeline space for Add marker here, Add title here, Add solid color here, Add subtitle here, Create subtitles from audio..., Timeline transcription (text-based editing)..., Import subtitles (SRT)..., Export subtitles (SRT)..., Add video track, and Add audio track. Right-click the ruler to add a marker, or right-click a marker to edit, go to, or delete it, or delete all markers.

## Section IV - The Inspector

5-19. **Using the inspector.** Select a clip to inspect it (Select a clip to inspect it if none is). Each number row has a slider and a number box. Drag the label sideways to adjust it, and double-click it to reset. A diamond beside a row sets a keyframe (paragraph 5-27). Table 5-4 lists the sections:

<!-- widths: 20 80 -->
| Section | Settings |
| --- | --- |
| CLIP | How many clips are selected, the name (renames every selected clip), Start, Duration, and Source in. |
| TRANSFORM | Zoom 0.05 to 10 (1), Position X and Y (0), Rotation -360 to 360 (0), Opacity 0 to 100 (100), and Flip horizontal. CURVES opens the curve editor; RESET clears the section. |
| VIDEO FADES | Fade in and Fade out, in frames. |
| STEREO 3D | Stereo clips only (paragraph 5-22). |
| STABILIZATION | Video only (paragraph 5-21). |
| EFFECTS | Each effect on the clip (paragraph 5-26). |
| COMPOSITE | Composite mode: Normal, Add, Subtract, Multiply, Screen, Overlay, Hard light, Soft light, Lighten, Darken, Difference, Exclusion, Color dodge, or Color burn. |
| CROPPING | Crop left, right, top, and bottom, 0 to 50 (keyframes allowed), and Softness 0 to 30. |
| GENERATOR | The colours, shape, and size of a generator clip (paragraph 5-24). |
| TITLE | The text and style of a title (paragraph 6-12). |
| AUDIO | Clip gain dB -60 to 24 (0), Fade in, and Fade out, in frames. |
| SPEED | Speed and retiming (paragraph 5-30). |
| SUBTITLE | The subtitle's text (paragraph 5-38). |
Table: Table 5-4. Inspector sections.

5-20. **Easing.** The diamond sets a keyframe at the playhead. Right-click a lit diamond to choose how the move eases to the next keyframe: Linear, Ease in, Ease out, Ease in and out, or Hold.

5-21. **Stabilize shaky footage.** STABILIZATION smooths camera shake:

- Press STABILIZE. The status reads Analysing with a percentage, then the number of frames analysed.
- After analysis, choose a MODE (Perspective, Similarity, or Translation; Similarity is the default), CAMERA LOCK to hold the camera still, and ZOOM to fill the edges.
- Cropping ratio 0.5 to 1 (0.9), Smooth 0 to 1 (0.25), and Strength 0 to 1 (1) tune it.
- The ON/OFF chip compares the result with the original. Remove stabilization clears it.

5-22. **Stereo 3D.** For a stereo clip, Convergence (px), -200 to 200, moves the picture: positive values put it behind the screen. Swap eyes exchanges left and right.

## Section V - Effects, Transitions, and Generators

5-23. **The effects library.** Show EFFECTS from the top bar. Click an item to apply it to the selected clips, then tune it in the inspector. Table 5-5 lists the library:

<!-- widths: 22 78 -->
| Group | Items |
| --- | --- |
| VIDEO TRANSITIONS | CROSS DISSOLVE, DIP TO BLACK, DIP TO WHITE, WIPE, SLIDE, PUSH, WIPE RIGHT TO LEFT, WIPE TOP TO BOTTOM, WIPE BOTTOM TO TOP, BARN DOOR VERTICAL, BARN DOOR HORIZONTAL, IRIS, CLOCK WIPE, VENETIAN BLIND, and FADE IN AND OUT. |
| VIDEO EFFECTS | Blur, Light, Refine, Stylize, Warp, Color, Motion, and Key effects (Table 5-6). |
| AUDIO TRANSITIONS | CROSSFADE. |
| SUBTITLES | SUBTITLE, IMPORT SRT, and EXPORT SRT (paragraph 5-38). |
| TITLES | TEXT and LOWER THIRD (Chapter 6). |
| GENERATORS | SOLID COLOR, ADJUSTMENT CLIP, SMPTE COLOR BARS, GREY SCALE, FOUR COLOR GRADIENT, and WINDOW. |
Table: Table 5-5. The effects library.

5-24. **Generators and adjustment clips.** Generators are five-second clips placed at the playhead. Four Color Gradient sets a colour for each corner. Window sets a Shape (Circle or Square), Size (0.5), and Softness (0.15). Solid Color sets one colour. An ADJUSTMENT CLIP carries effects and a grade that apply to everything on the tracks below it; key effects can't go on one.

5-25. **Transitions.** A transition goes on the cut nearest the playhead on the selected clip's track and lasts one second. You can also add one from a clip's right-click menu or with DISSOLVE on the Cut page. Note the following:

- If the clips have no spare footage past the cut, both are trimmed to make room, with the message Clips trimmed by n frames to make room for the dissolve.
- A transition needs two clips that touch (A transition needs two clips that touch).
- Right-click a transition to change its type, set its duration (0.5, 1, or 2 seconds), or delete it.
- FADE IN AND OUT fades the selected clips in and out over half a second.

5-26. **Video effects.** Effects stack in order. Each has ON/OFF, Earlier, Later, and Remove effect in the inspector. Table 5-6 lists each effect's settings, with defaults in brackets:

<!-- widths: 22 78 -->
| Effect | Settings |
| --- | --- |
| Gaussian Blur | Radius 0 to 100 (20) |
| Directional Blur | Length 0 to 0.2 (0.03), Angle (0) |
| Zoom Blur | Amount 0 to 0.5 (0.15), Center X and Y (0.5) |
| Spin Blur | Angle 0 to 30 (5), Center X and Y (0.5) |
| Tilt-Shift Blur | Radius (30), Focus center (0.5), Focus width (0.12), Softness (0.2) |
| Glow | Threshold (0.7), Radius (40), Amount 0 to 3 (1) |
| Mist | Radius (40), Amount 0 to 1 (0.35) |
| Halation | Threshold (0.6), Radius (30), Amount 0 to 2 (0.6) |
| Sharpen | Radius (10), Amount 0 to 3 (1) |
| Film Grain | Amount 0 to 0.3 (0.06) |
| Vignette | Amount (0.6), Size (0.5), Softness (0.5) |
| Mosaic | Block size 0.005 to 0.2 (0.04) |
| Edge Detect, Emboss | Amount 0 to 4 (1) for Edge Detect; Emboss has no settings |
| Posterize | Levels 2 to 32 (5) |
| Scanlines | Amount (0.4), Line spacing (0.006) |
| Digital Glitch | Amount (0.5), Changes per second 0 to 30 (8), Bands 4 to 60 (20) |
| Chromatic Aberration | Amount 0 to 0.03 (0.006) |
| Blanking Fill | Aspect ratio 1 to 3 (2.39) |
| Lens Distortion | Distortion -0.5 to 0.5 (0.2) |
| Mirror | Axis: 0 vertical, 1 horizontal (0) |
| Kaleidoscope | Segments 2 to 16 (6), Angle (0) |
| Ripple | Amplitude (0.01), Wavelength (0.08), Speed (1) |
| Invert, Black and White, Sepia | Invert has no settings; Amount (1) and (0.8) |
| Tint, Duotone | Hue (30) and Amount (0.5); Shadow hue (220), Highlight hue (40), Amount (1) |
| Threshold, Solarize | Level (0.5); Threshold (0.5) |
| Camera Shake | Amount (0.02), Speed (2), Rotation (1) |
| Flicker | Amount (0.2), Speed (10) |
| Chroma Key | Key hue 0 to 360 (120), Tolerance (0.45), Softness (0.15), Spill removal (0.6) |
| Luma Key | Level (0.2), Softness (0.1), Key out: 0 dark, 1 bright (0) |
Table: Table 5-6. Video effects.

## Section VI - Keyframes and Curves

5-27. **Set keyframes.** Park the playhead and click a diamond to set a keyframe; move the playhead and change the value to add another. The value eases between them (paragraph 5-20).

5-28. **Curve editor.** CURVES in the inspector, or Keyframe curve editor... on the clip menu, opens KEYFRAME CURVES:

- Chips pick the property: Zoom, Position X, Position Y, Rotation, Opacity, Crop left, right, top, or bottom, or Volume (dB) for audio. Each shows its number of keys in brackets.
- Double-click the curve to add a key. Drag a key to move it; hold Shift to change only its value. Click empty space to move the playhead.
- Right-click a key for Linear, Ease in, Ease out, Ease in-out, Hold, Bezier (handles), or Delete keyframe. Bezier keys show two handles to drag.
- The footer shows the key's frame, value, and interpolation. Drag the header to move the panel; CLOSE shuts it.

## Section VII - Speed

5-29. **Clip speed.** Speed changes keep the clip's source range, so the clip gets longer or shorter and later clips on the track move to suit.

5-30. **Change the speed.** Use Change clip speed... (CHANGE CLIP SPEED: Speed (%), Reverse speed, APPLY) or the inspector's SPEED section:

- Speed (%) 1 to 10000, Reverse, and Freeze frame.
- Retime process: Nearest, Frame blend, Optical flow, or Optical flow (enhanced). Frame blend and optical flow frames show in the viewer when it is stopped, and always in the render.

5-31. **Speed points.** Speed points split a clip into sections, each with its own speed. Park the playhead inside the clip and press SPEED POINT AT PLAYHEAD. Each section is listed under RETIME with its timecode and speed; REMOVE deletes one and RESET clears them all. While a clip has speed points, the single Speed, Reverse, and Freeze controls are hidden.

## Section VIII - Multicam, Compound Clips, and Markers

5-32. **Build a multicam clip.** In the media pool, select two or more angles, right-click, and choose Create multicam clip (sync by in point) or Create multicam clip (sync by audio). Sync by audio lines the angles up by their sound; wait until the waveforms are ready (Waiting for audio waveforms; try again in a moment).

5-33. **Place it.** Place the multicam clip like any other. Angle 1 is used at first.

5-34. **Cut between angles.** Switch the SOURCE pane to MULTICAM. It shows every angle of the multicam clip under the playhead, each labelled with its number and name. The angle in the picture has an accent border and the angle in the sound a green border. Then:

- Choose SWITCH VIDEO, SWITCH AUDIO, or SWITCH BOTH.
- Play the timeline and click an angle, or press 1 to 9. Each switch cuts at the playhead.
- Park the playhead on a multicam clip if the viewer asks you to.

5-35. **Make a compound clip.** Select clips, right-click, choose New compound clip..., and name it. The clips become one clip on the timeline and one CMP item in the pool.

5-36. **Edit inside a compound clip.** Double-click it, or right-click and choose Open in timeline. The timeline picker shows the way back (Back to and the timeline name). Decompose in place puts the original clips back on the timeline. A compound clip can't contain itself.

5-37. **Markers.** M adds a blue marker at the playhead, and Shift+M adds one and opens it. The marker window (MARKER and its timecode) has Name, Notes, Duration (frames), and Color, with DELETE, CANCEL, and SAVE. Shift+Up and Shift+Down jump between markers. The INDEX panel lists every cut (EDITS: number, track, clip, start, duration) and every marker (MARKERS); click a row to jump there, or double-click a marker to edit it.

## Section IX - Titles, Subtitles, and Text-Based Editing

5-38. **Subtitles.** SUBTITLE in the effects library, or Add subtitle here on the timeline, adds a two-second subtitle at the playhead on a subtitle track. Type its text in the inspector, and trim the clip to set when it shows. IMPORT SRT and EXPORT SRT read and write subtitle files. Subtitles show as white text on a dark box near the bottom of the frame. The Deliver page burns them in or saves them as a file (paragraph 9-8).

5-39. **Subtitles from speech.** Create subtitles from audio... opens CREATE SUBTITLES FROM AUDIO:

- Language: Auto detect or one of 11 languages.
- Characters per line, 10 to 80 (42); Lines, Single line or Double line (double); Gap between (frames), 0 to 10 (2).
- CREATE transcribes any clips not yet transcribed, then turns the speech on the timeline's sound tracks into subtitles, breaking at pauses, sentence ends, and length.

5-40. **Timelines menu.** The timeline name button on the timeline viewer opens the timeline picker:

- The list of timelines; the open one is marked with a dot and compound clips start with CMP.
- New timeline, Duplicate timeline, Rename timeline, and Delete timeline. The last regular timeline, or one used as a compound clip, can't be deleted.
- Export timeline as EDL..., Final Cut Pro XML..., or OpenTimelineIO..., and Import timeline (EDL, FCPXML, OTIO)... (paragraph 9-17).
- Timeline transcription (text-based editing)... and Create subtitles from audio....

5-41. **Edit by text.** Timeline transcription (text-based editing)... shows the words spoken on the timeline's sound tracks in a TIMELINE TRANSCRIPTION window. Edit the cut by editing the text:

- Click a word to move the playhead there. Search the transcript finds words.
- Select words and press DELETE to ripple-delete them from the timeline.
- Set Pauses over (seconds, 1 at first) and press REMOVE SILENCES to ripple-delete every pause that long.
- SUBTITLES opens CREATE SUBTITLES FROM AUDIO (paragraph 5-39).

# Chapter 6 - The Graphics Page
<!-- header: Titles and Graphics -->

Build titles and motion graphics from nodes.

6-1. **Layout.** The Graphics page (Shift+5) edits the comp of one title or graphics clip: the selected one or, if none is selected, the top one under the playhead. It has the COMP VIEWER, the NODES graph, and the INSPECTOR, shown in Figure 6-1. With none, it offers CREATE TITLE AT PLAYHEAD.

![Figure 6-1. The Graphics page editing a title.](figures/page-graphics.png){width=100}

## Section I - Title and Graphics Clips

6-2. **Make a title.** Any of these makes one:

- CREATE TITLE AT PLAYHEAD on the Graphics page.
- TITLE in the Edit or Cut page toolbar.
- TEXT or LOWER THIRD in the effects library.
- Add title here on the timeline's right-click menu.

6-3. **What you get.** A new title is a five-second clip named Text on the first video track that is free for those five seconds; a track is added if none is. Its comp is a Text node (Your Title) wired into Output. On the timeline it is purple and marked T. LOWER THIRD adds a name and caption over a dark bar, ready to retype.

6-4. **Copies.** Splitting, copying and pasting, and Duplicate timeline each give the copy its own comp, so changing one does not change the other. Title and graphics clips are not graded on the Color page.

## Section II - Nodes

6-5. **Add nodes.** The buttons above the graph add nodes: BACKGROUND, TEXT, RECTANGLE, TRANSFORM, MERGE, ELLIPSE, POLYGON, PARTICLES, TRANSFORM3D, PLANARTRACK, and BLUR. They wire themselves in:

- TEXT, RECTANGLE, ELLIPSE, POLYGON, and PARTICLES are merged over the current result by a new Merge.
- BACKGROUND goes underneath.
- MERGE is added just before Output.
- TRANSFORM, BLUR, TRANSFORM3D, and PLANARTRACK are added after the selected node.

6-6. **Wire nodes.** Drag an orange output onto an input. Merge inputs are colour-coded: yellow is the background, green the foreground on top, and blue a mask in which the foreground shows. Click an input to disconnect it. Drag nodes to arrange them.

6-7. **Node menu.** Right-click a node for Rename node, Disconnect inputs, and Delete node. Delete or Backspace deletes the selected node and reconnects what was before it to what was after. Output can't be deleted; it is the comp's result, so connect the last node into it.

## Section III - Node Settings

6-8. **Inspector.** The inspector shows the selected node's name and the frame. Every number has a slider, a box, and a keyframe diamond; drag the label to adjust and double-click to reset. Every node except Output has DELETE NODE.

6-9. **Animate.** Park the playhead, click a diamond, then change the value at another frame. Values ease smoothly between keyframes. The bar under the viewer seeks within the clip and shows the keyframes, the selected node's in the accent colour.

6-10. **Shapes, transforms, and merges.** Table 6-1 lists these nodes' settings:

<!-- widths: 18 82 -->
| Node | Settings |
| --- | --- |
| Background | Color, Alpha 0 to 1 (1) |
| Rectangle | Color, Alpha (0.7), Center X and Y, Width and Height 0 to 2, Corner radius 0 to 1 |
| Ellipse | Color, Alpha, Center X and Y, Width and Height (0.3), Angle, Soft edge 0 to 0.2 |
| Polygon | Color, Alpha, Soft edge. Drag points in the viewer; Shift+click adds a point and Alt+click removes the nearest. At least three points. |
| Transform | Offset X and Y -2 to 2, Size 0 to 10 (1), Angle, Opacity |
| Merge | Apply mode (Normal, Screen, Multiply, Add, Overlay, Darken, Lighten), Blend 0 to 1, Mask (Show inside or Show outside) |
| Blur | Blur size 0 to 100 (pixels at 1080 lines) |
| Transform3D | Tilt (X), Turn (Y) (25), Roll (Z), Depth -2 to 10, Field of view 5 to 150 (40), Offset X and Y, Size. Shows the layer as a card in perspective. |
Table: Table 6-1. Shape, transform, and merge nodes.

6-11. **Particles.** PARTICLES emits sparks, dust, or snow. Its settings are Per second 0.1 to 400 (40), Life s (2), Emitter X and Y, Emitter width, Direction (-90, up), Cone (30), Speed (0.35), Gravity (0.15), Size and End size, Color and End color, Alpha, Blend (Glow (add) or Normal), Seed, and Pre-roll s (1). The particles are the same every time a frame is drawn, so scrubbing and the render match.

6-12. **Text.** The Text node's settings, shown in the Edit page inspector's TITLE section too, are listed in Table 6-2:

<!-- widths: 22 78 -->
| Group | Settings |
| --- | --- |
| Text | The words, Font (12 built in, plus installed fonts once you click the field), Bold, Italic, Color |
| Layout | Size 0.005 to 0.5 (0.09), Tracking -5 to 20, Line spacing 0.6 to 3 (1.15), Justify (Left, Center, Right), Center X and Y, Opacity, Write on 0 to 1 (1) |
| STROKE | Width 0 to 2, Color |
| DROP SHADOW | Opacity (0.35), Color, Offset X and Y, Blur (12) |
| BACKGROUND | Opacity (0), Color, Padding, Roundness |
Table: Table 6-2. Text settings.

6-13. **Title animation.** On the Edit page, the inspector's ANIMATION section adds ready-made moves: In and Out can be None, Fade, Slide up, Slide left, Zoom, or Typewriter, and Length (s) is 0.1 to 5 (0.5). The presets set keyframes, so after trimming the clip, pick the preset again to refit them. OPEN IN GRAPHICS opens the title on this page.

## Section IV - Graphics Tasks

6-14. **Mask a layer.** Wire an Ellipse or Polygon into a Merge's blue mask input, then set the Merge's Mask to Show inside or Show outside.

6-15. **Track a title to a surface.** PLANARTRACK makes a layer follow a flat surface in the footage:

- Place the title over the video, select the layer node, and add PLANARTRACK. Footage is filled in with the video under the title; check it and Starts at s.
- In the viewer, the footage shows under the comp with the region as a dashed outline. Drag inside the region to move it, or near a corner to resize it, so it covers a flat, textured surface.
- Press TRACK. It tracks the whole clip, with perspective, and reports Tracked n frames. The input follows the region.
- If the region has too little detail, the message says so; make it bigger or move it onto texture. Changing the region clears the track; CLEAR does too.

6-16. **3D layer.** Select the layer, add TRANSFORM3D, and set Tilt, Turn, Roll, Depth, and Field of view.

# Chapter 7 - The Color Page
<!-- header: Color Grading -->

Grade the picture with nodes, then match, track, and check it on the scopes.

7-1. **Layout.** The Color page (Shift+6) grades the selected video clip or, if none is selected, the top video clip under the playhead. It has the GALLERY, the VIEWER, the NODES graph, the CLIPS strip, the PRIMARIES pane, the palette, and the SCOPES, shown in Figure 7-1. Hold HOLD FOR UNGRADED to see the clip without its grade.

![Figure 7-1. The Color page with the primaries, curves, and parade scope.](figures/page-color.png){width=100}

## Section I - Nodes

7-2. **Which grade.** The graph selector picks which grade the nodes belong to:

- CLIP: this clip's own grade.
- GROUP PRE-CLIP: the group's grade, before each clip's grade.
- GROUP POST-CLIP: the group's grade, after each clip's grade.
- TIMELINE: the finished picture, after every clip, before titles burned in at delivery.

7-3. **Add nodes.** Nodes apply left to right. NODE (Alt+S) adds a node after the current one. Right-click a node for:

- Add parallel node (Alt+P): its mixer averages the parallel nodes.
- Add layer node (Alt+L): the top input wins where it applies.
- Add outside node (Alt+O): grades everything outside the current node's window, qualifier, or AI matte.
- Disable node or Enable node (Ctrl+D; double-click does the same), Reset node, and Delete node. A grade needs at least one node.

7-4. **Node tiles.** Tiles are numbered 01, 02, and so on. Letters show what each holds: W a window, Q a qualifier, T a track, LUT a LUT, S a shared node, and O an outside node. A dot marks a node that has been changed.

7-5. **Shared nodes.** Save as shared node names a node so other clips can use it; changes to any copy change them all. Add it to another clip from any node's menu (Add shared node: and its name). Unshare node makes a copy independent again.

7-6. **LUTs.** LUT on the node bar applies a .cube LUT to the node (Apply LUT to node). It starts in Bifrost Studio's LUT folder, then remembers the last folder you used. Clear LUT removes it.

7-7. **Versions.** The VERSION button keeps alternative grades for the same clip: Add version (copy of current), Rename version, and Delete version. The active one is marked with a dot.

7-8. **Reset.** Reset this grade returns the grade to a single, empty node.

## Section II - Primaries

7-9. **AUTO.** AUTO balances the node's input to a neutral grey. It reports Balanced to neutral grey, or The picture is too dark or bright to balance.

7-10. **PRIMARIES tab.** The top row has TEMP and TINT (-100 to 100), CONTRAST 0 to 3 (1), PIVOT (0.435), SAT, and HUE (50). Below are the LIFT, GAMMA, GAIN, and OFFSET wheels. Use them as follows:

- Drag inside a wheel to push the colour: red is up, green lower left, blue lower right. Double-click to reset.
- Drag the bar under a wheel to set its master level, or type the master, R, G, and B values.
- Each wheel has its own reset icon.

7-11. **LOG tab.** The SHADOW, MIDTONE, HIGHLIGHT, and OFFSET wheels work on bands of brightness, set by LOW RANGE (0.333) and HIGH RANGE (0.55).

7-12. **RGB MIXER tab.** RED, GREEN, and BLUE OUTPUT rows each mix the three inputs (-3 to 3). MONOCHROME uses the red row for all three, for black and white. PRESERVE LUMINANCE keeps the brightness.

7-13. **HDR tab.** Zones GLOBAL, DARK, SHADOW, LIGHT, and HIGHLIGHT are bands of brightness measured in stops around mid grey. Each has a colour wheel, EXP -4 to 4 (0), and SAT 0 to 2 (1). Double-click a wheel or slider to reset it.

## Section III - The Palette

7-14. **Curves.** CURVES has these modes:

- CUSTOM: Y, R, G, and B curves. Click to add a point; double-click or right-click to remove one. The end points move only up and down.
- HUE V HUE, HUE V SAT, HUE V LUM, LUM V SAT, and SAT V SAT change one property against another.
- WARPER: a mesh of 12 hues in 3 rings. Drag a point round to shift its hue (up to 30 degrees either way) or in and out to change saturation; double-click to reset it.
- Reset this curve clears the open curve.

7-15. **Qualifier.** The qualifier keys a colour so the node grades only that colour:

- Switch on QUALIFIER and pick the type: HSL, RGB, LUM, or 3D.
- Switch on PICK and click the colour in the viewer; Shift+click adds more.
- Fine-tune with the channel controls: HUE (CENTER, WIDTH, SOFT) and SAT, LUM, RED, GREEN, and BLUE (LOW, HIGH, SOFT).
- In 3D, click the colours to key and Alt+click colours to leave out; RADIUS and SOFT set the reach, and CLEAR starts again.
- HIGHLIGHT (Shift+H) shows the key; INVERT flips it.
- MATTE FINESSE cleans the key: CLEAN BLACK, CLEAN WHITE, and BLUR.

7-16. **Windows.** WINDOW limits a node to a shape: LINEAR, CIRCLE, POLYGON, CURVE, or GRADIENT:

- Drag the window in the viewer to move it, and use its handles to size and rotate it. On polygon and curve windows, Shift+click an edge to add a point and double-click a point to remove it.
- Settings: Size, Aspect, Pan, Tilt, Rotate, and Soft (0.03, or 0.3 for a gradient).
- The window list has ON/OFF, INVERT, and delete for each window.

7-17. **Magic Mask.** MAGIC MASK keys the node to an object you click. Press it, click the object in the viewer, and wait while it follows the object through the clip. The node then grades only the object. The matte shows in the window list as AI MAGIC MASK, with ON/OFF, INVERT, and delete. It works on clip grades only (Chapter 10).

7-18. **Depth.** DEPTH keys the node to a range of distance from the camera. Depth runs from 0 (farthest) to 1 (nearest); set Depth from (0.5), Depth to (1), and Depth soft (0.1). Shift+H shows the key. It works on clip grades only.

7-19. **Tracker.** TRACKER makes a window follow the picture. Add a window to the node, place it, then press TRACK forward or back (STOP halts it). The graph shows PAN, TILT, ZOOM, and ROTATE. If the track is lost, the message says Lost the track; move the window onto something with detail and try again. Clear the track removes it.

7-20. **Blur.** BLUR, SHARPEN, or MIST, with RADIUS 0 to 100 and AMOUNT 0 to 3, inside the node's key.

7-21. **Motion effects.** MOTION FX holds these effects:

- TEMPORAL NR: FRAMES EITHER SIDE (OFF or 2 to 5), LUMA, and CHROMA. It shows in the viewer when stopped.
- SPATIAL NR: MODE (FASTER or BETTER), RADIUS (SMALL, MEDIUM, or LARGE), LUMA, and CHROMA.
- BLEND: mixes some of the original picture back over the noise reduction.
- MOTION BLUR: MOTION EST. (FASTER or BETTER), MOTION RANGE, and AMOUNT, where 100 is a full-frame shutter. It shows in the viewer when stopped.

7-22. **Keyframes.** KEYFRAMES animates a clip grade. + STATIC adds a key that holds until the next; + DYNAMIC adds one that dissolves into the next, with LINEAR, EASE IN, EASE OUT, or EASE IN-OUT. Once a node has keys, editing it adds a key at the playhead.

7-23. **Face Refinement.** FACE on the node bar adds a Face node whose oval window follows the face, with skin smoothing. Grade it like any other node. It needs a video clip and the CLIP graph (Chapter 10).

## Section IV - Stills, Matching, and Groups

7-24. **Stills.** GRAB STILL (Ctrl+Alt+G) saves the current frame and its grade to the gallery. Stills are numbered 1.1, 1.2, and so on, with their timecode. Double-click a still to apply its grade, or right-click for Apply grade to current clip, Apply grade to all clips on timeline, or Delete still.

7-25. **Compare.** Click a still, then WIPE (Ctrl+W) to compare it with the current frame. The style can be HORIZONTAL, VERTICAL, or MIX; drag the wipe line in the viewer, and INVERT swaps the sides.

7-26. **Copy grades.** Ctrl+C copies the current grade, and Ctrl+V pastes it onto the selected clips. The equals key applies the previous clip's grade.

7-27. **Clips strip.** The CLIPS strip shows every clip on the timeline with its number, track, timecode, and a dot when graded. Click a clip to grade it; Ctrl+click selects several. Right-click for:

- Shot match to this clip: adds a Shot Match node to the other selected clips so their colour matches this one.
- Add into a new group..., Add into group:, and Remove from group. Clips in a group share the group's pre-clip and post-clip grades (paragraph 7-2).

## Section V - Scopes and Colour Management

7-28. **Scopes.** SCOPES shows PARADE, WAVEFORM (0 to 1023 scale), VECTORSCOPE (with colour targets and a skin line), HISTOGRAM, or CIE CHROMATICITY (with the Rec.709 and Rec.2020 gamuts).

7-29. **Inside a node.** Each node applies its controls in this order: balance, offset, lift, gain, gamma, contrast, saturation and hue, HDR zones, hue curves, warper, custom curves, then LUT.

7-30. **Colour management.** Set these in Settings > COLOR MANAGEMENT:

- Color science: Display referred (Rec.709), the default; Managed: Wide Gamut / Intermediate, which grades in a wide log working space; or ACEScct (ACES 1.3).
- Output space: Rec.709 Gamma 2.4 (default), sRGB, Rec.709-A (Apple), Gamma 2.2, Rec.2100 PQ (HDR, 203 nit white), or Rec.2100 HLG (HDR).

7-31. **Camera colour spaces.** Tell Bifrost Studio how each clip was shot: right-click it in the media pool > Input color space.... The choices are Rec.709 Gamma 2.4, sRGB, Sony S-Log3 / S-Gamut3.Cine, Panasonic V-Log / V-Gamut, ARRI LogC3 / Wide Gamut 3, Canon Log 3 / Cinema Gamut, Blackmagic Film Gen 5, Rec.2100 HLG, and Rec.2100 PQ (ST 2084).

7-32. **HDR.** For HDR delivery, choose a PQ or HLG output space. The Deliver page then recommends suitable codecs (paragraph 9-7).

# Chapter 8 - The Audio Page
<!-- header: Sound Mixing -->

Mix the sound: levels, pan, effects, buses, voiceover, sound effects, and generated speech.

8-1. **Layout.** The Audio page (Shift+7) has the METERS, an audio-only timeline, the MIXER, and the INSPECTOR, shown in Figure 8-1. The inspector sets the selected audio clip's Clip gain dB (-60 to 24), Fade in, and Fade out.

![Figure 8-1. The Audio page with an audio clip selected.](figures/page-audio.png){width=100}

## Section I - Meters and Toolbar

8-2. **Meters.** The meter bridge has stereo meters for each audio track, each submix bus, and the main bus (BUS 1), from 0 down to -60 dB, with a peak mark that holds for 1.5 seconds. Beside them are three readouts:

- Peak now and Peak max.
- Integrated (approx LUFS), the average loudness, which builds up only while the timeline plays. Online delivery usually targets about -14 LUFS. It is an estimate, not a certified loudness meter.
- RESET LOUDNESS clears the integrated value and the maximum peak.

8-3. **Toolbar.** The toolbar has the timecode, Go to start, Stop, Play/Pause, Loop, Selection (A), Razor (B), Split at playhead, the timeline picker, the record track menu and REC, SOUNDS, SPEECH, + AUDIO TRACK, and zoom.

## Section II - The Mixer

8-4. **Track strips.** Each audio track has a strip, from top to bottom:

- FX: opens the track's effects (paragraph 8-8). It lights when an effect is on.
- PAN: -100 (left) to +100 (right). Double-click to centre.
- M (mute) and S (solo). Renders follow them: muted tracks are left out, and when any track is soloed, only soloed tracks are rendered.
- Output: MAIN or a submix bus.
- The fader, -60 to +12 dB. Double-click it for 0 dB.

8-5. **Submix buses.** + SUB BUS adds a bus (SUB 1, SUB 2, and so on). Set a track's Output to the bus to route it there. A bus has FX, a fader, and meters, but no pan, mute, or solo. REMOVE deletes the bus and sends its tracks back to MAIN.

8-6. **Master.** BUS 1 is the main output, with FX and a fader.

8-7. **Signal order.** The preview and the render mix in the same order:

- Each track's clips are mixed together, then go through the track's FX, fader, and pan.
- A track routed to a bus is added to that bus, which then goes through the bus FX and fader.
- Everything reaches the main bus, then goes through its FX and the master fader.

## Section III - Audio Effects

8-8. **Effects window.** Click FX on any strip to open AUDIO FX for that track or bus. The sections run in order: equalizer, gate, compressor, echo, then reverb. Each has its own on/off switch, and every change can be undone.

8-9. **Equalizer.** Seven bands, each with its own on/off chip. Every band has Hz (20 to 20,000); the shelves and mid bands have dB (-18 to 18); the three mid bands have Q (0.1 to 10). A curve shows the result. Table 8-1 lists the bands:

<!-- widths: 30 30 40 -->
| Band | Starts at | On at first |
| --- | --- | --- |
| High pass | 80 Hz | No |
| Low shelf | 120 Hz | Yes |
| Low mid | 400 Hz | Yes |
| Mid | 1500 Hz | Yes |
| High mid | 5000 Hz | Yes |
| High shelf | 9000 Hz | Yes |
| Low pass | 16000 Hz | No |
Table: Table 8-1. Equalizer bands.

8-10. **Dynamics, echo, and reverb.** Table 8-2 lists the remaining effects, with defaults in brackets:

<!-- widths: 22 78 -->
| Effect | Settings |
| --- | --- |
| Gate / expander | Threshold dB (-45), Range dB (-40), Ratio (4), Attack ms (5), Release ms (120) |
| Compressor / limiter | Threshold dB (-18), Ratio (3), Attack ms (10), Release ms (150), Makeup dB (0), Knee (2.83) |
| Echo | Delay ms 10 to 1200 (250), Repeats 0 to 0.95 (0.4), Level (0.3). Three repeats, each quieter by the Repeats factor. |
| Reverb | Decay s 0.2 to 6 (1.6), Pre-delay ms (20), Damping (0.5), Level (0.25). Added on top of the dry sound. |
Table: Table 8-2. Dynamics, echo, and reverb.

## Section IV - Recording and Adding Sound

8-11. **Record a voiceover.** Record straight onto the timeline:

- Pick a track in the record menu (Track to record on) and press REC.
- Allow the microphone if Windows asks. The timeline plays from the playhead while you record.
- Press STOP. The take is saved as a FLAC file in Bifrost Studio's recordings folder, imported, and placed on the track at the starting point, and the playhead returns there. The message reads Recorded and the length.

8-12. **Sound library.** SOUNDS opens the SOUND LIBRARY:

- FOLDER... picks your folder of sound effects (remembered on this computer). Subfolders are included, up to 20,000 files.
- Type in Search sounds (words in any order); it matches words in file names and folder names and shows up to 300 results.
- The play icon listens. Choose the track in Place on, then press + to place the sound at the playhead.

8-13. **Text to speech.** SPEECH opens TEXT TO SPEECH:

- Type the words. Choose a Voice (0 to 903) and Speed (0.5 to 2).
- PREVIEW plays it. ADD AT PLAYHEAD places it on the first free audio track, adding a track if none is free.
- The voice speaks US English. The voice is not cleared for commercial use (paragraph 10-4).

## Section V - Cleaning Up Sound

8-14. **Clean up dialogue.** Right-click audio clips > Clean up audio... opens CLEAN UP AUDIO. Switch on the passes you want, then PROCESS:

- Noise reduction (on at first): Amount dB 3 to 40 (12) and Noise floor dB -80 to -20 (-50).
- Hum removal: Mains 60 Hz (Americas) or 50 Hz (Europe, Asia, Africa). It removes the hum and three harmonics.
- De-esser: Intensity 0 to 1 (0.5).
- Dialogue leveler: Max boost dB 3 to 30 (24) and Ignore below dB -60 to -20 (-38).
- It makes a cleaned copy of each clip's sound and switches the clips to it. Undo switches them back.

8-15. **Normalize.** Normalize audio levels... asks for a Target peak (dBFS), -1 at first, and sets each clip's gain so its loudest moment reaches that peak. Volume keyframes move together.

8-16. **Split music into stems.** Music Remixer (split into stems) separates a music clip into four new tracks, Drums, Bass, Other, and Vocals, with the same timing, and switches the original clip off. Mix the stems like any tracks, for example to lower the vocals under dialogue (Chapter 10).

8-17. **Crossfades.** Add crossfade at start or at end joins touching audio clips. Right-click a crossfade to set it to 0.5, 1, or 2 seconds, or delete it.

# Chapter 9 - The Deliver Page
<!-- header: Render and Export -->

Render the finished file, with presets, a render queue, and interchange with other editors.

9-1. **Layout.** The Deliver page (Shift+8) has RENDER SETTINGS, the VIEWER, a view-only TIMELINE, and the RENDER QUEUE, shown in Figure 9-1. The timeline's note shows the in and out range, if any. Settings are saved with the project.

![Figure 9-1. The Deliver page with the YOUTUBE 1080P preset.](figures/page-deliver.png){width=100}

## Section I - Render Settings

9-2. **Presets.** Pick a preset, then change anything you need; changing a setting by hand switches the preset to CUSTOM. Table 9-1 lists the presets:

<!-- widths: 24 76 -->
| Preset | Settings |
| --- | --- |
| YOUTUBE 1080P (default) | MP4, H.264, 1920 x 1080, High quality, AAC 320 kb/s |
| YOUTUBE 4K | MP4, H.264, 3840 x 2160, High quality, AAC 320 kb/s |
| VERTICAL 9:16 | MP4, H.264, 1080 x 1920, High quality, AAC 256 kb/s |
| H.265 MASTER | MP4, H.265, timeline resolution, Best quality, AAC 320 kb/s |
| PRORES 422 HQ | MOV, timeline resolution, PCM audio |
| DNXHR HQ | MOV, timeline resolution, PCM audio |
| WEBM VP9 | WebM, timeline resolution, High quality, Opus 192 kb/s |
| AUDIO WAV | Audio only, PCM |
| AUDIO MP3 | Audio only, MP3 320 kb/s |
Table: Table 9-1. Render presets.

9-3. **FILE.** Set the File name (the timeline's name at first), the Location (BROWSE), Render, and Range:

- Render: Single clip, or Individual clips, which writes one file per video clip, named from the file name plus the clip, each with its own linked sound and no transitions.
- Range: Entire timeline, or In/out range when in and out points are marked (I and O on any timeline page).

9-4. **VIDEO.** Export video switches the picture on or off. Table 9-2 lists the codecs and the containers each can use:

<!-- widths: 40 60 -->
| Codec | Format |
| --- | --- |
| H.264, H.265 / HEVC | MP4, MOV, MKV |
| AV1 | MP4, MKV, WEBM |
| VP9 | WEBM, MKV |
| Apple ProRes 422 HQ, Apple ProRes 4444 | MOV |
| DNxHR HQ | MOV, MXF |
| PNG, TIFF (16-bit), DPX (10-bit), or OpenEXR (float) image sequence | PNG, TIF, DPX, EXR |
Table: Table 9-2. Video codecs and formats.

9-5. **More video settings.** Depending on the codec, these also appear:

- Encoder: Software (best quality) or NVIDIA NVENC (fast), for H.264, H.265, and AV1, shown only when a test finds NVENC working on this computer.
- Resolution: the timeline's size, 3840 x 2160, 2560 x 1440, 1920 x 1080, 1280 x 720, 1080 x 1920 vertical, or 1080 x 1080 square. Clips are fitted inside the frame. The frame rate is always the timeline's.
- Quality (H.264, H.265, AV1, VP9): Best, High, Medium, or Small file. Bit depth (H.265, AV1): 8-bit or 10-bit.
- Export alpha (ProRes 4444, PNG, TIFF, EXR): transparent where nothing is drawn.
- Image sequences go in a folder named after the file, with the sound saved beside them as WAV.

9-6. **Stereo 3D.** For a timeline with stereo clips, Stereo 3D chooses the output in Table 9-3:

<!-- widths: 34 66 -->
| Choice | Result |
| --- | --- |
| Left eye, Right eye | One eye only. |
| Both eyes, separate files (_L, _R) | Two files. |
| Side by side, Top and bottom | Both eyes in one frame. |
| Anaglyph (color), Anaglyph (mono) | For red and cyan glasses. |
Table: Table 9-3. Stereo 3D output.

9-7. **HDR.** With a PQ or HLG output space (paragraph 7-30), the page recommends H.265 or AV1 at 10-bit, or ProRes. The software H.265 and AV1 encoders write HDR information into the file. For PQ with software H.265, HDR10+ dynamic metadata (measures the timeline first) adds scene-by-scene brightness data; it measures the timeline before rendering.

9-8. **SUBTITLES.** Shown when the timeline has subtitles. Export can be Off, Burn into video, Separate SRT file, or Burn in and SRT. The SRT is saved next to the render.

9-9. **DATA BURN-IN.** For review copies: Record timecode, Clip name, Custom text (such as For review only), and Position (Bottom or Top). Burn-ins are drawn into the rendered file only.

9-10. **AUDIO.** Export audio switches the sound on or off; one of picture or sound stays on. Set the following:

- Output: Main mix, or Each track (stems). Stems are each track after its effects, fader, and pan. With video they become separate audio streams in one file; audio only, they become one file per track.
- Codec: Opus for WebM; AAC or MP3 for MP4; AAC or Linear PCM for MOV, MKV, and MXF; Linear PCM, MP3, or AAC for audio only.
- Bit rate (AAC, Opus, MP3): 128, 192, 256, or 320 kb/s.

## Section II - The Render Queue

9-11. **Add a job.** The summary line shows the codec, size, format, and duration. Press + ADD TO RENDER QUEUE. If no location is set, you are asked for one. Each job keeps the settings and timeline it had when it was added. A job never writes over another job's file in the queue: adding the same name and format again names the file Name (2), Name (3), and so on.

9-12. **Render.** RENDER ALL renders the queued jobs one after another. Each job shows its number and timeline, its status (QUEUED, PREPARING, a percentage, COMPLETE, FAILED, or CANCELLED), the output path, the time left or taken, and any error.

9-13. **Job buttons.** REVEAL shows a finished file, STOP cancels a running job, REQUEUE runs a finished job again, and REMOVE deletes a job that is not running. CLEAR FINISHED removes completed jobs.

9-14. **Render messages.** Nothing to render. The timeline (or the in/out range) is empty. means there are no clips in the range. Timeline no longer exists means the job's timeline was deleted after it was queued.

## Section III - Quick Export and Interchange

9-15. **Quick export.** QUICK EXPORT on the Cut page renders the whole timeline in one go. Pick a preset, press EXPORT, and choose where to save. EXPORTING shows progress, with CANCEL. When it finishes, the file is shown in its folder.

9-16. **Export a timeline.** The timeline picker exports the open timeline for other editors. Titles, generators, and adjustment clips become gaps, and disabled clips are skipped. Only cuts, dissolves, and speed changes are carried over. Table 9-4 lists the formats:

<!-- widths: 26 74 -->
| Format | What it carries |
| --- | --- |
| EDL (CMX 3600) | Track V1 only, non-drop frame, with dissolves, speed changes, and each clip's name and file path as comments. |
| Final Cut Pro XML | V1 as the main storyline and the other tracks as connected clips, with dissolves and speed. |
| OpenTimelineIO (.otio) | Every track, with gaps, dissolves, and speed. Reverse is written as negative speed. |
Table: Table 9-4. Timeline export formats.

9-17. **Import a timeline.** Import timeline (EDL, FCPXML, OTIO)... reads .edl, .fcpxml, .xml, and .otio files into a new timeline named after the file, at the project frame rate, and opens it. Media is found by file path, and files not yet in the project are imported; an EDL can also match by clip name. Transitions come in as dissolves. The message lists how many clips were imported and names any not found. The whole import is one undo step.

# Chapter 10 - AI Tools and AI Agents
<!-- header: AI Assistance -->

Use the AI tools that run on your computer, and connect an AI agent to help you edit.

## Section I - Models and Hardware

10-1. **How the AI tools work.** Each AI tool runs an open-source model on this computer. After its model is downloaded, it works offline, and nothing is sent anywhere. Results are ordinary keyframes, grade nodes, tags, and clips, so they play and render like everything else, and Ctrl+Z undoes them.

10-2. **Models.** Models are downloaded during install (paragraph 1-4) or when a tool first needs one, and kept in %APPDATA%\bifrost-studio\models. Table 10-1 lists them:

<!-- widths: 22 10 34 34 -->
| Model | Key | Used by | Size and licence |
| --- | --- | --- | --- |
| Speech recognition (Whisper) | whisper | Transcription, subtitles from audio, text-based editing | 574 MB, MIT |
| Face detector (YuNet) | yunet | Smart Reframe, Face Refinement, facial recognition | 0.2 MB, MIT |
| Face recognition (SFace) | sface | Facial recognition | 39 MB, Apache-2.0 |
| Object masks (SAM 2.1 tiny) | sam | Magic Mask | 78 MB, Apache-2.0 |
| Depth (Depth Anything V2 Small) | depth | Depth Map | 50 MB, Apache-2.0 |
| Music separation (HT-Demucs) | demucs | Music Remixer | 166 MB, MIT |
| Upscaler (Real-ESRGAN) | esrgan | Super Scale | 5 MB, BSD-3-Clause |
| Picture search (CLIP) | clip | Object search | 305 MB, MIT |
| Speech engine and voice (Piper) | tts | Text to speech | 101 MB, MIT and GPL-3.0; voice CC BY 4.0 |
Table: Table 10-1. AI models.

10-3. **Hardware.** The system check (paragraph 1-10) decides which tools this computer can run. Some tools need a graphics card that supports WebGPU; the rest run on the processor. Memory counts as enough at three quarters of the figure in Table 10-2:

<!-- widths: 50 25 25 -->
| Tool | Needs WebGPU | Memory |
| --- | --- | --- |
| Transcription | No | 4 GB |
| Smart Reframe and Face Refinement | No | 4 GB |
| Facial recognition | No | 4 GB |
| Text to speech | No | 4 GB |
| Object search | Yes | 8 GB |
| Magic Mask | Yes | 8 GB |
| Depth Map | Yes | 8 GB |
| Music Remixer | Yes | 8 GB |
| Super Scale | Yes | 8 GB |
Table: Table 10-2. Hardware each AI tool needs.

10-4. **Messages.** The AI tools use three popups:

- HARDWARE DOES NOT SUPPORT THIS FEATURE: this computer can't run the tool. The popup says why in a sentence, such as that the graphics card doesn't support WebGPU or that the tool needs about 8 GB of memory. A tool that runs out of graphics card memory says so the same way.
- MODEL NOT INSTALLED: the tool's model isn't on this computer. It names the model and its size; DOWNLOAD fetches it, after which the tool works offline. CANCEL leaves it for later.
- The text-to-speech voice was trained partly on data licensed for research only. Treat generated speech as not cleared for commercial work.

## Section II - The AI Tools

10-5. **Where each tool is.** Table 10-3 lists where to start each tool and where it is covered:

<!-- widths: 22 46 32 -->
| Tool | Where to start it | Covered in |
| --- | --- | --- |
| Transcription | Media pool right-click > Transcribe audio | Paragraph 2-17 |
| Subtitles from audio | Timeline picker or timeline right-click | Paragraph 5-39 |
| Text-based editing | Timeline transcription (text-based editing)... | Paragraph 5-41 |
| Facial recognition | Media pool right-click > Find people | Paragraph 2-18 |
| Object search | Media pool search box > IN PICTURES | Paragraph 2-19 |
| Smart Reframe | Timeline right-click on a video clip | Paragraph 10-6 |
| Super Scale | Timeline right-click on a video clip | Paragraph 10-6 |
| Face Refinement | Color page > FACE | Paragraph 7-23 |
| Magic Mask | Color page > WINDOW > MAGIC MASK | Paragraph 7-17 |
| Depth Map | Color page > WINDOW > DEPTH | Paragraph 7-18 |
| Music Remixer | Timeline right-click on an audio clip | Paragraph 8-16 |
| Text to speech | Audio page > SPEECH | Paragraph 8-13 |
Table: Table 10-3. Where to find each AI tool.

10-6. **Smart Reframe and Super Scale.** Both start from a video clip's right-click menu:

- Smart Reframe (follow faces) fits the shot to the timeline's frame shape and follows the faces with keyframes. To make a vertical version, set the project to 1080 x 1920 in Settings, then reframe the clips. It reports the share of frames in which it found a face, or No faces found; nothing changed.
- Super Scale... makes the picture 2x, 3x, or 4x larger with a neural upscaler and switches the clip to the result. It takes a while (seconds per frame for HD). Ctrl+Z switches back.

10-7. **Clip grades only.** Face Refinement, Magic Mask, and Depth Map work on a clip's own grade. If the node graph is set to a group or the timeline, switch it to CLIP (paragraph 7-2).

10-8. **Know the limits.** Object search finds what fills much of the picture and often misses small or hidden things. Facial recognition needs faces large enough to recognise. Speech recognition works best on clear speech; check names and terms in the transcript before you rely on it.

## Section III - Connecting an AI Agent

10-9. **What an agent can do.** An AI agent, the kind that runs in a coding or chat assistant, can work on the open project for you: assemble a cut from a script, switch multicam angles by who is talking, level a mix, tag clips and people, match shots, write subtitles, and render. Every change it makes can be undone with Ctrl+Z, just like yours.

10-10. **How it connects.** Bifrost Studio offers its tools over MCP (Model Context Protocol), an open standard many agents support, so you can use whichever agent and model you like. The connection works only while Bifrost Studio is open, and only from this computer; web pages cannot reach it.

10-11. **Agents with a URL.** Agents that take a server address use http://127.0.0.1:47811/mcp (Streamable HTTP).

10-12. **Agents that start a command.** Agents that start a program instead use the bridge built into Bifrost Studio, with nothing else to install. The command is Bifrost Studio.exe in the install folder, with resources\app\mcp-stdio.js as its argument and ELECTRON_RUN_AS_NODE=1 set in its environment. If Bifrost Studio is closed, the bridge says Bifrost Studio is not open. Start it, then reconnect this agent.

10-13. **Port.** If another program uses port 47811, start Bifrost Studio with the BF_MCP_PORT environment variable set to another port. If the server can't start, the connection window says another copy of Bifrost Studio may be open.

10-14. **Connect.** In the Project Manager, press CONNECT AI AGENT...:

- The CONNECT AN AI AGENT window shows the URL, the command, and the environment setting, each with COPY.
- Pick your agent in the Agent menu (Claude Code, Codex, Gemini CLI, Cursor, VS Code, Cline, or any other MCP client). The window shows that agent's setup; COPY SETUP copies it.
- For Claude Code, CONNECT CLAUDE CODE sets it up in one step. Then start a new Claude Code session and ask it to work in Bifrost Studio. A .mcp.json file in the program folder also connects Claude Code sessions opened in that folder.
- Start your agent and ask it to work in Bifrost Studio while the program is open.

10-15. **What the agent can use.** The agent sees 37 tools, grouped in Table 10-4:

<!-- widths: 22 78 -->
| Group | Tools |
| --- | --- |
| Look | Project overview, media list, timeline contents, rendered frames, transcripts, and sound levels (loudness and true peak). |
| Edit | Move the playhead, create and open timelines, place clips (append, insert, overwrite), ripple delete, delete, change clips, split, markers, subtitles, and multicam cuts. |
| AI tools | Transcribe, Smart Reframe, Face Refinement, Music Remixer, Magic Mask, Depth Map, Super Scale, facial recognition and renaming people, picture search, and text to speech. |
| Sound | Search the sound library, add sounds, clean up audio, and set track and bus levels, pan, mute, solo, and effects. |
| Organize and finish | Primary grades, tags and ratings, smart bins, undo, and render with a preset. |
Table: Table 10-4. Tools an AI agent can use.

10-16. **Stay in charge.** Review what an agent does as you would a new assistant's work. Watch the timeline as it edits, undo anything you don't want, and save when you are happy.

# Appendix A - Keyboard Shortcuts
<!-- header: Quick Reference -->

These are the default shortcuts. Change any of them in Keyboard customization (paragraph 1-23).

A-1. **Playback and marking.** Table A-1 lists these shortcuts:

<!-- widths: 30 70 -->
| Keys | Action |
| --- | --- |
| Space | Play or pause |
| J, K, L | Shuttle reverse, stop, shuttle forward |
| Left, Right | Back or forward one frame |
| Shift+Left, Shift+Right | Back or forward one second |
| Home, End | Go to the start or end |
| Up, Down | Previous or next edit |
| I, O | Mark in, mark out |
| Alt+X | Clear in and out |
| M | Add marker |
| Shift+M | Add and edit marker |
| Shift+Up, Shift+Down | Previous or next marker |
| P or Ctrl+F | Cinema viewer (P or Escape to leave) |
Table: Table A-1. Playback and marking shortcuts.

A-2. **Editing.** Table A-2 lists these shortcuts:

<!-- widths: 30 70 -->
| Keys | Action |
| --- | --- |
| A, T, B | Selection, trim, and blade tools |
| N | Snapping on or off |
| Ctrl+Shift+L | Linked selection on or off |
| Ctrl+B or Ctrl+\ | Split at playhead |
| Delete or Backspace | Delete (the timeline clips, or the pool clips if you clicked the pool last) |
| Shift+Delete | Ripple delete |
| D | Enable or disable clip |
| Ctrl+C, Ctrl+V | Copy, paste at the playhead |
| Ctrl+A, Escape | Select all, deselect |
| Comma, period | Nudge one frame left or right |
| F9 | Insert |
| F10 | Overwrite |
| F11 | Replace |
| Shift+F11 | Fit to fill |
| Shift+F10 | Ripple overwrite |
| F12 | Place on top |
| Shift+F12 | Append to end |
| Shift+Z, equals, minus | Zoom to fit, zoom in, zoom out (Edit page) |
| 1 to 9 | Cut to a multicam angle (Edit page, MULTICAM) |
Table: Table A-2. Editing shortcuts.

A-3. **Color page.** Table A-3 lists these shortcuts:

<!-- widths: 30 70 -->
| Keys | Action |
| --- | --- |
| Alt+S | Add serial node |
| Alt+P, Alt+L, Alt+O | Add parallel, layer, or outside node |
| Ctrl+D | Disable or enable the current node |
| Shift+H | Highlight the key |
| Ctrl+W | Wipe against the selected still |
| Ctrl+Alt+G | Grab still |
| Ctrl+C, Ctrl+V | Copy grade, paste grade to the selected clips |
| Equals | Apply the previous clip's grade |
Table: Table A-3. Color page shortcuts.

A-4. **Project and pages.** Table A-4 lists these shortcuts:

<!-- widths: 30 70 -->
| Keys | Action |
| --- | --- |
| Ctrl+N | New project |
| Ctrl+O | Open project |
| Ctrl+S | Save project |
| Ctrl+Shift+S | Save project as |
| Ctrl+I | Import media |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z or Ctrl+Y | Redo |
| Shift+1 to Shift+8 | Media, Photo, Cut, Edit, Graphics, Color, Audio, and Deliver pages |
| Left, Right, 0 to 5 | Previous or next photo, and star rating (Photo page) |
Table: Table A-4. Project and page shortcuts.

# Appendix B - Troubleshooting and Limits
<!-- header: Problem Solving -->

B-1. **Common problems.** Table B-1 lists problems and what to do about each:

<!-- widths: 36 64 -->
| Problem | What to do |
| --- | --- |
| Setup says it couldn't download Bifrost Studio. | Check the internet connection, then run Setup again (paragraph 1-2). |
| UPDATE AVAILABLE appears in the bottom bar. | The new version needs Setup: press it, then DOWNLOAD SETUP (paragraph 1-24). |
| Windows says the program is unrecognized. | Choose More info, then Run anyway. The program is not code-signed. |
| A clip shows OFFLINE or MEDIA OFFLINE. | The file moved or was renamed. Relink it (paragraph 2-13). |
| Playback stutters on a clip. | Generate a proxy for it (paragraph 2-14). |
| A shortcut does nothing. | Click outside any text field and close open dialogs. Check Keyboard customization in case it was changed. |
| The frame rate can't be changed. | It is locked once the timeline has clips. Start a new timeline or project at the rate you need. |
| An AI tool says HARDWARE DOES NOT SUPPORT THIS FEATURE. | This computer can't run it. The popup gives the reason; Settings > SYSTEM CHECK shows the full report. |
| An AI tool says MODEL NOT INSTALLED. | Press DOWNLOAD. The model is fetched once and then works offline. |
| Face Refinement, Magic Mask, or Depth refuses. | Switch the node graph to CLIP and select a video clip (paragraph 10-7). |
| Tracking says Lost the track. | Move the window onto something with clear detail, then track again. |
| An agent can't connect. | Make sure Bifrost Studio is open and only one copy is running (paragraph 10-13). |
| A render failed. | The job's error says why. Fix it, then REQUEUE the job. |
Table: Table B-1. Common problems.

B-2. **Known limits.** Keep the following in mind:

- Bifrost Studio does not save automatically or keep backups (paragraph 1-21).
- The loudness readout is an estimate, not a certified meter (paragraph 8-2).
- Frame blend and optical flow speed changes, temporal noise reduction, and motion blur show in the viewer only when it is stopped (paragraph I-3).
- Timeline export carries only cuts, dissolves, and speed changes (paragraph 9-16).
- A smart bin's text rule takes one piece of text (paragraph 2-8).
- Transcribing from the media pool always detects the language automatically. To choose a language, use Create subtitles from audio (paragraph 5-39).
- The text-to-speech voice is not cleared for commercial use (paragraph 10-4).

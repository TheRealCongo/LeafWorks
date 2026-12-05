; LeafWorks in Windows' "Open with" list for .docx, .pdf and .md, for the user who installs it (HKCU).
; electron-builder runs customInstall at the end of the install and customUnInstall in the uninstaller
; (electron-builder.yml, nsis.include). Only Open with: this never writes an extension's default value or its
; UserChoice, so the program the user picked for these files stays theirs. electron-builder's fileAssociations is not
; used for them because it makes LeafWorks the default program. The program writes the same keys itself the first time
; its window opens, and again if it has moved (src/main/openWith.ts, for installs that never ran Setup): change them in
; both places.

!define LEAFWORKS_CLASSES "Software\Classes"
!define LEAFWORKS_APP "Software\Classes\Applications\LeafWorks.exe"

; One file type: LeafWorks' own ProgID for it, listed under the extension's OpenWithProgids, and the type in the
; program's SupportedTypes.
!macro LeafWorksOpenWith EXT TYPENAME
  WriteRegStr HKCU "${LEAFWORKS_CLASSES}\LeafWorks.${EXT}" "" "${TYPENAME}"
  WriteRegStr HKCU "${LEAFWORKS_CLASSES}\LeafWorks.${EXT}\DefaultIcon" "" "$INSTDIR\LeafWorks.exe,0"
  WriteRegStr HKCU "${LEAFWORKS_CLASSES}\LeafWorks.${EXT}\shell\open\command" "" '"$INSTDIR\LeafWorks.exe" "%1"'
  WriteRegNone HKCU "${LEAFWORKS_CLASSES}\.${EXT}\OpenWithProgids" "LeafWorks.${EXT}"
  WriteRegStr HKCU "${LEAFWORKS_APP}\SupportedTypes" ".${EXT}" ""
!macroend

!macro LeafWorksNoOpenWith EXT
  DeleteRegValue HKCU "${LEAFWORKS_CLASSES}\.${EXT}\OpenWithProgids" "LeafWorks.${EXT}"
  DeleteRegKey HKCU "${LEAFWORKS_CLASSES}\LeafWorks.${EXT}"
!macroend

!macro customInstall
  WriteRegStr HKCU "${LEAFWORKS_APP}" "FriendlyAppName" "LeafWorks"
  WriteRegStr HKCU "${LEAFWORKS_APP}\DefaultIcon" "" "$INSTDIR\LeafWorks.exe,0"
  WriteRegStr HKCU "${LEAFWORKS_APP}\shell\open\command" "" '"$INSTDIR\LeafWorks.exe" "%1"'
  !insertmacro LeafWorksOpenWith "docx" "Word document"
  !insertmacro LeafWorksOpenWith "pdf" "PDF document"
  !insertmacro LeafWorksOpenWith "md" "Markdown document"
  ; Tells Explorer the file types changed, so Open with lists LeafWorks without a restart.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  !insertmacro LeafWorksNoOpenWith "docx"
  !insertmacro LeafWorksNoOpenWith "pdf"
  !insertmacro LeafWorksNoOpenWith "md"
  DeleteRegKey HKCU "${LEAFWORKS_APP}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

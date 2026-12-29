; SPDX-License-Identifier: AGPL-3.0
; What Windows has to know about Beryl: which files it opens, and that beryl:// is for it (so that the extension can start it). Beryl is only
; offered under "Open with" and in the list of default apps; what opens a video by a double click stays as the person has it.
; And that a terminal finds the command `beryl` (engine/src/terminal), which looks after that itself.
!include "${PROJECT_DIR}\..\build\bundle\types.nsh" ; berylTypes, from main/files.js

!macro offerType type
  WriteRegStr HKCU "Software\Classes\.${type}\OpenWithProgids" "Beryl.Video" ""
  WriteRegStr HKCU "Software\Beryl\Capabilities\FileAssociations" ".${type}" "Beryl.Video"
!macroend
!macro forgetType type
  DeleteRegValue HKCU "Software\Classes\.${type}\OpenWithProgids" "Beryl.Video"
!macroend

!macro customInstall
  WriteRegStr HKCU "Software\Classes\Beryl.Video" "" "Video"
  WriteRegStr HKCU "Software\Classes\Beryl.Video\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\Beryl.Video\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Classes\beryl" "" "URL:Beryl"
  WriteRegStr HKCU "Software\Classes\beryl" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\beryl\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Beryl\Capabilities" "ApplicationName" "Beryl"
  WriteRegStr HKCU "Software\Beryl\Capabilities" "ApplicationDescription" "Plays videos, restored, sharper and smoother"
  !insertmacro berylTypes offerType
  WriteRegStr HKCU "Software\RegisteredApplications" "Beryl" "Software\Beryl\Capabilities"
  nsExec::Exec '"$INSTDIR\resources\bin\beryl.exe" --path add'
  Pop $0
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

; An update also runs the uninstaller of the version before, and then all this has to stay.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro berylTypes forgetType
    DeleteRegKey HKCU "Software\Classes\Beryl.Video"
    DeleteRegKey HKCU "Software\Classes\beryl"
    DeleteRegKey HKCU "Software\Beryl"
    DeleteRegValue HKCU "Software\RegisteredApplications" "Beryl"
    nsExec::Exec '"$INSTDIR\resources\bin\beryl.exe" --path remove'
    Pop $0
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
  ${endIf}
!macroend

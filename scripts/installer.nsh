; island's own link, yatin-island:// (link.js), for the GitHub installer. The Store
; package has it in store/extensions.xml. "--" keeps a link from being read as a switch.
!macro customInstall
  WriteRegStr HKCU "Software\Classes\yatin-island" "" "URL:island"
  WriteRegStr HKCU "Software\Classes\yatin-island" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\yatin-island\DefaultIcon" "" "$INSTDIR\island.exe,0"
  WriteRegStr HKCU "Software\Classes\yatin-island\shell\open\command" "" '"$INSTDIR\island.exe" -- "%1"'
!macroend

; An update runs the old version's uninstaller first: then the link stays.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\yatin-island"
  ${endIf}
!macroend

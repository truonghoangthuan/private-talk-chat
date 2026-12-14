!macro _PRIVATE_TALK_STOP_RUNNING_APP
  ; Allow a closing instance to exit, then terminate lingering app/WebView2 processes
  ; so uninstall/install never fails with a locked executable.
  Sleep 500
  nsExec::ExecToStack 'taskkill /IM "${MAINBINARYNAME}.exe" /T /F'
  Pop $0
  Pop $1
  Sleep 300
!macroend

!macro _PRIVATE_TALK_MIGRATE_BLOOP_RUN_VALUES
  ; Migrate legacy "Bloop" and "Bloop_<profile>" HKCU Run values to "Zahoo" / "Zahoo_<profile>".
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Bloop"
  ${If} $0 != ""
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Bloop"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Zahoo" '"$INSTDIR\${MAINBINARYNAME}.exe" --startup-minimized'
  ${EndIf}

  StrCpy $1 0
  ${Do}
    EnumRegValue $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $1
    ${If} $2 == ""
      ${ExitDo}
    ${EndIf}
    StrCpy $3 $2 6
    ${If} $3 == "Bloop_"
      StrCpy $4 $2 "" 6
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "$2"
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Zahoo_$4" '"$INSTDIR\${MAINBINARYNAME}.exe" --startup-minimized'
      ; Reset index after deleting a value during enumeration.
      StrCpy $1 0
    ${Else}
      IntOp $1 $1 + 1
    ${EndIf}
  ${Loop}
!macroend

!macro _PRIVATE_TALK_DELETE_RUN_PREFIX PREFIX
  StrCpy $1 0
  ${Do}
    EnumRegValue $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" $1
    ${If} $2 == ""
      ${ExitDo}
    ${EndIf}
    StrLen $3 "${PREFIX}"
    StrCpy $4 $2 $3
    ${If} $4 == "${PREFIX}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "$2"
      StrCpy $1 0
    ${Else}
      IntOp $1 $1 + 1
    ${EndIf}
  ${Loop}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro _PRIVATE_TALK_STOP_RUNNING_APP
  !insertmacro _PRIVATE_TALK_MIGRATE_BLOOP_RUN_VALUES

  ; Clean up legacy Bloop install dir, shortcuts, and Uninstall key while preserving
  ; %LOCALAPPDATA%\PrivateTalk and WebView2 com.privatetalk.desktop data.
  Delete "$DESKTOP\Bloop.lnk"
  Delete "$SMPROGRAMS\Bloop.lnk"
  RMDir /r "$SMPROGRAMS\Bloop"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Bloop"
  RMDir /r "$LOCALAPPDATA\Bloop"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro _PRIVATE_TALK_STOP_RUNNING_APP
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Zahoo"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Bloop"
  !insertmacro _PRIVATE_TALK_DELETE_RUN_PREFIX "Zahoo_"
  !insertmacro _PRIVATE_TALK_DELETE_RUN_PREFIX "Bloop_"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Notify Windows Shell to invalidate cached exe/shortcut icons on upgrade.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

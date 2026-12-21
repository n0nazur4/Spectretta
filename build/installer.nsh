; Spectretta keeps the original upgrade GUID and user profile.
!include LogicLib.nsh
!include FileFunc.nsh

!macro runShortcutHelper MODE
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=Spectretta-shortcuts.ps1 "${PROJECT_DIR}\scripts\install-shortcuts.ps1"
  ; 32-bit PowerShell cannot reliably read the image path of a 64-bit Electron process.
  StrCpy $R9 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R9 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::ExecToStack '"$R9" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Spectretta-shortcuts.ps1" -Mode ${MODE} -InstallRoot "$INSTDIR" -Desktop "$DESKTOP" -Programs "$SMPROGRAMS" -Startup "$SMSTARTUP"'
  Pop $R0
  Pop $R1
  ${If} $R0 != 0
    StrCpy $R2 $R1 768
    ClearErrors
    FileOpen $R5 "$TEMP\Spectretta-install-error.log" w
    FileWrite $R5 "Mode=${MODE}$\r$\nExitCode=$R0$\r$\nError (first 768 chars)$\r$\n$R2$\r$\n"
    FileClose $R5
    MessageBox MB_OK|MB_ICONEXCLAMATION "无法正常退出此安装目录的桌宠，或无法更新快捷方式。请先退出桌宠后重试；安装器不会强制结束进程。诊断日志：$TEMP\Spectretta-install-error.log" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
; Keep electron-builder's default Run checkbox and launch-as-user behavior.
!define MUI_FINISHPAGE_TEXT "首次启动会自动导入本机账号和 AI 工具。$\r$\n$\r$\n如需用 Dot 接收 Schlenk 任务，请在「设置 → 快速设置」中启用并配对。"
Var AipetDisableHandoff
Var SpectrettaLegacyCommand
Var SpectrettaLegacyKey
Var SpectrettaLegacyUninstaller

Function .onInstFailed
  ${If} $SpectrettaLegacyCommand != ""
    WriteRegStr SHELL_CONTEXT "$SpectrettaLegacyKey" UninstallString "$SpectrettaLegacyCommand"
  ${EndIf}
FunctionEnd
!endif

!macro customCheckAppRunning
  DetailPrint "正在请求此安装目录下的桌宠正常退出…"
  !insertmacro runShortcutHelper Stop

  !ifndef BUILD_UNINSTALLER
    ; Earlier uninstallers use WMI or terminate by executable name. Only bypass one
    ; registered to this exact legacy installation, including its 8.3 alias.
    ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    System::Call 'kernel32::GetLongPathNameW(w "$INSTDIR", w .r14, i ${NSIS_MAX_STRLEN}) i.r13'
    ${If} $R3 == 0
    ${OrIf} $R3 >= ${NSIS_MAX_STRLEN}
      StrCpy $R4 "$INSTDIR"
    ${EndIf}
    System::Call 'kernel32::GetLongPathNameW(w "$R1", w .r15, i ${NSIS_MAX_STRLEN}) i.r13'
    ${If} $R3 == 0
    ${OrIf} $R3 >= ${NSIS_MAX_STRLEN}
      StrCpy $R5 $R1
    ${EndIf}
    ${If} $R5 == $R4
    ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
      ReadRegStr $R1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      ${If} $R1 != ""
        !insertmacro GetInQuotes $R2 "$R1"
        System::Call 'kernel32::GetLongPathNameW(w "$R2", w .r15, i ${NSIS_MAX_STRLEN}) i.r13'
        ${If} $R3 == 0
        ${OrIf} $R3 >= ${NSIS_MAX_STRLEN}
          StrCpy $R5 $R2
        ${EndIf}
        ${If} $R5 == "$R4\Uninstall AI桌宠.exe"
        ${OrIf} $R5 == "$R4\Uninstall AI 桌宠.exe"
        ${OrIf} $R5 == "$R4\Uninstall ToolPerch.exe"
          StrCpy $SpectrettaLegacyUninstaller $R2
          StrCpy $SpectrettaLegacyCommand $R1
          StrCpy $SpectrettaLegacyKey "${UNINSTALL_REGISTRY_KEY}"
          DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
!macro customInit
  StrCpy $AipetDisableHandoff 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/NOHANDOFF" $R1
  ${IfNot} ${Errors}
    StrCpy $AipetDisableHandoff 1
  ${EndIf}
!macroend

!macro customInstall
  StrCpy $SpectrettaLegacyCommand ""
  !insertmacro runShortcutHelper Migrate
  SetOutPath "$INSTDIR"
  DetailPrint "正在检查 Schlenk 更新…"
  ReadEnvStr $R3 ELECTRON_RUN_AS_NODE
  System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", w "1") i.r14'
  ${If} $R4 != 0
    nsExec::ExecToStack /TIMEOUT=40000 '"$appExe" "$INSTDIR\resources\schlenk-install.cjs"'
    Pop $R0
    Pop $R1
    ${If} $R3 == ""
      System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", p 0)'
    ${Else}
      System::Call 'kernel32::SetEnvironmentVariableW(w "ELECTRON_RUN_AS_NODE", w r13)'
    ${EndIf}
    ${If} $R0 == 0
      DetailPrint "$R1"
    ${Else}
      DetailPrint "无法检查 Schlenk 更新，保留内置版本。"
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${If} $SpectrettaLegacyUninstaller != ""
    Delete "$SpectrettaLegacyUninstaller"
    Delete "$INSTDIR\AI桌宠.exe"
    Delete "$INSTDIR\AI 桌宠.exe"
    Delete "$INSTDIR\ToolPerch.exe"
  ${EndIf}
  ${If} $AipetDisableHandoff == 1
    ReadEnvStr $R2 APPDATA
    CreateDirectory "$R2\AI 桌宠"
    FileOpen $0 "$R2\AI 桌宠\install-features.txt" w
    FileWrite $0 "handoff=0"
    FileClose $0
  ${EndIf}
!macroend
!else
!macro customUnInstall
  ${IfNot} ${isUpdated}
    !insertmacro runShortcutHelper Uninstall
  ${EndIf}
!macroend
!endif

# 应用内更新同时传入 --updated 和 --force-run。
# 向导成功完成后，以当前用户身份启动本次安装的应用。
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Function .onInstSuccess
      ${If} ${isUpdated}
      ${AndIf} ${isForceRun}
      ${AndIfNot} ${Silent}
        ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
      ${EndIf}
    FunctionEnd
  !endif
!macroend

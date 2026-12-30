@echo off
title Asuna Workbench Uninstaller
set /p REMOVE_BOT="Also remove the Asuna (MingRiNai) bot? (Y/N, Enter = keep): "
if /i "%REMOVE_BOT%"=="Y" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" -RemoveBot %*
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
)
echo.
pause

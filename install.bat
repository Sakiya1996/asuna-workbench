@echo off
title Asuna Workbench Installer
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
if errorlevel 1 (
  echo.
  echo [ERROR] Installation failed. Please read the message above and retry.
  pause
  exit /b 1
)
echo.
pause

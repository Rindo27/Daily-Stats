@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\remove-autostart.ps1"
if errorlevel 1 (
  echo.
  echo Failed to disable auto-start.
  pause
  exit /b 1
)
echo.
echo Done. The stats writer will no longer start automatically at logon.
exit /b 0

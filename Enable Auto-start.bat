@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\install-autostart.ps1"
if errorlevel 1 (
  echo.
  echo Failed to enable auto-start.
  pause
  exit /b 1
)
echo.
echo Done. The stats writer will now start hidden automatically at Windows logon.
exit /b 0

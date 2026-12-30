@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\clear-stats.ps1"
if errorlevel 1 (
  echo.
  echo Failed to reset the daily stats document numbers.
  pause
  exit /b 1
)
exit /b 0

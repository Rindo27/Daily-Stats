@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:24051/ping'; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if not errorlevel 1 (
  echo Stats writer is already running.
  exit /b 0
)
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0tools\stats-writer.ps1"
echo Stats writer started in the background.
echo Daily stats documents are written to: "%~dp0stats\"
exit /b 0

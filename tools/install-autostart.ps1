# Registers the hidden stats writer to start automatically when Windows logs in
# (HKCU Run entry pointing to tools\run-writer-hidden.vbs) and starts it now.
# One-time setup: after this, no bat needs to be launched on boot.

$ErrorActionPreference = 'Stop'
$runner = Join-Path $PSScriptRoot 'run-writer-hidden.vbs'
if (-not (Test-Path -LiteralPath $runner)) {
  Write-Output ('Missing launcher: ' + $runner)
  exit 1
}

$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$valueName = 'DailyStatsWriter'
$command = 'wscript.exe "' + $runner + '"'
New-Item -Path $runKey -Force | Out-Null
New-ItemProperty -Path $runKey -Name $valueName -Value $command -PropertyType String -Force | Out-Null
Write-Output ('Registered auto-start: ' + $command)

function Test-Writer {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:24051/ping'
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

if (-not (Test-Writer)) {
  Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + $runner + '"') -WindowStyle Hidden
  for ($i = 0; $i -lt 24; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-Writer) { break }
  }
}

if (Test-Writer) {
  Write-Output 'Stats writer is running (hidden in the background).'
  exit 0
}
Write-Output 'Auto-start registered, but the writer did not answer on 127.0.0.1:24051 yet.'
exit 1

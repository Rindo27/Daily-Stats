# Clears today's Daily Stats numbers without deleting the generated document.
#   1. writes a new reset token to stats\reset.flag -> the overlay wipes its
#      own counters (and localStorage) on its next poll (~2 seconds);
#   2. makes sure the stats writer is running;
#   3. asks the writer to rewrite today's stats\<date>.md with every number
#      reset to zero (the document itself is kept).

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$statsDir = Join-Path $root 'stats'
$writer = Join-Path $PSScriptRoot 'stats-writer.ps1'
$base = 'http://127.0.0.1:24051'

if (-not (Test-Path -LiteralPath $statsDir)) {
  [void](New-Item -ItemType Directory -Path $statsDir -Force)
}

$token = 'r' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
[System.IO.File]::WriteAllText((Join-Path $statsDir 'reset.flag'), $token)
Write-Output ('reset token: ' + $token)

function Test-Writer {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 ($base + '/ping')
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

if (-not (Test-Writer)) {
  Start-Process -FilePath 'powershell' -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $writer
  )
  for ($i = 0; $i -lt 24; $i++) {
    Start-Sleep -Milliseconds 250
    if (Test-Writer) { break }
  }
}

$today = (Get-Date).ToString('yyyy-MM-dd')
$zeroed = $false
if (Test-Writer) {
  try {
    $body = '{"date":"' + $today + '","updatedAt":' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '}'
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Method Post -ContentType 'application/json' -Body $body ($base + '/reset')
    if ($r.StatusCode -eq 200) { $zeroed = $true }
  } catch { $zeroed = $false }
}

Write-Output ('In-game numbers are cleared on the overlay''s next poll (within ~2 seconds).')
if ($zeroed) {
  Write-Output ('Reset the numbers in "' + (Join-Path $statsDir ($today + '.md')) + '" to zero (document kept).')
  exit 0
}
Write-Output 'Reset token written, but the stats writer is not responding; re-run this file once the writer can start.'
exit 1

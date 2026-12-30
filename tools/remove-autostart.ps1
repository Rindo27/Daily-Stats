# Removes the "start at Windows logon" entry for the stats writer.
# It does not stop a writer that is already running right now.

$ErrorActionPreference = 'Stop'
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$valueName = 'DailyStatsWriter'
try {
  $current = Get-ItemProperty -Path $runKey -Name $valueName -ErrorAction SilentlyContinue
  if ($null -ne $current) {
    Remove-ItemProperty -Path $runKey -Name $valueName -Force
    Write-Output 'Auto-start disabled.'
  } else {
    Write-Output 'Auto-start was not enabled.'
  }
} catch {
  Write-Output ('Failed to disable auto-start: ' + $_.Exception.Message)
  exit 1
}
exit 0

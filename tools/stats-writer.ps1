# Daily Stats writer - receives the overlay's daily numbers over localhost and
# writes <plugin>/stats/<date>.md inside the plugin folder.
# Started in the background by "Start Stats Writer.bat" / "Clear Daily Stats.bat".
# The overlay is loaded in OBS' browser source and cannot write files itself,
# so this tiny HTTP listener (127.0.0.1 only) does the file writing for it.

param(
  [int]$Port = 24051,
  [string]$Root = ''
)

$ErrorActionPreference = 'Stop'

if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$statsDir = Join-Path $Root 'stats'
$logPath = Join-Path $PSScriptRoot 'writer.log'
$inv = [System.Globalization.CultureInfo]::InvariantCulture

function Write-Log([string]$text) {
  try {
    $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '  ' + $text + "`r`n"
    if ((Test-Path -LiteralPath $logPath) -and ((Get-Item -LiteralPath $logPath).Length -gt 200000)) {
      Remove-Item -LiteralPath $logPath -Force -ErrorAction SilentlyContinue
    }
    [System.IO.File]::AppendAllText($logPath, $line, [System.Text.Encoding]::UTF8)
  } catch { }
}

function To-Double($value) {
  if ($null -eq $value) { return 0.0 }
  try {
    $n = [double]$value
    if ([double]::IsNaN($n) -or [double]::IsInfinity($n)) { return 0.0 }
    if ($n -lt 0) { return 0.0 }
    return $n
  } catch { return 0.0 }
}

function Format-Count([double]$value) {
  return ([long][Math]::Round($value)).ToString('N0', $inv)
}

function Format-Decimal([double]$value, [string]$format) {
  return $value.ToString($format, $inv)
}

# milliseconds -> hh:mm:ss
function Format-Duration([double]$ms) {
  $total = [long][Math]::Floor((To-Double $ms) / 1000.0)
  $h = [long][Math]::Floor($total / 3600)
  $m = [long][Math]::Floor(($total % 3600) / 60)
  $s = [long]($total % 60)
  return ('{0:00}:{1:00}:{2:00}' -f $h, $m, $s)
}

function Format-Stamp($ms) {
  $value = To-Double $ms
  if ($value -le 0) { return '--' }
  try {
    return [DateTimeOffset]::FromUnixTimeMilliseconds([long]$value).ToLocalTime().ToString('HH:mm')
  } catch { return '--' }
}

function Test-EmptyReport($data) {
  foreach ($key in @('hits', 'playMs', 'sessionMs', 'maxNps', 'pauses', 'pausedMs', 'retries', 'plays', 'finished', 'ppCount')) {
    $property = $data.$key
    if ((To-Double $property) -gt 0) { return $false }
  }
  return $true
}

function Build-Markdown($data) {
  $hits = To-Double $data.hits
  $playMs = To-Double $data.playMs
  $longestMs = To-Double $data.longestMs
  $sessionMs = To-Double $data.sessionMs
  $avg = To-Double $data.avg
  $max = To-Double $data.maxNps
  $pauses = To-Double $data.pauses
  $pausedMs = To-Double $data.pausedMs
  $retries = To-Double $data.retries
  $plays = To-Double $data.plays
  $finished = To-Double $data.finished
  $bestPp = To-Double $data.bestPp
  $ppAvg = To-Double $data.ppAvg
  $ppCount = To-Double $data.ppCount

  $avgMs = 0.0
  $avgHits = 0.0
  $retryRate = 0.0
  if ($plays -gt 0) {
    $avgMs = $playMs / $plays
    $avgHits = $hits / $plays
    $retryRate = $retries / $plays * 100.0
  }
  $busy = 0.0
  if ($sessionMs -gt 0) { $busy = $playMs / $sessionMs * 100.0 }

  $updatedMs = To-Double $data.updatedAt
  $updated = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$updatedMs).ToLocalTime().ToString('yyyy-MM-dd HH:mm:ss')
  $bestPpText = '--'
  $avgPpText = '--'
  if ($ppCount -gt 0) {
    $bestPpText = Format-Decimal $bestPp '0.00'
    $avgPpText = Format-Decimal $ppAvg '0.00'
  }

  $lines = @()
  $lines += '# Daily Stats · ' + [string]$data.date
  $lines += ''
  $lines += '更新时间：' + $updated
  $lines += ''
  $lines += '| 项目 | 数值 |'
  $lines += '| --- | --- |'
  $lines += '| 总命中 TOTAL HITS | ' + (Format-Count $hits) + ' |'
  $lines += '| 游玩时长 PLAYING TIME | ' + (Format-Duration $playMs) + ' |'
  $lines += '| 最长连续游玩 LONGEST STREAK | ' + (Format-Duration $longestMs) + ' |'
  $lines += '| 运行时长 RUNNING TIME | ' + (Format-Duration $sessionMs) + ' |'
  $lines += '| 平均每秒命中 avg | ' + (Format-Decimal $avg '0.0') + ' |'
  $lines += '| 最高 NPS MAX | ' + (Format-Count $max) + ' |'
  $lines += '| 暂停次数 PAUSES | ' + (Format-Count $pauses) + ' |'
  $lines += '| 暂停时长 PAUSE TIME | ' + (Format-Duration $pausedMs) + ' |'
  $lines += '| 重试次数 RETRIES | ' + (Format-Count $retries) + ' |'
  $lines += '| 游玩局数 PLAYS | ' + (Format-Count $plays) + ' |'
  $lines += '| 完成谱面 FINISHED | ' + (Format-Count $finished) + ' |'
  $lines += '| 平均每局时长 | ' + (Format-Duration $avgMs) + ' |'
  $lines += '| 平均每局命中 | ' + (Format-Count $avgHits) + ' |'
  $lines += '| 重试率 RETRY RATE | ' + (Format-Decimal $retryRate '0.0') + '% |'
  $lines += '| 游玩占比 PLAYING / RUNNING | ' + (Format-Decimal $busy '0.0') + '% |'
  $lines += '| 最高单局 PP | ' + $bestPpText + ' |'
  $lines += '| 平均单局 PP | ' + $avgPpText + ' |'
  $lines += '| 首次游玩 | ' + (Format-Stamp $data.firstPlayAt) + ' |'
  $lines += '| 末次游玩 | ' + (Format-Stamp $data.lastPlayAt) + ' |'
  $lines += ''
  $lines += '<!-- ppCount=' + (Format-Count $ppCount) + ' -->'
  $lines += '> 由 Daily Stats by Rindo27 自动生成（tools\stats-writer.ps1）'
  $lines += ''
  return ($lines -join "`r`n")
}

function Write-DocText([string]$path, [string]$text) {
  $encoding = New-Object System.Text.UTF8Encoding($true)
  [System.IO.File]::WriteAllText($path, $text, $encoding)
}

function New-ZeroReport([string]$date, $updatedMs) {
  $stamp = To-Double $updatedMs
  if ($stamp -le 0) { $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  return [pscustomobject]@{
    date = $date
    updatedAt = $stamp
  }
}

# Older reports contain only the formatted table. Use its cumulative fields
# to reject stale browser snapshots, including after restarting the writer.
function Test-RegressingReportAndMergePeaks([string]$path, $data) {
  $peaks = @{}
  $counts = @{
    'TOTAL HITS' = 'hits'; 'PLAYS' = 'plays'; 'FINISHED' = 'finished'
    'PAUSES' = 'pauses'; 'RETRIES' = 'retries'; 'NPS MAX' = 'maxNps'
  }
  $times = @{ 'PLAYING TIME' = 'playMs'; 'PAUSE TIME' = 'pausedMs'; 'RUNNING TIME' = 'sessionMs'; 'LONGEST STREAK' = 'longestMs' }
  foreach ($line in [System.IO.File]::ReadAllLines($path)) {
    if ($line -match '^<!-- ppCount=([0-9,]+) -->$') {
      if ((To-Double $data.ppCount) -lt [long]($Matches[1] -replace ',', '')) { return $true }
    } elseif ($line -match ' 最高单局 PP \| ([0-9.]+) \|') {
      if ((To-Double $data.ppCount) -eq 0) { return $true }
      $peaks.bestPp = [double]$Matches[1]
    } elseif ($line -match ' (TOTAL HITS|PLAYS|FINISHED|PAUSES|RETRIES|NPS MAX) \| ([0-9,]+) \|') {
      $field = $counts[$Matches[1]]
      $value = [long]($Matches[2] -replace ',', '')
      if ($field -eq 'maxNps') { $peaks.maxNps = $value }
      elseif ((To-Double $data.$field) -lt $value) { return $true }
    } elseif ($line -match ' (PLAYING TIME|PAUSE TIME|RUNNING TIME|LONGEST STREAK) \| (\d+):(\d+):(\d+) \|') {
      $field = $times[$Matches[1]]
      $seconds = 3600 * [long]$Matches[2] + 60 * [long]$Matches[3] + [long]$Matches[4]
      if ($field -eq 'longestMs') { $peaks.longestMs = 1000 * $seconds }
      elseif ((To-Double $data.$field) -lt 1000 * $seconds) { return $true }
    }
  }
  # Other browser instances can advance totals without seeing every peak.
  foreach ($field in $peaks.Keys) {
    if ((To-Double $data.$field) -lt $peaks[$field]) {
      $data | Add-Member -NotePropertyName $field -NotePropertyValue $peaks[$field] -Force
    }
  }
  return $false
}

function Save-Report($data) {
  $date = [string]$data.date
  if ($date -notmatch '^\d{4}-\d{2}-\d{2}$') { throw ('bad date: ' + $date) }

  if (-not (Test-Path -LiteralPath $statsDir)) {
    [void](New-Item -ItemType Directory -Path $statsDir -Force)
  }
  $path = Join-Path $statsDir ($date + '.md')

  # Only /reset may clear an existing document. The flag also protects a
  # reset from in-flight reports sent before the overlay observed it.
  if (Test-EmptyReport $data) { return 'empty' }
  $flag = Join-Path $statsDir 'reset.flag'
  if (Test-Path -LiteralPath $flag) {
    # An empty install-time flag is not a reset, even with an older browser token.
    $token = [System.IO.File]::ReadAllText($flag).Trim()
    if ($token -and $token -ne [string]$data.resetToken) { return 'stale' }
  }
  if ((Test-Path -LiteralPath $path) -and (Test-RegressingReportAndMergePeaks $path $data)) { return 'stale' }

  $text = Build-Markdown $data
  Write-DocText $path $text
  return 'written'
}

# Clear Daily Stats.bat: keep today's (or the given day's) document but reset
# every number in it to zero.
function Reset-Doc($data) {
  $date = ''
  if ($null -ne $data -and $data.PSObject.Properties['date']) { $date = [string]$data.date }
  if (-not $date) { $date = (Get-Date).ToString('yyyy-MM-dd') }
  if ($date -notmatch '^\d{4}-\d{2}-\d{2}$') { throw ('bad date: ' + $date) }

  if (-not (Test-Path -LiteralPath $statsDir)) {
    [void](New-Item -ItemType Directory -Path $statsDir -Force)
  }
  $path = Join-Path $statsDir ($date + '.md')
  $updatedMs = 0
  if ($null -ne $data -and $data.PSObject.Properties['updatedAt']) { $updatedMs = $data.updatedAt }
  Write-DocText $path (Build-Markdown (New-ZeroReport $date $updatedMs))
  return 'zeroed'
}

function Send-Http($stream, [int]$code, [string]$reason, [string]$contentType, [string]$body) {
  $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($body)
  $head = 'HTTP/1.1 ' + $code + ' ' + $reason + "`r`n" +
          'Content-Type: ' + $contentType + "`r`n" +
          'Content-Length: ' + $bodyBytes.Length + "`r`n" +
          'Access-Control-Allow-Origin: *' + "`r`n" +
          'Access-Control-Allow-Headers: *' + "`r`n" +
          'Access-Control-Allow-Methods: GET, POST, OPTIONS' + "`r`n" +
          'Cache-Control: no-store' + "`r`n" +
          'Connection: close' + "`r`n`r`n"
  $headBytes = [System.Text.Encoding]::ASCII.GetBytes($head)
  $stream.Write($headBytes, 0, $headBytes.Length)
  if ($bodyBytes.Length -gt 0) { $stream.Write($bodyBytes, 0, $bodyBytes.Length) }
  $stream.Flush()
}

function Read-Request($stream) {
  $buffer = New-Object byte[] 8192
  $ms = New-Object System.IO.MemoryStream
  $headerEnd = -1
  $bytes = $null

  while ($true) {
    $read = 0
    try { $read = $stream.Read($buffer, 0, $buffer.Length) } catch { $read = 0 }
    if ($read -le 0) { break }
    $ms.Write($buffer, 0, $read)
    $bytes = $ms.ToArray()
    if ($bytes.Length -gt 131072) { break }
    $ascii = [System.Text.Encoding]::ASCII.GetString($bytes)
    $idx = $ascii.IndexOf("`r`n`r`n")
    if ($idx -ge 0) { $headerEnd = $idx + 4; break }
  }
  if ($headerEnd -lt 0 -or $null -eq $bytes) { return $null }

  $headerText = [System.Text.Encoding]::ASCII.GetString($bytes, 0, $headerEnd - 4)
  $lines = $headerText -split "`r`n"
  $parts = $lines[0] -split ' '
  if ($parts.Length -lt 2) { return $null }

  $contentLength = 0
  for ($i = 1; $i -lt $lines.Length; $i++) {
    if ($lines[$i] -match '^(?i)Content-Length:\s*(\d+)') { $contentLength = [int]$Matches[1] }
  }
  if ($contentLength -gt 1048576) { $contentLength = 1048576 }

  $bodyBytes = New-Object byte[] $contentLength
  $already = $bytes.Length - $headerEnd
  $copied = [Math]::Min($already, $contentLength)
  if ($copied -gt 0) { [Array]::Copy($bytes, $headerEnd, $bodyBytes, 0, $copied) }
  $have = $copied
  while ($have -lt $contentLength) {
    $read = 0
    try { $read = $stream.Read($bodyBytes, $have, $contentLength - $have) } catch { $read = 0 }
    if ($read -le 0) { break }
    $have += $read
  }

  return @{
    Method = $parts[0].ToUpperInvariant()
    Path = ($parts[1] -split '\?')[0]
    Body = [System.Text.Encoding]::UTF8.GetString($bodyBytes, 0, $have)
  }
}

try {
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
  $listener.Start()
} catch {
  Write-Log ('cannot listen on 127.0.0.1:' + $Port + ' - ' + $_.Exception.Message)
  exit 1
}

Write-Log ('writer started on 127.0.0.1:' + $Port + ', root=' + $Root)

while ($true) {
  $client = $null
  try {
    $client = $listener.AcceptTcpClient()
    $client.ReceiveTimeout = 4000
    $client.SendTimeout = 4000
    $stream = $client.GetStream()
    $req = Read-Request $stream
    if ($null -eq $req) { continue }

    $status = 404
    $reason = 'Not Found'
    $body = '{"ok":false}'
    if ($req.Method -eq 'OPTIONS') {
      $status = 204
      $reason = 'No Content'
      $body = ''
    } elseif ($req.Method -eq 'GET' -and $req.Path -eq '/ping') {
      $status = 200
      $reason = 'OK'
      $body = '{"ok":true,"service":"daily-stats-writer"}'
    } elseif ($req.Method -eq 'POST' -and $req.Path -eq '/report') {
      try {
        $data = $req.Body | ConvertFrom-Json
        $state = Save-Report $data
        $status = 200
        $reason = 'OK'
        $body = '{"ok":true,"state":"' + $state + '"}'
      } catch {
        Write-Log ('report failed: ' + $_.Exception.Message)
        $status = 400
        $reason = 'Bad Request'
        $body = '{"ok":false}'
      }
    } elseif ($req.Method -eq 'POST' -and $req.Path -eq '/reset') {
      try {
        $data = $null
        if ($req.Body -and $req.Body.Trim()) { $data = $req.Body | ConvertFrom-Json }
        $state = Reset-Doc $data
        $status = 200
        $reason = 'OK'
        $body = '{"ok":true,"state":"' + $state + '"}'
      } catch {
        Write-Log ('reset failed: ' + $_.Exception.Message)
        $status = 400
        $reason = 'Bad Request'
        $body = '{"ok":false}'
      }
    }
    Send-Http $stream $status $reason 'application/json; charset=utf-8' $body
  } catch {
    Write-Log ('request error: ' + $_.Exception.Message)
  } finally {
    if ($null -ne $client) {
      try { $client.Close() } catch { }
    }
  }
}

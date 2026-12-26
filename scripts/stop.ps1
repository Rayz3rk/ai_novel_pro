param([switch]$NoPause)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$runtimeDir = Join-Path $taskRoot '.runtime'

function Wait-AnyKey([string]$Message) {
  Write-Host ''
  Write-Host $Message -ForegroundColor DarkGray
  if ($NoPause) { return }
  try { $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown') }
  catch { try { $null = [Console]::ReadKey($true) } catch { Read-Host | Out-Null } }
}

function Get-DescendantIds([int]$RootId) {
  $result = New-Object System.Collections.Generic.List[int]
  $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Select-Object ProcessId, ParentProcessId)
  $queue = New-Object System.Collections.Generic.Queue[int]
  $queue.Enqueue($RootId)
  while ($queue.Count -gt 0) {
    $current = $queue.Dequeue()
    foreach ($child in $all) {
      $childId = [int]$child.ProcessId
      if ([int]$child.ParentProcessId -eq $current -and -not $result.Contains($childId)) {
        $result.Add($childId)
        $queue.Enqueue($childId)
      }
    }
  }
  return $result
}

function Stop-ProcessTree([int]$RootId) {
  $ids = Get-DescendantIds $RootId
  for ($index = $ids.Count - 1; $index -ge 0; $index--) {
    Stop-Process -Id $ids[$index] -Force -ErrorAction SilentlyContinue
  }
  Stop-Process -Id $RootId -Force -ErrorAction SilentlyContinue
}

function Test-OurProcess([object]$Info, [string[]]$Fragments) {
  if (-not $Info -or -not $Info.CommandLine) { return $false }
  $commandLine = $Info.CommandLine.Replace('/', '\')
  $rootText = $taskRoot.Replace('/', '\').TrimEnd('\')
  if ($commandLine.IndexOf($rootText, [StringComparison]::OrdinalIgnoreCase) -lt 0) { return $false }
  foreach ($fragment in $Fragments) {
    if ($commandLine.IndexOf($fragment, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  }
  return $false
}

$targets = @(
  @{ File = 'server.pid'; Label = '书间服务'; Fragments = @('apps\server\dist\main.js') },
  @{ File = 'dev.pid'; Label = '书间开发服务'; Fragments = @('scripts\dev.mjs', 'apps\server\node_modules\tsx\dist\cli.mjs', 'apps\web\node_modules\vite\bin\vite.js') }
)

try {
  $stopped = New-Object System.Collections.Generic.HashSet[int]
  $messages = @()
  foreach ($target in $targets) {
    $pidFile = Join-Path $runtimeDir $target.File
    $processId = 0
    if (Test-Path -LiteralPath $pidFile) {
      $raw = Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
      if ([int]::TryParse("$raw".Trim(), [ref]$processId)) {
        $info = Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue
        if (Test-OurProcess $info $target.Fragments) {
          Stop-ProcessTree $processId
          [void]$stopped.Add($processId)
          $messages += ($target.Label + '（PID ' + $processId + '）')
        }
      }
      Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    }
  }
  # Fallback: also stop launcher processes even if their PID file is missing or stale.
  foreach ($target in $targets) {
    $leftovers = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessId -ne $PID -and (Test-OurProcess $_ $target.Fragments) })
    foreach ($info in $leftovers) {
      $leftId = [int]$info.ProcessId
      if ($stopped.Contains($leftId)) { continue }
      Stop-ProcessTree $leftId
      [void]$stopped.Add($leftId)
      $messages += ($target.Label + '（PID ' + $leftId + '）')
    }
  }
  if ($messages.Count -gt 0) {
    Write-Host ('已停止：' + ($messages -join '；')) -ForegroundColor Green
  } else {
    Write-Host '书间没有在运行。' -ForegroundColor Yellow
  }
  Wait-AnyKey '按任意键关闭此窗口。'
  exit 0
} catch {
  Write-Host ('停止未完成：' + $_.Exception.Message) -ForegroundColor Red
  exit 1
}

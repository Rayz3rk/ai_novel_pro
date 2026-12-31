param([switch]$NoPause)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$configPath = Join-Path $here 'shujian-config.json'
$runtimeDir = Join-Path $here '.runtime'

function Wait-AnyKey([string]$Message) {
  Write-Host ''
  Write-Host $Message -ForegroundColor DarkGray
  if ($NoPause -or [Console]::IsInputRedirected) { return }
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

try {
  $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $projectDir = ([string]$config.projectDir).Trim()
  $port = if ($null -ne $config.port) { [int]$config.port } else { 4318 }
  $nodeEntry = (Join-Path $projectDir 'apps\server\dist\main.js').Replace('/', '\')
  $stopped = New-Object System.Collections.Generic.HashSet[int]
  $messages = @()
  $pidFile = Join-Path $runtimeDir 'shujian-public.pid'

  function Test-PublicProcess([object]$Info) {
    if (-not $Info -or -not $Info.CommandLine) { return $false }
    $commandLine = $Info.CommandLine.Replace('/', '\')
    return ($commandLine.IndexOf($nodeEntry, [StringComparison]::OrdinalIgnoreCase) -ge 0)
  }

  if (Test-Path -LiteralPath $pidFile) {
    $raw = Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    $processId = 0
    if ([int]::TryParse("$raw".Trim(), [ref]$processId)) {
      $info = Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue
      if (Test-PublicProcess $info) {
        Stop-ProcessTree $processId
        [void]$stopped.Add($processId)
        $messages += ('书间公网服务（PID ' + $processId + '）')
      }
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  }

  if ($stopped.Count -eq 0 -and $port -ge 1 -and $port -le 65535) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
    foreach ($listener in $listeners) {
      $ownerId = [int]$listener.OwningProcess
      if ($ownerId -le 0 -or $stopped.Contains($ownerId)) { continue }
      $info = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId" -ErrorAction SilentlyContinue
      if (Test-PublicProcess $info) {
        Stop-ProcessTree $ownerId
        [void]$stopped.Add($ownerId)
        $messages += ('书间公网服务（PID ' + $ownerId + '）')
      }
    }
  }

  if ($messages.Count -gt 0) {
    Write-Host ('已停止：' + ($messages -join '；')) -ForegroundColor Green
  } else {
    Write-Host '书间公网服务没有在运行。' -ForegroundColor Yellow
  }
  Wait-AnyKey '按任意键关闭此窗口。'
  exit 0
} catch {
  Write-Host ('停止未完成：' + $_.Exception.Message) -ForegroundColor Red
  exit 1
}

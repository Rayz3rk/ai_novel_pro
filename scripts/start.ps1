param([switch]$Production, [switch]$NoPause)
$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $taskRoot

$runtimeDir = Join-Path $taskRoot '.runtime'
$logsDir = Join-Path $taskRoot 'logs'
New-Item -ItemType Directory -Force -Path $runtimeDir, $logsDir | Out-Null

function Wait-AnyKey([string]$Message) {
  Write-Host ''
  Write-Host $Message -ForegroundColor DarkGray
  if ($NoPause) { return }
  try { $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown') }
  catch { try { $null = [Console]::ReadKey($true) } catch { Read-Host | Out-Null } }
}

function Test-Http([string]$Url) {
  try { $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2 -ErrorAction Stop; return ($response.StatusCode -eq 200) } catch { return $false }
}

function Show-LogTail([string[]]$Files) {
  foreach ($file in $Files) {
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $tail = @(Get-Content -LiteralPath $file -Tail 12 -ErrorAction SilentlyContinue)
    if ($tail.Count -eq 0) { continue }
    Write-Host "--- $file ---" -ForegroundColor DarkYellow
    $tail | ForEach-Object { Write-Host $_ }
  }
}

function Get-TaskNodePath {
  $candidates = @((Join-Path $taskRoot '.runtime/node.exe'))
  $installed = Get-Command node -ErrorAction SilentlyContinue
  if ($installed) { $candidates += $installed.Source }
  $candidates += Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe'
  foreach ($candidate in $candidates) {
    if (-not (Test-Path -LiteralPath $candidate)) { continue }
    $version = & $candidate -p 'process.versions.node'
    if ([version]$version -ge [version]'24.0.0') { return $candidate }
  }
  throw '请安装 Node.js 24 LTS 后重试：https://nodejs.org/'
}

function Get-RunningProcess([string]$PidFile, [string]$ScriptPath) {
  if (-not (Test-Path -LiteralPath $PidFile)) { return $null }
  $raw = Get-Content -LiteralPath $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1
  $processId = 0
  if (-not [int]::TryParse("$raw".Trim(), [ref]$processId)) { Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue; return $null }
  $info = Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue
  $commandLine = if ($info -and $info.CommandLine) { $info.CommandLine.Replace('/', '\') } else { '' }
  $expected = $ScriptPath.Replace('/', '\')
  if ($info -and $commandLine.IndexOf($expected, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $info }
  Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
  return $null
}

function Start-Background([string]$NodePath, [string]$ScriptPath, [string]$PidFile, [string]$OutLog, [string]$ErrLog) {
  $process = Start-Process -FilePath $NodePath -ArgumentList @("`"$ScriptPath`"") -WorkingDirectory $taskRoot -WindowStyle Hidden -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog -PassThru
  Set-Content -LiteralPath $PidFile -Value $process.Id -Encoding ascii
  return $process
}

function Wait-Ready([System.Diagnostics.Process]$Process, [string[]]$Urls, [int]$Seconds, [string]$ErrLog, [string]$OutLog, [string]$PidFile) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $Process.Refresh()
    if ($Process.HasExited) { break }
    $ready = $true
    foreach ($url in $Urls) { if (-not (Test-Http $Url)) { $ready = $false; break } }
    if ($ready) { return $true }
    Start-Sleep -Milliseconds 500
  }
  if (-not $Process.HasExited) { Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
  Show-LogTail @($ErrLog, $OutLog)
  return $false
}

$taskNodePath = Get-TaskNodePath
$env:PATH = (Split-Path -Parent $taskNodePath) + [IO.Path]::PathSeparator + $env:PATH

$script:taskPnpmPath = $null
function Require-Pnpm {
  if ($script:taskPnpmPath) { return }
  $taskPnpmCandidates = @(
    (Join-Path $taskRoot '.runtime/pnpm.cmd'),
    (Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/fallback/pnpm.cmd')
  )
  $taskInstalledPnpm = Get-Command pnpm -CommandType Application -ErrorAction SilentlyContinue
  if ($taskInstalledPnpm) { $taskPnpmCandidates += $taskInstalledPnpm.Source }
  foreach ($taskPnpmCandidate in ($taskPnpmCandidates | Select-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $taskPnpmCandidate -PathType Leaf)) { continue }
    $taskPnpmVersion = & $taskPnpmCandidate --version 2>$null | Select-Object -Last 1
    if ($LASTEXITCODE -eq 0 -and "$taskPnpmVersion" -match '^11\.\d+\.\d+') {
      $script:taskPnpmPath = $taskPnpmCandidate
      # Build scripts also invoke pnpm; the child processes need the same command.
      $env:PATH = (Split-Path -Parent $taskPnpmCandidate) + [IO.Path]::PathSeparator + $env:PATH
      return
    }
  }
  throw '需要安装依赖或重新构建，但没有找到 pnpm 11。请安装 pnpm 11，或使用附带运行环境的 Windows 便携包。'
}

$taskRuntimePort = if ($env:PORT) { $env:PORT } else { '4318' }
$taskApiUrl = 'http://127.0.0.1:' + $taskRuntimePort
$taskServerBuild = Join-Path $taskRoot 'apps/server/dist/main.js'
$taskPostgresBuild = Join-Path $taskRoot 'apps/server/dist/postgres-worker.js'
$taskMigrationBuild = Join-Path $taskRoot 'apps/server/dist/migrate.js'
$taskWebBuild = Join-Path $taskRoot 'apps/web/dist/index.html'

if ($Production) {
  $pidFile = Join-Path $runtimeDir 'server.pid'
  $outLog = Join-Path $logsDir 'server.out.log'
  $errLog = Join-Path $logsDir 'server.err.log'
  if (Test-Path -LiteralPath (Join-Path $taskRoot '.distribution.json')) {
    foreach ($taskRequired in @('apps/server/dist/main.js', 'apps/server/dist/postgres-worker.js', 'apps/server/dist/migrate.js', 'apps/web/dist/index.html', 'scripts/prepare-runtime.mjs')) {
      if (-not (Test-Path -LiteralPath (Join-Path $taskRoot $taskRequired))) { throw '发布包文件不完整，请重新完整解压到一个新目录。' }
    }
    & $taskNodePath (Join-Path $PSScriptRoot 'prepare-runtime.mjs')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } else {
    Write-Host '书间 · 正在检查本地依赖' -ForegroundColor DarkGreen
    $taskDependencyPaths = @('apps/server/node_modules/fastify/package.json', 'apps/server/node_modules/pg/package.json')
    $taskDependenciesReady = $true
    foreach ($taskDependencyPath in $taskDependencyPaths) {
      if (-not (Test-Path -LiteralPath (Join-Path $taskRoot $taskDependencyPath))) { $taskDependenciesReady = $false }
    }
    if (-not $taskDependenciesReady) {
      Require-Pnpm
      & $taskPnpmPath install --frozen-lockfile
      if ($LASTEXITCODE -ne 0) { throw '依赖安装失败，请查看上方错误。' }
    }
    $taskRebuild = (-not (Test-Path -LiteralPath $taskServerBuild)) -or (-not (Test-Path -LiteralPath $taskWebBuild)) -or (-not (Test-Path -LiteralPath $taskPostgresBuild)) -or (-not (Test-Path -LiteralPath $taskMigrationBuild))
    if (-not $taskRebuild) {
      $taskBuildTime = (Get-Item -LiteralPath $taskServerBuild).LastWriteTimeUtc
      $taskSourceDirs = @('apps/server/src', 'apps/web/src', 'packages/contracts/src')
      foreach ($taskSourceDir in $taskSourceDirs) {
        if (Get-ChildItem -LiteralPath (Join-Path $taskRoot $taskSourceDir) -Recurse -File | Where-Object { $_.LastWriteTimeUtc -gt $taskBuildTime } | Select-Object -First 1) { $taskRebuild = $true; break }
      }
      foreach ($taskConfig in @('pnpm-lock.yaml', 'package.json', 'apps/web/package.json', 'apps/server/package.json', 'apps/web/vite.config.ts', 'apps/server/tsup.config.ts')) {
        if ((Get-Item -LiteralPath (Join-Path $taskRoot $taskConfig)).LastWriteTimeUtc -gt $taskBuildTime) { $taskRebuild = $true }
      }
    }
    if ($taskRebuild) {
      Require-Pnpm
      Write-Host '正在构建书间，首次启动需要稍候。' -ForegroundColor DarkGreen
      & $taskPnpmPath install --frozen-lockfile
      if ($LASTEXITCODE -ne 0) { throw '依赖校验失败。' }
      & $taskPnpmPath build
      if ($LASTEXITCODE -ne 0) { throw '构建失败，请查看上方错误。' }
    }
  }

  $existing = Get-RunningProcess $pidFile $taskServerBuild
  if ($existing) {
    Write-Host ('书间已在后台运行（PID ' + $existing.ProcessId + '）：' + $taskApiUrl) -ForegroundColor Yellow
    Wait-AnyKey '如需重启，请先双击 stop.bat 停止。按任意键关闭此窗口。'
    exit 0
  }
  if (Test-Http ($taskApiUrl + '/api/health')) {
    Write-Host ('端口 ' + $taskRuntimePort + ' 上已有书间在运行。如需重启，请先双击 stop.bat 停止。') -ForegroundColor Yellow
    Wait-AnyKey '按任意键关闭此窗口。'
    exit 0
  }
  Write-Host '书间正在后台启动……' -ForegroundColor DarkGreen
  $taskProcess = Start-Background $taskNodePath $taskServerBuild $pidFile $outLog $errLog
  if (-not (Wait-Ready $taskProcess @($taskApiUrl + '/api/health') 60 $errLog $outLog $pidFile)) { throw '书间启动未完成，请查看上方日志或 logs 目录。' }
  Write-Host ('书间已在后台启动（PID ' + $taskProcess.Id + '）：' + $taskApiUrl) -ForegroundColor Green
  Write-Host ('运行日志：' + $outLog) -ForegroundColor DarkGray
  Wait-AnyKey '按任意键关闭此窗口；书间会继续在后台运行，停止请双击 stop.bat。'
  exit 0
}

$devScript = Join-Path $PSScriptRoot 'dev.mjs'
$devPidFile = Join-Path $runtimeDir 'dev.pid'
$devOutLog = Join-Path $logsDir 'dev.out.log'
$devErrLog = Join-Path $logsDir 'dev.err.log'
$viteUrl = 'http://127.0.0.1:5173'
Write-Host '书间 · 正在检查本地依赖' -ForegroundColor DarkGreen
$devDependencyPaths = @('apps/server/node_modules/fastify/package.json', 'apps/server/node_modules/pg/package.json', 'apps/server/node_modules/tsx/dist/cli.mjs', 'apps/web/node_modules/vite/bin/vite.js')
$devDependenciesReady = $true
foreach ($taskDependencyPath in $devDependencyPaths) {
  if (-not (Test-Path -LiteralPath (Join-Path $taskRoot $taskDependencyPath))) { $devDependenciesReady = $false }
}
if (-not $devDependenciesReady) {
  Require-Pnpm
  & $taskPnpmPath install --frozen-lockfile
  if ($LASTEXITCODE -ne 0) { throw '依赖安装失败，请查看上方错误。' }
}
$existing = Get-RunningProcess $devPidFile $devScript
if ($existing) {
  Write-Host ('书间开发服务已在后台运行（PID ' + $existing.ProcessId + '）：' + $viteUrl) -ForegroundColor Yellow
  Wait-AnyKey '如需重启，请先双击 stop.bat 停止。按任意键关闭此窗口。'
  exit 0
}
if ((Test-Http ($taskApiUrl + '/api/health')) -or (Test-Http ($viteUrl + '/'))) {
  Write-Host ('端口 ' + $taskRuntimePort + ' 或 5173 上已有书间在运行。如需重启，请先双击 stop.bat 停止。') -ForegroundColor Yellow
  Wait-AnyKey '按任意键关闭此窗口。'
  exit 0
}
Write-Host '书间开发服务正在后台启动……' -ForegroundColor DarkGreen
$devProcess = Start-Background $taskNodePath $devScript $devPidFile $devOutLog $devErrLog
$devHealthUrl = $taskApiUrl + '/api/health'
$devViteReadyUrl = $viteUrl + '/'
if (-not (Wait-Ready $devProcess @($devHealthUrl, $devViteReadyUrl) 60 $devErrLog $devOutLog $devPidFile)) { throw '书间开发服务启动未完成，请查看上方日志或 logs 目录。' }
Write-Host ('书间开发服务已在后台启动（PID ' + $devProcess.Id + '）：' + $viteUrl) -ForegroundColor Green
Write-Host ('前端地址 ' + $viteUrl + '，后端 ' + $taskApiUrl + '；运行日志：' + $devOutLog) -ForegroundColor DarkGray
Wait-AnyKey '按任意键关闭此窗口；开发服务会继续在后台运行，停止请双击 stop.bat。'
exit 0

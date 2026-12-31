param([switch]$NoPause)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$configPath = Join-Path $here 'shujian-config.json'
$runtimeDir = Join-Path $here '.runtime'
$logsDir = Join-Path $here 'logs'

function Wait-AnyKey([string]$Message) {
  Write-Host ''
  Write-Host $Message -ForegroundColor DarkGray
  if ($NoPause -or [Console]::IsInputRedirected) { return }
  try { $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown') }
  catch { try { $null = [Console]::ReadKey($true) } catch { Read-Host | Out-Null } }
}

function Fail([string]$Message) {
  Write-Host $Message -ForegroundColor Red
  Wait-AnyKey '按任意键关闭此窗口。'
  exit 1
}

function Get-TaskNodePath([string]$ProjectDir) {
  $candidates = @(
    (Join-Path $ProjectDir '.runtime\node.exe')
  )
  $installed = Get-Command node -ErrorAction SilentlyContinue
  if ($installed) { $candidates += $installed.Source }
  $candidates += Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe'
  foreach ($candidate in $candidates) {
    if (-not $candidate -or -not (Test-Path -LiteralPath $candidate)) { continue }
    $version = & $candidate -p 'process.versions.node'
    if ([version]$version -ge [version]'24.0.0') { return $candidate }
  }
  throw '请安装 Node.js 24 LTS 后重试：https://nodejs.org/'
}

function Test-Http([string]$Url) {
  try { $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2 -ErrorAction Stop; return ($response.StatusCode -eq 200) } catch { return $false }
}

function Show-LogTail([string[]]$Files) {
  foreach ($file in $Files) {
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $tail = @(Get-Content -LiteralPath $file -Tail 15 -ErrorAction SilentlyContinue)
    if ($tail.Count -eq 0) { continue }
    Write-Host "--- $file ---" -ForegroundColor DarkYellow
    $tail | ForEach-Object { Write-Host $_ }
  }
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

try {
  if (-not (Test-Path -LiteralPath $configPath)) { Fail "未找到配置文件：$configPath" }
  $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $projectDir = ([string]$config.projectDir).Trim()
  if (-not $projectDir) { Fail 'shujian-config.json 缺少 projectDir。' }
  $lanIp = ([string]$config.lanIp).Trim()
  $publicHost = ([string]$config.publicHost).Trim()
  $publicPort = if ($null -ne $config.publicPort) { [int]$config.publicPort } else { 0 }
  $port = if ($null -ne $config.port) { [int]$config.port } else { 4318 }
  $bindHost = if ($config.bindHost) { ([string]$config.bindHost).Trim() } else { '0.0.0.0' }
  if ($port -lt 1 -or $port -gt 65535) { Fail '端口必须是 1–65535 之间的整数。' }
  $nodeEntry = Join-Path $projectDir 'apps\server\dist\main.js'
  if (-not (Test-Path -LiteralPath $nodeEntry)) { Fail "未找到构建产物：$nodeEntry`n请先在项目目录运行 pnpm build。" }

  New-Item -ItemType Directory -Force -Path $runtimeDir, $logsDir | Out-Null
  $pidFile = Join-Path $runtimeDir 'shujian-public.pid'
  $outLog = Join-Path $logsDir 'shujian-public.out.log'
  $errLog = Join-Path $logsDir 'shujian-public.err.log'
  $healthUrl = "http://127.0.0.1:$port/api/health"

  $running = Get-RunningProcess $pidFile $nodeEntry
  if ($running) {
    Write-Host "书间公网服务已在运行（PID $($running.ProcessId)）。" -ForegroundColor Yellow
    Write-Host "  局域网：http://${lanIp}:$port/"
    if ($publicPort -gt 0 -and $publicHost) { Write-Host "  公网：http://${publicHost}:$publicPort/" }
    Wait-AnyKey '按任意键关闭此窗口，服务会继续运行。'
    exit 0
  }
  if (Test-Http $healthUrl) {
    Write-Host "端口 $port 上已有书间服务在运行（可能是本机启动脚本启动的）。" -ForegroundColor Yellow
    Write-Host '请先运行项目里的 stop.bat，再运行本脚本。'
    Wait-AnyKey '按任意键关闭此窗口。'
    exit 1
  }

  $nodePath = Get-TaskNodePath $projectDir
  $allowed = @($config.allowedHosts | ForEach-Object { ([string]$_).Trim().ToLower() } | Where-Object { $_ })
  $env:HOST = $bindHost
  $env:PORT = [string]$port
  $env:NOVEL_PUBLIC_ACCESS = '1'
  $env:NOVEL_ALLOWED_HOSTS = ($allowed -join ',')
  Remove-Item Env:NOVEL_TRUST_PROXY -ErrorAction SilentlyContinue

  Write-Host "正在启动书间公网服务（$bindHost`:$port）……" -ForegroundColor Cyan
  $process = Start-Process -FilePath $nodePath -ArgumentList @("`"$nodeEntry`"") -WorkingDirectory $projectDir -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
  Set-Content -LiteralPath $pidFile -Value $process.Id -Encoding ascii

  $ready = $false
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    $process.Refresh()
    if ($process.HasExited) { break }
    if (Test-Http $healthUrl) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) {
    if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    Show-LogTail @($errLog, $outLog)
    Fail '公网服务启动失败，请查看上面的日志。'
  }

  Write-Host ''
  Write-Host "书间公网服务已启动（PID $($process.Id)）" -ForegroundColor Green
  Write-Host "  局域网地址：http://${lanIp}:$port/"
  Write-Host "  本机地址：  http://127.0.0.1:$port/"
  if ($publicPort -gt 0 -and $publicHost) {
    Write-Host "  公网地址：  http://${publicHost}:$publicPort/" -ForegroundColor Green
  } elseif ($publicHost) {
    Write-Host "  公网地址：  待配置——在 NPS 后台新建 TCP 隧道，目标填 ${lanIp}:$port，再把生成的公网端口填入 shujian-config.json 的 publicPort" -ForegroundColor Yellow
  }
  Write-Host "  访问名单：  $(if ($allowed.Count -gt 0) { $allowed -join ', ' } else { '未限制（仅建议临时使用）' })"
  Write-Host "  运行日志：  $outLog"
  Write-Host '  停止服务：  运行 stop-shujian-public.bat'
  Write-Host ''
  Write-Host '登录账号需提前在项目本机用 pnpm account list 确认；公网模式关闭了公开注册。' -ForegroundColor DarkGray
  Wait-AnyKey '按任意键关闭此窗口，公网服务会继续在后台运行。'
  exit 0
} catch {
  Write-Host ('启动未完成：' + $_.Exception.Message) -ForegroundColor Red
  Wait-AnyKey '按任意键关闭此窗口。'
  exit 1
}

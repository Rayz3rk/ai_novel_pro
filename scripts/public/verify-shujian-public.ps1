param([switch]$NoPause)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$config = Get-Content -LiteralPath (Join-Path $here 'shujian-config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$lanIp = ([string]$config.lanIp).Trim()
$port = if ($null -ne $config.port) { [int]$config.port } else { 4318 }
$publicHost = ([string]$config.publicHost).Trim()
$publicPort = if ($null -ne $config.publicPort) { [int]$config.publicPort } else { 0 }

function Get-Status([string]$Url) {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 8 -ErrorAction Stop
    return [int]$response.StatusCode
  } catch {
    try {
      if ($_.Exception.Response -and $_.Exception.Response.StatusCode) { return [int]$_.Exception.Response.StatusCode }
    } catch { }
    return 0
  }
}

function Check([string]$Label, [string]$Url, [int[]]$Expected) {
  $status = Get-Status $Url
  $ok = $Expected -contains $status
  $shown = if ($status -eq 0) { '无法连接' } else { "HTTP $status" }
  $color = if ($ok) { 'Green' } else { 'Red' }
  Write-Host ("{0}  {1}  {2}  {3}" -f $(if ($ok) { '[通过]' } else { '[失败]' }), $Label, $Url, $shown) -ForegroundColor $color
  return $ok
}

$results = @()
$results += Check '本机健康检查' "http://127.0.0.1:$port/api/health" @(200)
$results += Check '局域网健康检查' "http://${lanIp}:$port/api/health" @(200)
$results += Check '局域网登录页' "http://${lanIp}:$port/" @(200)
$results += Check '未登录访问作品应被拒绝' "http://${lanIp}:$port/api/books" @(401)
if ($publicPort -gt 0 -and $publicHost) {
  $results += Check '公网健康检查' "http://${publicHost}:$publicPort/api/health" @(200)
  $results += Check '公网登录页' "http://${publicHost}:$publicPort/" @(200)
  $results += Check '公网未登录访问作品应被拒绝' "http://${publicHost}:$publicPort/api/books" @(401)
} else {
  Write-Host '尚未配置 publicPort，跳过公网地址检查。请在 NPS 后台创建隧道后把公网端口填入 shujian-config.json。' -ForegroundColor Yellow
}

Write-Host ''
if ($results -contains $false) {
  Write-Host '存在未通过的检查。局域网项失败请确认公网服务已启动、lanIp 正确；公网项失败请确认 NPS 客户端在线、隧道已开启且目标为 lanIp:port，并优先用手机移动数据验证。' -ForegroundColor Yellow
} else {
  Write-Host '全部检查通过。' -ForegroundColor Green
}
if (-not $NoPause -and -not [Console]::IsInputRedirected) {
  Write-Host ''
  Write-Host '按任意键关闭此窗口。' -ForegroundColor DarkGray
  try { $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown') } catch { }
}
if ($results -contains $false) { exit 1 }
exit 0

param(
  [string]$Url = "https://onlineweb.zhihuishu.com/onlinestuh5",
  [int]$Port = 9222,
  [string]$Profile = "$env:TEMP\zhs-profile",
  [string]$Browser = ""
)

$ErrorActionPreference = "Stop"
if (-not $Browser) {
  foreach ($c in @(
      "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
      "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
      "C:\Program Files\Google\Chrome\Application\chrome.exe",
      "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe")) {
    if (Test-Path $c) { $Browser = $c; break }
  }
}
$edge = $Browser
if (-not (Test-Path $edge)) { throw "找不到 Edge: $edge" }

New-Item -ItemType Directory -Force -Path $Profile | Out-Null

# 复用已在监听调试端口的实例
try {
  $v = Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 3
  Write-Host "调试端口已在监听: $($v.Browser)" -ForegroundColor Green
  Write-Host "当前页面:" -ForegroundColor DarkGray
  (Invoke-RestMethod "http://127.0.0.1:$Port/json/list" -TimeoutSec 5) |
    Where-Object { $_.type -eq 'page' } | Select-Object title, url | Format-List
  return
} catch { }

Start-Process -FilePath $edge -ArgumentList @(
  "--remote-debugging-port=$Port",
  "--remote-allow-origins=*",
  "--user-data-dir=$Profile",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--autoplay-policy=no-user-gesture-required",
  $Url
) | Out-Null

for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 700
  try {
    $v = Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 2
    Write-Host "Edge 已启动，调试端口 $Port 就绪: $($v.Browser)" -ForegroundColor Green
    return
  } catch { }
}
throw "Edge 启动了但调试端口 $Port 没起来"
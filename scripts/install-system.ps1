param(
  [Parameter(Mandatory = $true)][string]$SourceApp,
  [Parameter(Mandatory = $true)][string]$TargetRoot,
  [Parameter(Mandatory = $true)][string]$Log
)

$ErrorActionPreference = 'Stop'

function Write-Log([string]$Message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -LiteralPath $Log -Value $line -Encoding utf8
  Write-Output $line
}

try {
  $sourceApp = (Resolve-Path -LiteralPath $SourceApp).Path
  $targetRoot = (Resolve-Path -LiteralPath $TargetRoot).Path
  $targetApp = Join-Path $targetRoot 'resources\app'
  if (-not (Test-Path -LiteralPath $targetApp)) { throw "找不到目标：$targetApp" }

  Write-Log '停止所有 MarkdownPreview 进程'
  Get-Process MarkdownPreview -ErrorAction SilentlyContinue | Stop-Process -Force
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 250
    if (-not (Get-Process MarkdownPreview -ErrorAction SilentlyContinue)) { break }
  }
  if (Get-Process MarkdownPreview -ErrorAction SilentlyContinue) { throw '进程未能退出' }

  $backup = Join-Path $targetRoot ('resources\app.backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  Write-Log "备份旧版到 $backup"
  Copy-Item -LiteralPath $targetApp -Destination $backup -Recurse -Force

  Write-Log '替换 resources\app'
  try {
    Remove-Item -LiteralPath $targetApp -Recurse -Force
    Copy-Item -LiteralPath $sourceApp -Destination $targetApp -Recurse -Force

    $guide = Join-Path (Split-Path -Parent $sourceApp) '使用说明.txt'
    if (Test-Path -LiteralPath $guide) {
      Copy-Item -LiteralPath $guide -Destination (Join-Path $targetRoot '使用说明.txt') -Force
    }

    $assets = Join-Path $targetApp 'dist\assets'
    $bundle = Get-ChildItem -LiteralPath $assets -Filter 'index-*.js' | Sort-Object Name | Select-Object -Last 1
    if (-not $bundle) { throw '安装后找不到 index-*.js' }
    $html = Get-Content -LiteralPath (Join-Path $targetApp 'dist\index.html') -Raw
    if ($html -notmatch [regex]::Escape($bundle.Name)) { throw 'index.html 与 JS 资源不一致' }
  } catch {
    Write-Log "安装失败，回滚：$($_.Exception.Message)"
    if (Test-Path -LiteralPath $targetApp) { Remove-Item -LiteralPath $targetApp -Recurse -Force }
    Copy-Item -LiteralPath $backup -Destination $targetApp -Recurse -Force
    throw
  }
  Write-Log "已安装：$($bundle.Name)"

  $exe = Join-Path $targetRoot 'MarkdownPreview.exe'
  $desktop = [Environment]::GetFolderPath('Desktop')
  $lnk = Join-Path $desktop 'Markdown 预览器.lnk'
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($lnk)
  $sc.TargetPath = $exe
  $sc.WorkingDirectory = $targetRoot
  $sc.IconLocation = "$exe,0"
  $sc.Description = 'Markdown 预览器'
  $sc.Save()
  Write-Log "快捷方式：$lnk"
  Write-Log 'DONE'
  exit 0
} catch {
  Write-Log "FAILED: $($_.Exception.Message)"
  exit 1
}

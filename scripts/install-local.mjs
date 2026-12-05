// 把最新桌面版安装到当前用户的 %LOCALAPPDATA%\MarkdownPreview，
// 更新桌面快捷方式并重启应用。只用于 Windows 本地开发机。
//
// 用法：先 pnpm build，再 node scripts/install-local.mjs
// 目标目录固定为 LocalAppData：D:\Application\MarkdownPreview 的 ACL 仅管理员可写。

import { cp, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'release', 'MarkdownPreview')
const localAppData = process.env.LOCALAPPDATA
const dest = localAppData ? path.join(localAppData, 'MarkdownPreview') : ''
const sourceExe = path.join(source, 'MarkdownPreview.exe')
const destExe = dest ? path.join(dest, 'MarkdownPreview.exe') : ''

function escapePs(value) {
  return value.replace(/'/g, "''")
}

async function exists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

if (process.platform !== 'win32' || !localAppData) {
  console.error('install-local 只支持 Windows，且需要 LOCALAPPDATA 环境变量')
  process.exit(1)
}

if (!(await exists(path.join(root, 'dist', 'index.html')))) {
  console.error('找不到 dist/，请先执行 pnpm build')
  process.exit(1)
}

console.log('· 关闭正在运行的 Markdown 预览器（含旧安装目录）…')
// 必须按进程名全部关闭：旧版 D:\Application\MarkdownPreview 会占住单实例锁，
// 只关 LocalAppData 下的进程时，新版启动后会立刻被旧实例顶掉。
const stopScript = `
Get-Process MarkdownPreview -ErrorAction SilentlyContinue | Stop-Process -Force
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 250
  if (-not (Get-Process MarkdownPreview -ErrorAction SilentlyContinue)) { break }
}
if (Get-Process MarkdownPreview -ErrorAction SilentlyContinue) {
  throw '旧进程未能退出，请手动关闭后再试'
}
`
execFileSync('powershell.exe', ['-NoProfile', '-Command', stopScript], { stdio: 'inherit' })

console.log('· 重新打包桌面版…')
execFileSync(process.execPath, [path.join(root, 'scripts', 'package-desktop.mjs')], {
  stdio: 'inherit',
  cwd: root,
})

if (!(await exists(sourceExe))) throw new Error('打包产物缺少 MarkdownPreview.exe')

if (await exists(destExe)) {
  console.log('· 更新 resources\\app…')
  await rm(path.join(dest, 'resources', 'app'), { recursive: true, force: true })
  await cp(path.join(source, 'resources', 'app'), path.join(dest, 'resources', 'app'), {
    recursive: true,
  })
  const guide = path.join(source, '使用说明.txt')
  if (await exists(guide)) await cp(guide, path.join(dest, '使用说明.txt'))
} else {
  console.log('· 首次安装，复制完整运行时…')
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  await cp(source, dest, { recursive: true })
}

// 安装后自检：index.html 必须引用实际存在的 index-*.js
const installedDist = path.join(dest, 'resources', 'app', 'dist')
const assets = await readdir(path.join(installedDist, 'assets'))
const bundle = assets.filter((name) => /^index-.*\.js$/.test(name)).sort().pop()
if (!bundle) throw new Error('安装后找不到 index-*.js')
const html = await readFile(path.join(installedDist, 'index.html'), 'utf8')
if (!html.includes(bundle)) throw new Error('安装后的 index.html 与 JS 资源不一致')
console.log(`· 已安装：${dest}`)
console.log(`· 界面资源：${bundle}`)

console.log('· 更新桌面快捷方式…')
const shortcutScript = `
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop 'Markdown 预览器.lnk'
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnk)
$sc.TargetPath = '${escapePs(destExe)}'
$sc.WorkingDirectory = '${escapePs(dest)}'
$sc.IconLocation = '${escapePs(destExe)},0'
$sc.Description = 'Markdown 预览器'
$sc.Save()
Write-Output $lnk
`
const shortcut = execFileSync('powershell.exe', ['-NoProfile', '-Command', shortcutScript], {
  encoding: 'utf8',
}).trim()
console.log(`· 快捷方式：${shortcut}`)

// 调试环境可能带着 ELECTRON_RUN_AS_NODE=1，直接启动会让 Electron 退化成 Node
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
spawn(destExe, [], { cwd: dest, detached: true, stdio: 'ignore', env }).unref()
console.log('· 已启动最新版')

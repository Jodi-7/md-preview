// 把最新桌面版覆盖安装到 D:\Application\MarkdownPreview（需要 UAC 提权），
// 更新桌面快捷方式并重启应用。失败时可改用 install-local.mjs 安装到用户目录。
//
// 用法：先 pnpm build，再 node scripts/install-system.mjs

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const targetRoot = 'D:\\Application\\MarkdownPreview'
const targetExe = path.join(targetRoot, 'MarkdownPreview.exe')
const sourceApp = path.join(root, 'release', 'MarkdownPreview', 'resources', 'app')
const script = path.join(root, 'scripts', 'install-system.ps1')
const log = path.join(root, 'release', 'install-system.log')

if (process.platform !== 'win32') {
  console.error('install-system 只支持 Windows')
  process.exit(1)
}

if (!existsSync(path.join(root, 'dist', 'index.html'))) {
  console.error('找不到 dist/，请先执行 pnpm build')
  process.exit(1)
}

console.log('· 重新打包桌面版…')
execFileSync(process.execPath, [path.join(root, 'scripts', 'package-desktop.mjs')], {
  stdio: 'inherit',
  cwd: root,
})

if (!existsSync(path.join(sourceApp, 'package.json'))) {
  throw new Error('打包产物缺少 resources/app')
}
if (existsSync(log)) rmSync(log, { force: true })

const command = `& '${script}' -SourceApp '${sourceApp}' -TargetRoot '${targetRoot}' -Log '${log}'`
const encoded = Buffer.from(command, 'utf16le').toString('base64')
const elevate = `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}' -Wait -PassThru; exit $p.ExitCode`

console.log('· 请求管理员权限覆盖 D:\\Application\\MarkdownPreview…')
let ok = false
try {
  execFileSync('powershell.exe', ['-NoProfile', '-Command', elevate], { stdio: 'inherit' })
  ok = true
} catch (error) {
  console.error(`提权安装失败：${error instanceof Error ? error.message : String(error)}`)
}

if (existsSync(log)) {
  console.log(readFileSync(log, 'utf8').replace(/^\uFEFF/, '').trim())
}

if (!ok || !existsSync(targetExe)) {
  console.error('没有完成 D:\\Application 覆盖；可改用 pnpm install:local 安装到用户目录')
  process.exit(1)
}

// 调试环境可能带着 ELECTRON_RUN_AS_NODE=1，直接启动会让 Electron 退化成 Node
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
spawn(targetExe, [], { cwd: targetRoot, detached: true, stdio: 'ignore', env }).unref()
console.log('· 已启动 D:\\Application\\MarkdownPreview 最新版')

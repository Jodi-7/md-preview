// Electron 主进程：开一个原生窗口，把 dist/ 里的界面装进去，
// 并负责文件系统相关的 IPC（读写、目录扫描、本地图片路径）。
const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const MARKDOWN_RE = /\.(md|markdown|mdown|mkd)$/i
const SKIP_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', 'dist', 'build', 'out',
  '.next', '.nuxt', '.cache', '.turbo', 'coverage', 'vendor',
])
const MAX_FILES = 4000
const MAX_DEPTH = 12

let mainWindow = null
/** 启动 / 加载期间收到的文件，等渲染进程主动来取（app:initial） */
let pendingFiles = []
/** 渲染进程是否已经注册好监听（调用过 app:initial）；否则 IPC 消息会丢 */
let rendererReady = false

function fileFromArgv(argv) {
  // 打包后 argv[0] 是 exe；开发时 argv[1] 是项目目录
  return argv
    .slice(1)
    .filter((arg) => !arg.startsWith('-') && MARKDOWN_RE.test(arg))
    .map((arg) => path.resolve(arg))
}

function focusWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
}

function sendOpenFiles(files) {
  if (files.length === 0) return
  // 页面还在加载时先排队：ipcRenderer 没有监听者时消息会被直接丢弃
  if (mainWindow && !mainWindow.isDestroyed() && rendererReady) {
    mainWindow.webContents.send('app:open-files', files)
    focusWindow()
  } else {
    pendingFiles.push(...files)
  }
}

/** 导航目标是否还是应用自己的页面（query / hash 变化算同一个页面） */
function sameDocumentUrl(url, appUrl) {
  try {
    const next = new URL(url)
    const base = new URL(appUrl)
    return (
      next.protocol === base.protocol &&
      next.host === base.host &&
      next.pathname === base.pathname
    )
  } catch {
    return false
  }
}

/** 是否同源（file: 链接的 host 都是空，按同源处理，一律拦下） */
function sameOriginUrl(url, appUrl) {
  try {
    const next = new URL(url)
    const base = new URL(appUrl)
    return next.protocol === base.protocol && next.host === base.host
  } catch {
    return false
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 720,
    minHeight: 520,
    backgroundColor: '#f5f6f9',
    title: 'Markdown 预览器',
    // 与界面 .brand-mark 同款图标；打包后 electron/ 整个目录会被复制进 resources/app
    icon: path.join(__dirname, 'icon.ico'),
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  const devUrl = process.env.MDP_DEV_URL
  const indexPath = path.join(__dirname, '..', 'dist', 'index.html')
  const appUrl = devUrl ?? pathToFileURL(indexPath).href
  rendererReady = false
  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(indexPath)
  }

  // 刷新 / 重新加载时监听者会消失，期间到达的文件先排队
  mainWindow.webContents.on('did-start-loading', () => {
    rendererReady = false
  })

  // 正文里的相对链接一旦触发整页导航，SPA 会被卸载成白屏且再也回不来。
  // 渲染进程已经拦截；这里再兜一层：除应用页面外的一切跳转都不允许。
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (sameDocumentUrl(url, appUrl)) return
    event.preventDefault()
    // 同源的其它路径是不存在的应用内路由，静默拦下；真正的站外链接交给系统浏览器
    if (/^https?:/i.test(url) && !sameOriginUrl(url, appUrl)) shell.openExternal(url)
  })

  // 渲染进程异常退出会留下整片白窗口；自动重载一次，连续崩溃再提示
  let crashReloadAt = 0
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    const now = Date.now()
    if (now - crashReloadAt < 10000) {
      dialog.showErrorBox('界面进程异常退出', `原因：${details.reason}\n请重新启动应用。`)
      return
    }
    crashReloadAt = now
    mainWindow?.reload()
  })

  // 站外链接交给系统浏览器，不要在应用窗口里打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开文件…',
          accelerator: 'CmdOrCtrl+O',
          click: async () => {
            const result = await dialog.showOpenDialog(mainWindow, {
              title: '打开 Markdown 文件',
              properties: ['openFile'],
              filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] }],
            })
            if (!result.canceled && result.filePaths[0]) sendOpenFiles([result.filePaths[0]])
          },
        },
        {
          label: '打开文件夹…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: async () => {
            const result = await dialog.showOpenDialog(mainWindow, {
              title: '打开文档目录',
              properties: ['openDirectory'],
            })
            if (!result.canceled && result.filePaths[0]) {
              mainWindow.webContents.send('app:open-folder', result.filePaths[0])
            }
          },
        },
        { type: 'separator' },
        { label: '关闭窗口', role: 'close' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/* ------------------------------------------------------------------ */
/* 文件系统 IPC                                                         */
/* ------------------------------------------------------------------ */

async function scanDirectory(root) {
  const files = []
  async function walk(dir, prefix, depth) {
    if (files.length >= MAX_FILES || depth > MAX_DEPTH) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(full, rel, depth + 1)
        continue
      }
      if (!MARKDOWN_RE.test(entry.name)) continue
      try {
        const stat = await fs.stat(full)
        files.push({ rel, size: stat.size, mtime: stat.mtimeMs })
      } catch {
        /* 单个文件读不到就跳过 */
      }
    }
  }
  await walk(root, '', 0)
  return { rootName: path.basename(root), files }
}

ipcMain.handle('dialog:openFile', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '打开 Markdown 文件',
    properties: ['openFile'],
    filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd'] }],
  })
  return result.canceled ? null : result.filePaths[0] ?? null
})

ipcMain.handle('dialog:openFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '打开文档目录',
    properties: ['openDirectory'],
  })
  return result.canceled ? null : result.filePaths[0] ?? null
})

ipcMain.handle('fs:scan', async (_event, root) => scanDirectory(root))

ipcMain.handle('fs:read', async (_event, filePath) => fs.readFile(filePath, 'utf8'))

ipcMain.handle('fs:write', async (_event, filePath, text) => {
  await fs.writeFile(filePath, text, 'utf8')
  const stat = await fs.stat(filePath)
  return { mtime: stat.mtimeMs, size: stat.size }
})

// 粘贴图片：渲染进程只传二进制内容，目录由主进程按需创建（assets/）
ipcMain.handle('fs:writeBinary', async (_event, filePath, data) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, Buffer.from(data))
  const stat = await fs.stat(filePath)
  return { mtime: stat.mtimeMs, size: stat.size }
})

ipcMain.handle('fs:stat', async (_event, filePath) => {
  try {
    const stat = await fs.stat(filePath)
    return { mtime: stat.mtimeMs, size: stat.size }
  } catch {
    return null
  }
})

ipcMain.handle('fs:exists', async (_event, filePath) => {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
})

// 全文搜索：对扫描清单逐文件匹配，纯本地、不建索引。
// 上限与渲染进程的 search.ts 一致，极端目录也不会拖住主进程太久。
const SEARCH_MAX_HITS = 200
const SEARCH_MAX_FILE_BYTES = 8 * 1024 * 1024

ipcMain.handle('fs:search', async (_event, root, query) => {
  const keyword = String(query ?? '').trim().toLowerCase()
  if (!keyword) return []

  const { files } = await scanDirectory(root)
  const hits = []
  for (const file of files) {
    if (hits.length >= SEARCH_MAX_HITS) break
    if (file.size > SEARCH_MAX_FILE_BYTES) continue
    let text
    try {
      text = await fs.readFile(path.join(root, file.rel), 'utf8')
    } catch {
      continue
    }
    const lines = text.split(/\r?\n/)
    let perFile = 0
    for (let index = 0; index < lines.length && perFile < 8 && hits.length < SEARCH_MAX_HITS; index += 1) {
      const raw = lines[index]
      if (!raw.toLowerCase().includes(keyword)) continue
      perFile += 1
      hits.push({ path: file.rel, name: path.basename(file.rel), line: index + 1, snippet: raw.trim().slice(0, 160) })
    }
  }
  return hits
})

ipcMain.on('shell:reveal', (_event, filePath) => {
  shell.showItemInFolder(filePath)
})

ipcMain.handle('app:initial', () => {
  // 渲染进程在这里才真正具备接收 onOpenFiles 的能力
  rendererReady = true
  const files = pendingFiles
  pendingFiles = []
  if (files.length > 0) focusWindow()
  return files
})

/* ------------------------------------------------------------------ */
/* 启动                                                                 */
/* ------------------------------------------------------------------ */

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  pendingFiles = fileFromArgv(process.argv)

  app.on('second-instance', (_event, argv) => {
    const files = fileFromArgv(argv)
    if (files.length > 0) sendOpenFiles(files)
    else if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    buildMenu()
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

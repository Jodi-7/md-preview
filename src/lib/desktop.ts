import type { DocEntry, Library, SearchHit } from '../types'

export interface DesktopScan {
  rootName: string
  files: { rel: string; size: number; mtime: number }[]
}

export interface DesktopBridge {
  isDesktop: true
  platform: string
  openFileDialog(): Promise<string | null>
  openFolderDialog(): Promise<string | null>
  scan(root: string): Promise<DesktopScan>
  read(filePath: string): Promise<string>
  write(filePath: string, text: string): Promise<{ mtime: number; size: number }>
  /** 写二进制文件（粘贴图片用），父目录不存在时由主进程创建 */
  writeBinary(filePath: string, data: ArrayBuffer): Promise<{ mtime: number; size: number }>
  stat(filePath: string): Promise<{ mtime: number; size: number } | null>
  exists(filePath: string): Promise<boolean>
  toUrl(filePath: string): string
  reveal(filePath: string): void
  search(root: string, query: string): Promise<SearchHit[]>
  /** Electron 新版已弃用 File.path，统一走 webUtils 取拖入文件的真实路径 */
  pathForFile(file: File): string
  initialFiles(): Promise<string[]>
  onOpenFiles(callback: (files: string[]) => void): () => void
  onOpenFolder(callback: (folder: string) => void): () => void
}

type WindowWithDesktop = Window & { desktop?: DesktopBridge }

export const desktopBridge: DesktopBridge | null =
  typeof window !== 'undefined' ? ((window as WindowWithDesktop).desktop ?? null) : null

export const isDesktop = desktopBridge !== null

function joinPath(root: string, rel: string): string {
  const base = root.replace(/[\\/]+$/, '')
  const separator = base.includes('\\') ? '\\' : '/'
  return `${base}${separator}${rel.split('/').join(separator)}`
}

function dirName(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return index < 0 ? '' : filePath.slice(0, index)
}

/** 图片统一存到文档同目录的 assets/ 下，返回绝对路径 */
function assetPathFor(docFile: string, fileName: string): string {
  const dir = dirName(docFile)
  const separator = dir.includes('\\') ? '\\' : '/'
  return `${dir}${separator}assets${separator}${fileName.replace(/[\\/]/g, '_')}`
}

function baseName(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return index < 0 ? filePath : filePath.slice(index + 1)
}

function dirOf(rel: string): string {
  const index = rel.lastIndexOf('/')
  return index < 0 ? '' : rel.slice(0, index)
}

function rank(doc: DocEntry): number {
  return /(^|\/)readme\.md$/i.test(doc.path) ? 0 : 1
}

function compareDocs(a: DocEntry, b: DocEntry): number {
  const byRank = rank(a) - rank(b)
  if (byRank !== 0) return byRank
  return a.path.localeCompare(b.path, 'zh-Hans-CN', { numeric: true })
}

/** 把相对路径解析成绝对路径；越出根目录则返回 null */
export function resolveInside(root: string, docPath: string, src: string): string | null {
  const decoded = decodeURIComponent(src.split(/[?#]/)[0]).replace(/\\/g, '/')
  if (decoded.startsWith('/') || /^[a-zA-Z]:/.test(decoded)) return null
  // 带协议的地址（https:、mailto: 等）不是文件系统路径；调用方大多已过滤，这里兜底
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded)) return null
  const base = docPath.includes('/') ? docPath.slice(0, docPath.lastIndexOf('/')) : ''
  const segments = `${base}/${decoded}`.split('/')
  const stack: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(segment)
  }
  return joinPath(root, stack.join('/'))
}

/**
 * 桌面版文档库：直接读写本地路径，不需要浏览器授权，
 * 所以刷新后也能凭路径恢复（origin.kind === 'path'）。
 */
export async function libraryFromDesktop(mode: 'file' | 'dir', target: string): Promise<Library> {
  const api = desktopBridge
  if (!api) throw new Error('桌面能力不可用')

  if (mode === 'file') {
    const stat = await api.stat(target)
    if (!stat) throw new Error(`文件不存在：${target}`)
    const name = baseName(target)
    const entry: DocEntry = { path: name, name, dir: '', size: stat.size, mtime: stat.mtime }

    return {
      kind: 'single',
      rootName: name,
      docs: [entry],
      watchable: true,
      origin: { kind: 'path', root: target, isDir: false },
      readDoc: () => api.read(target),
      stat: () => api.stat(target),
      search: (query) => api.search(dirName(target), query),
      writeDoc: async (_path, text) => {
        await api.write(target, text)
      },
      async writeAsset(_docPath, fileName, data) {
        const safeName = fileName.replace(/[\\/]/g, '_')
        await api.writeBinary(assetPathFor(target, safeName), await data.arrayBuffer())
        return `assets/${safeName}`
      },
      async resolveAsset(_docPath, src) {
        if (!src || /^(https?:|data:|blob:|mailto:|\/\/|#)/i.test(src)) return null
        const resolved = resolveInside(dirName(target), '', src)
        if (!resolved) return null
        return (await api.exists(resolved)) ? api.toUrl(resolved) : null
      },
      dispose() {
        /* 路径来源没有需要释放的资源 */
      },
    }
  }

  const { rootName, files } = await api.scan(target)
  const docs = files
    .map((file) => ({
      path: file.rel,
      name: baseName(file.rel),
      dir: dirOf(file.rel),
      size: file.size,
      mtime: file.mtime,
    }))
    .sort(compareDocs)

  return {
    kind: 'directory',
    rootName,
    docs,
    watchable: true,
    origin: { kind: 'path', root: target, isDir: true },
    readDoc: (path) => api.read(joinPath(target, path)),
    stat: (path) => api.stat(joinPath(target, path)),
    search: (query) => api.search(target, query),
    writeDoc: async (path, text) => {
      await api.write(joinPath(target, path), text)
    },
    async writeAsset(docPath, fileName, data) {
      const safeName = fileName.replace(/[\\/]/g, '_')
      await api.writeBinary(assetPathFor(joinPath(target, docPath), safeName), await data.arrayBuffer())
      return `assets/${safeName}`
    },
    async resolveAsset(docPath, src) {
      if (!src || /^(https?:|data:|blob:|mailto:|\/\/|#)/i.test(src)) return null
      const resolved = resolveInside(target, docPath, src)
      if (!resolved) return null
      return (await api.exists(resolved)) ? api.toUrl(resolved) : null
    },
    dispose() {
      /* 路径来源没有需要释放的资源 */
    },
  }
}

export function pathExtension(filePath: string): string {
  const name = baseName(filePath)
  const index = name.lastIndexOf('.')
  return index < 0 ? '' : name.slice(index).toLowerCase()
}

export { baseName as desktopBaseName, dirName as desktopDirName }

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ContentWidth,
  FontSize,
  Library,
  LibraryKind,
  OutlineItem,
  SearchHit,
  Tab,
  Theme,
  ViewMode,
} from './types'
import {
  filesFromDataTransfer,
  libraryFromDirectoryHandle,
  libraryFromFileHandle,
  libraryFromFiles,
  libraryFromSnapshot,
  libraryFromText,
  type FsDirHandle,
  type FsFileHandle,
} from './lib/files'
import { countWords, renderMarkdown, slugify } from './lib/markdown'
import { hrefAnchor, resolveDocHref } from './lib/links'
import { tabId, pickRestoredActiveId } from './lib/tabs'
import { loadPrefs, savePrefs, type Prefs } from './lib/prefs'
import {
  ensureReadPermission,
  loadSession,
  saveSession,
  SNAPSHOT_MAX_FILE_BYTES,
  SNAPSHOT_MAX_TOTAL_BYTES,
  type StoredTab,
} from './lib/session'
import { desktopBridge, libraryFromDesktop } from './lib/desktop'
import {
  imageExtension,
  imageMarkdown,
  insertImageMarkdown,
  normalizeNewlines,
  pastedImageFileName,
} from './lib/assets'
import { scrollPreviewToLine } from './lib/scrollSync'
import { useScrollSync } from './lib/useScrollSync'
import { useMediaQuery } from './lib/useMediaQuery'
import { FileTree, type SearchMode } from './components/FileTree'
import { Icon } from './components/Icon'
import { Outline } from './components/Outline'
import { Toolbar } from './components/Toolbar'
import { TabBar } from './components/TabBar'
import { Editor } from './components/Editor'
import { DocumentView } from './components/DocumentView'
import { ImageViewer } from './components/ImageViewer'
import { PreviewSearch } from './components/PreviewSearch'
import type { ViewerImage } from './lib/imageViewer'
import { EmptyState } from './components/EmptyState'
import { PasteDialog } from './components/PasteDialog'

type SidebarTab = 'files' | 'outline'

const FONT_SCALE: Record<FontSize, number> = { sm: 0.92, md: 1, lg: 1.13 }
const WATCH_INTERVAL = 900
/** 与 app.css 的侧栏断点保持一致：窄屏是抽屉，宽屏是可收起的固定栏 */
const NARROW_QUERY = '(max-width: 880px)'
/** 粘贴图片的大小上限：超过这个体积写盘和预览都会明显变卡 */
const MAX_PASTE_IMAGE_BYTES = 20 * 1024 * 1024

type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<FsDirHandle>
  showOpenFilePicker?: (options?: {
    multiple?: boolean
    types?: { description?: string; accept: Record<string, string[]> }[]
  }) => Promise<FsFileHandle[]>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

export default function App() {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs)
  const [view, setView] = useState<ViewMode>('read')
  const [library, setLibrary] = useState<Library | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [outline, setOutline] = useState<OutlineItem[]>([])
  const [activeHeading, setActiveHeading] = useState('')
  const [tab, setTab] = useState<SidebarTab>('files')
  const [query, setQuery] = useState('')
  const [searchMode, setSearchMode] = useState<SearchMode>('name')
  const [searchResults, setSearchResults] = useState<SearchHit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [restoreCandidates, setRestoreCandidates] = useState<StoredTab[]>([])
  const [findOpen, setFindOpen] = useState(false)
  const [imageViewer, setImageViewer] = useState<{ images: ViewerImage[]; index: number } | null>(
    null,
  )

  /** 窄屏（≤880px）侧栏是抽屉，宽屏是可收起的固定栏，两套状态分开存 */
  const narrow = useMediaQuery(NARROW_QUERY)
  const sidebarCollapsed = prefs.sidebarCollapsed
  /** 侧栏此刻是否真的可见：桌面端看收起状态，移动端看抽屉是否拉开 */
  const sidebarExpanded = narrow ? sidebarOpen : !sidebarCollapsed

  const contentRef = useRef<HTMLDivElement>(null)
  /** 正文根节点：查找条需要它建文本索引 */
  const articleRef = useRef<HTMLElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mirrorRef = useRef<HTMLDivElement>(null)

  const tabsRef = useRef<Tab[]>([])
  /** 与 tabs 同步的 id 列表：关闭/恢复时要在 React 提交前就拿到最新集合 */
  const tabIdsRef = useRef<string[]>([])
  const activeIdRef = useRef<string | null>(null)
  const librariesRef = useRef<Library[]>([])
  const scrollMap = useRef(new Map<string, number>())
  const watchBusy = useRef(false)
  const pendingFocus = useRef<string | null>(null)
  const pendingJump = useRef<{ id: string; line?: number; anchor?: string } | null>(null)
  const searchSeq = useRef(0)
  /**
   * 前台意图序号：每次用户主动打开/切换文档就自增。
   * 异步读文件期间用户又开了别的文档时，只有序号仍是最新的请求才能改 activeId。
   */
  const focusSeq = useRef(0)
  /**
   * 同步记录「谁该在前台」。ref 不依赖 React 提交时机，
   * 会话恢复结束时会用它判断用户是否已经自己选过文档。
   */
  const activeIntentRef = useRef<string | null>(null)
  /** 超大会话快照只提示一次，避免每次自动保存都弹 toast */
  const oversizeNotified = useRef(false)
  /** 每个标签各自的渲染防抖计时器：后台标签的待渲染不能被前台编辑取消 */
  const editTimers = useRef(new Map<string, number>())
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  /** 工具栏上的侧栏开关：收起后焦点落到这里，不至于丢给 body */
  const sidebarToggleRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    tabsRef.current = tabs
    tabIdsRef.current = tabs.map((item) => item.id)
  }, [tabs])

  useEffect(() => {
    activeIdRef.current = activeId
  }, [activeId])

  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme
    savePrefs(prefs)
  }, [prefs])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const activeTab = useMemo(() => tabs.find((item) => item.id === activeId) ?? null, [tabs, activeId])

  // 关掉最后一个文档时顺手收起查找条，避免下次开文档时莫名出现
  useEffect(() => {
    if (!activeId && findOpen) setFindOpen(false)
  }, [activeId, findOpen])

  // 切文档/关标签时收起图片查看器，避免继续显示上一份文档的图集
  useEffect(() => {
    setImageViewer(null)
  }, [activeId])

  // 兜底：activeId 绝不能指向已经关闭的标签，否则内容区会空白。
  // 正常路径（打开/关闭/恢复）都会同步维护，这里只处理遗漏的边界情况。
  useEffect(() => {
    if (!activeId) return
    if (tabs.some((item) => item.id === activeId)) return
    const fallback = tabs[tabs.length - 1]?.id ?? null
    activeIntentRef.current = fallback
    activeIdRef.current = fallback
    setActiveId(fallback)
  }, [tabs, activeId])

  /* ---------------- 打开文档 ---------------- */

  const openTab = useCallback(
    async (
      lib: Library,
      path: string,
      name: string,
      options?: { activate?: boolean },
    ): Promise<string | null> => {
      const activate = options?.activate !== false
      // 序号在 await 之前取：读文件期间用户又开了别的文档时，这次结果不能抢前台
      const seq = activate ? ++focusSeq.current : focusSeq.current
      const id = tabId(lib, path)
      const focus = () => {
        if (!activate || focusSeq.current !== seq) return
        activeIntentRef.current = id
        activeIdRef.current = id
        // 侧栏跟随当前文档：否则恢复/切换标签后可能还停在上一个库
        setLibrary(lib)
        setActiveId(id)
      }

      if (tabIdsRef.current.includes(id)) {
        focus()
        return id
      }

      setLoading(true)
      try {
        const text = await lib.readDoc(path)
        const stat = lib.stat ? await lib.stat(path) : null
        const next: Tab = {
          id,
          path,
          name,
          rootName: lib.rootName,
          lib,
          text,
          savedText: text,
          html: renderMarkdown(text),
          mtime: stat?.mtime ?? Date.now(),
          source: lib.origin,
          read: () => lib.readDoc(path),
          stat: lib.stat ? () => lib.stat!(path) : undefined,
          write: lib.writeDoc ? (value: string) => lib.writeDoc!(path, value) : undefined,
        }
        // id 先同步进 ref，避免同一批里的并发打开重复入栈
        if (!tabIdsRef.current.includes(id)) tabIdsRef.current = [...tabIdsRef.current, id]
        setTabs((prev) => (prev.some((item) => item.id === id) ? prev : [...prev, next]))
        focus()
        return id
      } catch (error) {
        setToast(`打开失败：${messageOf(error)}`)
        return null
      } finally {
        setLoading(false)
      }
    },
    [],
  )

  /** 用户主动切换前台标签（点标签、大纲、搜索命中） */
  const selectTab = useCallback((id: string) => {
    focusSeq.current += 1
    activeIntentRef.current = id
    activeIdRef.current = id
    const target = tabsRef.current.find((item) => item.id === id)
    if (target) setLibrary(target.lib)
    setActiveId(id)
  }, [])

  const adoptLibrary = useCallback(
    (lib: Library, announce?: string) => {
      librariesRef.current.push(lib)
      setLibrary(lib)
      setQuery('')
      setTab('files')
      if (lib.docs[0]) void openTab(lib, lib.docs[0].path, lib.docs[0].name)
      if (announce) setToast(announce)
    },
    [openTab],
  )

  const openFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return
      const relative = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath
      const kind: LibraryKind = files.length === 1 && !relative ? 'single' : 'directory'
      const lib = libraryFromFiles(files, kind)

      if (lib.docs.length === 0) {
        lib.dispose()
        setToast(
          kind === 'single'
            ? '这个文件不是 Markdown，只支持 .md / .markdown / .mdown / .mkd'
            : '这个目录里没有 Markdown 文件',
        )
        return
      }
      adoptLibrary(
        lib,
        lib.watchable
          ? undefined
          : kind === 'directory'
            ? `已打开 ${lib.docs.length} 篇 Markdown（拖入的模式不支持自动刷新）`
            : undefined,
      )
    },
    [adoptLibrary],
  )

  const handleDropped = useCallback(
    async (dataTransfer: DataTransfer) => {
      // 桌面版：拖进来的东西带真实路径，直接按路径打开，能拿到监听与保存能力。
      // Electron 新版弃用了 File.path，优先走 webUtils（preload 的 pathForFile）
      if (desktopBridge) {
        const dropped = Array.from(dataTransfer.files ?? [])
        let target: string | null = null
        for (const file of dropped) {
          let resolved: string | null = null
          try {
            resolved = desktopBridge.pathForFile(file) || null
          } catch {
            resolved = null
          }
          if (!resolved) resolved = (file as File & { path?: string }).path ?? null
          if (resolved) {
            target = resolved
            break
          }
        }
        if (target) {
          const looksMarkdown = /\.(md|markdown|mdown|mkd)$/i.test(target)
          try {
            const lib = await libraryFromDesktop(looksMarkdown ? 'file' : 'dir', target)
            if (lib.docs.length === 0) {
              setToast('这个目录里没有 Markdown 文件')
              return
            }
            adoptLibrary(lib)
          } catch (error) {
            setToast(`打开失败：${messageOf(error)}`)
          }
          return
        }
      }

      try {
        const files = await filesFromDataTransfer(dataTransfer)
        if (files.length === 0) {
          setToast('没有识别到文件，试试用「打开文件夹」')
          return
        }
        await openFiles(files)
      } catch {
        setToast('读取拖入的文件失败，请改用「打开文件夹」')
      }
    },
    [adoptLibrary, openFiles],
  )

  const openFolderPicker = useCallback(async () => {
    if (desktopBridge) {
      const target = await desktopBridge.openFolderDialog()
      if (!target) return
      try {
        const lib = await libraryFromDesktop('dir', target)
        if (lib.docs.length === 0) {
          setToast('这个目录里没有 Markdown 文件')
          return
        }
        adoptLibrary(lib, `已打开 ${lib.docs.length} 篇 Markdown，改动会自动刷新`)
      } catch (error) {
        setToast(`打开目录失败：${messageOf(error)}`)
      }
      return
    }

    const picker = (window as PickerWindow).showDirectoryPicker
    if (!picker) {
      folderInputRef.current?.click()
      return
    }
    try {
      const dir = await picker.call(window, { mode: 'read' })
      const lib = await libraryFromDirectoryHandle(dir)
      if (lib.docs.length === 0) {
        setToast('这个目录里没有 Markdown 文件')
        return
      }
      adoptLibrary(lib, `已打开 ${lib.docs.length} 篇 Markdown，改动会自动刷新`)
    } catch (error) {
      if (!isAbort(error)) setToast(`打开目录失败：${messageOf(error)}`)
    }
  }, [adoptLibrary])

  const openFilePicker = useCallback(async () => {
    if (desktopBridge) {
      const target = await desktopBridge.openFileDialog()
      if (!target) return
      try {
        adoptLibrary(await libraryFromDesktop('file', target))
      } catch (error) {
        setToast(`打开失败：${messageOf(error)}`)
      }
      return
    }

    const picker = (window as PickerWindow).showOpenFilePicker
    if (!picker) {
      fileInputRef.current?.click()
      return
    }
    try {
      const [handle] = await picker.call(window, {
        multiple: false,
        types: [
          {
            description: 'Markdown',
            accept: { 'text/markdown': ['.md', '.markdown', '.mdown', '.mkd'] },
          },
        ],
      })
      const lib = await libraryFromFileHandle(handle)
      adoptLibrary(lib)
    } catch (error) {
      if (!isAbort(error)) setToast(`打开失败：${messageOf(error)}`)
    }
  }, [adoptLibrary])

  /* ---------------- 标签页 ---------------- */

  const closeTab = useCallback((id: string) => {
    const ids = tabIdsRef.current
    const index = ids.indexOf(id)
    if (index < 0) return

    // 先同步更新 id 列表：连点关闭时不会基于旧列表算出错误的邻接标签
    const nextIds = ids.filter((item) => item !== id)
    tabIdsRef.current = nextIds
    setTabs((prev) => prev.filter((item) => item.id !== id))
    scrollMap.current.delete(id)

    if (activeIdRef.current !== id) return

    focusSeq.current += 1
    const targetId = nextIds[Math.min(index, nextIds.length - 1)] ?? null
    activeIntentRef.current = targetId
    activeIdRef.current = targetId
    const target = tabsRef.current.find((item) => item.id === targetId)
    if (target) setLibrary(target.lib)
    setActiveId(targetId)
  }, [])

  const closeAll = useCallback(() => {
    focusSeq.current += 1
    tabIdsRef.current = []
    activeIntentRef.current = null
    activeIdRef.current = null
    setTabs([])
    setActiveId(null)
    scrollMap.current.clear()
  }, [])

  const closeOthers = useCallback(() => {
    const current = activeIdRef.current
    if (!current) return
    focusSeq.current += 1
    tabIdsRef.current = [current]
    setTabs((prev) => prev.filter((item) => item.id === current))
    for (const key of [...scrollMap.current.keys()]) {
      if (key !== current) scrollMap.current.delete(key)
    }
  }, [])

  /* ---------------- 会话恢复 ---------------- */

  const restoreTabs = useCallback(
    async (items: StoredTab[], preferredId: string | null) => {
      // 快照没有 text 说明当初内容超过上限、没有写进会话；恢复成空标签只会白屏，直接跳过
      const missingSnapshots = items.filter(
        (item) => item.kind === 'snapshot' && typeof item.text !== 'string',
      )
      const restorable = items.filter(
        (item) => item.kind !== 'snapshot' || typeof item.text === 'string',
      )

      const groups = new Map<string, StoredTab[]>()
      for (const item of restorable) {
        // path 来源用绝对路径区分同名目录，避免两个 docs/ 被并成一组
        const key =
          item.kind === 'path'
            ? `path:${item.isDir ? 'dir' : 'file'}:${item.target ?? ''}`
            : `${item.kind}:${item.rootName}`
        const list = groups.get(key) ?? []
        list.push(item)
        groups.set(key, list)
      }

      const openedIds: string[] = []
      const openedLibs = new Map<string, Library>()
      const failed: StoredTab[] = []

      for (const list of groups.values()) {
        const head = list[0]
        try {
          const lib =
            head.kind === 'demo'
              ? libraryFromFiles([], 'demo')
              : head.kind === 'path'
                ? await libraryFromDesktop(head.isDir ? 'dir' : 'file', head.target ?? '')
                : head.kind === 'snapshot'
                  ? libraryFromSnapshot(
                      list.map((item) => ({ path: item.path, name: item.name, text: item.text ?? '' })),
                      head.rootName,
                    )
                  : head.kind === 'dir'
                    ? await libraryFromDirectoryHandle(head.handle as FsDirHandle)
                    : await libraryFromFileHandle(head.handle as FsFileHandle)

          librariesRef.current.push(lib)

          for (const item of list) {
            const doc = lib.docs.find((entry) => entry.path === item.path)
            if (!doc) continue
            // 恢复过程不逐个抢前台，最后统一决定，避免最后一个恢复的标签顶掉用户的选择
            await openTab(lib, doc.path, doc.name, { activate: false })
            const id = tabId(lib, doc.path)
            openedIds.push(id)
            openedLibs.set(id, lib)
            if (item.scrollTop) scrollMap.current.set(id, item.scrollTop)
          }
        } catch {
          failed.push(...list)
        }
      }

      // 恢复只在「还没有人占前台」时选标签：
      // 用户在恢复前/恢复中打开的文件优先，绝不能被历史会话顶掉。
      // 用户还可能在恢复途中就关掉了某个历史标签，这里只从仍然存在的标签里选。
      if (activeIntentRef.current === null) {
        const targetId = pickRestoredActiveId(openedIds, tabIdsRef.current, preferredId)
        if (targetId) {
          const targetLib = openedLibs.get(targetId)
          if (targetLib) setLibrary(targetLib)
          activeIntentRef.current = targetId
          activeIdRef.current = targetId
          setActiveId(targetId)
        }
      }

      const snapshotCount = restorable.filter(
        (item) => item.kind === 'snapshot' && openedIds.includes(`${item.rootName}::${item.path}`),
      ).length
      if (missingSnapshots.length > 0) {
        setToast(`有 ${missingSnapshots.length} 篇拖拽文档内容过大，未随会话恢复`)
      } else if (snapshotCount > 0) {
        setToast(`已恢复 ${snapshotCount} 篇快照文档（不支持自动刷新与保存）`)
      }

      return failed
    },
    [openTab],
  )

  const resumeRestore = useCallback(async () => {
    const items = restoreCandidates
    setRestoreCandidates([])

    const granted: StoredTab[] = []
    const denied: StoredTab[] = []
    for (const item of items) {
      if (item.kind === 'demo' || item.kind === 'snapshot' || item.kind === 'path') {
        // 示例与快照不需要授权；桌面版按绝对路径恢复，同样不需要授权
        granted.push(item)
        continue
      }
      if (await ensureReadPermission(item.handle)) granted.push(item)
      else denied.push(item)
    }

    // 桌面版路径来源在这里重试；仍然失败说明文件已被移动或删除，而不是没有授权
    const failed = granted.length > 0 ? await restoreTabs(granted, null) : []
    const remaining = [...denied, ...failed]
    if (remaining.length === 0) return
    setRestoreCandidates(remaining)

    if (denied.length > 0 && failed.length > 0) {
      setToast(`${failed.length} 个文件无法读取，另有 ${denied.length} 个文档没有拿到授权`)
    } else if (denied.length > 0) {
      setToast('还有文档没有拿到授权，请在浏览器站点设置中允许文件访问后重试')
    } else {
      setToast(`${failed.length} 个文件无法读取（可能已被移动或删除）`)
    }
  }, [restoreCandidates, restoreTabs])

  // 只在首次挂载时恢复一次
  const restoredRef = useRef(false)
  useEffect(() => {
    if (restoredRef.current) return
    restoredRef.current = true
    void (async () => {
      const stored = await loadSession()
      if (!stored || stored.tabs.length === 0) return
      const failed = await restoreTabs(stored.tabs, stored.activeId)
      if (failed.length > 0) setRestoreCandidates(failed)
    })()
  }, [restoreTabs])

  // 启动参数带来的文件最终要压过会话恢复的结果
  useEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    if (!tabs.some((item) => item.id === target)) return
    pendingFocus.current = null
    selectTab(target)
  }, [tabs, selectTab])

  // 标签或当前文档变化后，把会话写回 IndexedDB
  const persistSession = useCallback(() => {
    const records: StoredTab[] = []
    let snapshotBytes = 0
    let skipped = 0
    for (const item of tabs) {
      if (!item.source) continue
      const record: StoredTab = {
        id: item.id,
        path: item.path,
        name: item.name,
        rootName: item.rootName,
        kind: item.source.kind,
        handle: item.source.handle,
        target: item.source.root,
        isDir: item.source.isDir,
        scrollTop: scrollMap.current.get(item.id) ?? 0,
      }
      // 快照来源把内容一起存下，刷新后恢复成只读标签；
      // 超过上限的标签整条都不存——只存元数据会恢复成空标签（白屏），不如不恢复
      if (item.source.kind === 'snapshot') {
        if (
          item.text.length > SNAPSHOT_MAX_FILE_BYTES ||
          snapshotBytes + item.text.length > SNAPSHOT_MAX_TOTAL_BYTES
        ) {
          skipped += 1
          continue
        }
        record.text = item.text
        snapshotBytes += item.text.length
      }
      records.push(record)
    }
    if (skipped > 0 && !oversizeNotified.current) {
      oversizeNotified.current = true
      setToast(`有 ${skipped} 篇拖拽文档内容过大，未随会话保存`)
    }
    void saveSession({ version: 1, updatedAt: Date.now(), activeId, tabs: records })
  }, [tabs, activeId])

  useEffect(() => {
    const timer = window.setTimeout(persistSession, 800)
    return () => window.clearTimeout(timer)
  }, [persistSession])

  // 刷新/关闭页面前再存一次，保证滚动位置是最新的
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') persistSession()
    }
    window.addEventListener('pagehide', persistSession)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', persistSession)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [persistSession])

  /* ---------------- 全文搜索 ---------------- */

  // 内容模式：关键词 ≥2 字符、防抖 250ms；序号保证只有最新一次请求的结果落地
  useEffect(() => {
    const search = library?.search
    if (searchMode !== 'content' || !search) {
      setSearchResults(null)
      setSearching(false)
      return
    }
    const keyword = query.trim()
    if (keyword.length < 2) {
      setSearchResults(null)
      setSearching(false)
      return
    }

    const seq = ++searchSeq.current
    setSearching(true)
    const timer = window.setTimeout(() => {
      void search(keyword).then(
        (hits) => {
          if (searchSeq.current !== seq) return
          setSearchResults(hits)
          setSearching(false)
        },
        () => {
          if (searchSeq.current !== seq) return
          setSearchResults([])
          setSearching(false)
        },
      )
    }, 250)
    return () => window.clearTimeout(timer)
  }, [library, query, searchMode])

  // 点击命中项：打开（或切换到）目标文档，再把预览滚到命中行
  const handleJumpToHit = useCallback(
    (hit: SearchHit) => {
      if (!library) return
      const id = tabId(library, hit.path)
      // data-line 是 0 起的源码行号，命中行号从 1 起
      const scrollWhenReady = () => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (!tabsRef.current.some((item) => item.id === id)) return
            if (activeIdRef.current !== id) selectTab(id)
            if (contentRef.current) {
              scrollPreviewToLine(contentRef.current, hit.line - 1)
              scrollMap.current.set(id, contentRef.current.scrollTop)
            }
          }),
        )
      }

      if (tabsRef.current.some((item) => item.id === id)) {
        scrollWhenReady()
        return
      }
      pendingJump.current = { id, line: hit.line - 1 }
      void openTab(library, hit.path, hit.name)
    },
    [library, openTab, selectTab],
  )

  /** 等目标文档挂载后把预览滚到锚点：先按原 id 找，再按 slugify 兜底 */
  const scrollToAnchor = useCallback((anchor: string, tabId?: string) => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const scroller = contentRef.current
        if (!scroller) return
        const target =
          document.getElementById(anchor) ?? document.getElementById(slugify(anchor))
        if (!target) return
        const offset =
          target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
        scroller.scrollTo({ top: Math.max(0, offset - 20) })
        const id = tabId ?? activeIdRef.current
        if (id) scrollMap.current.set(id, scroller.scrollTop)
      }),
    )
  }, [])

  // 点击正文里的站内链接：在应用内打开，绝不交给浏览器整页导航
  const openLinkedDoc = useCallback(
    (href: string) => {
      const current = tabsRef.current.find((item) => item.id === activeIdRef.current)
      if (!current) return
      const path = resolveDocHref(current.path, href)
      if (!path) {
        setToast('只能打开当前文档库里的相对链接')
        return
      }
      const doc =
        current.lib.docs.find((item) => item.path === path) ??
        current.lib.docs.find((item) => item.path.toLowerCase() === path.toLowerCase()) ??
        current.lib.docs.find((item) => item.path === `${path}.md`)
      if (!doc) {
        setToast(
          current.lib.kind === 'single'
            ? '单文件模式打不开同目录的其他文档，请先用「打开文件夹」'
            : `找不到文件：${path}`,
        )
        return
      }
      const anchor = hrefAnchor(href)
      const id = tabId(current.lib, doc.path)
      if (tabsRef.current.some((item) => item.id === id)) {
        selectTab(id)
        if (anchor) scrollToAnchor(anchor, id)
        return
      }
      if (anchor) pendingJump.current = { id, anchor }
      void openTab(current.lib, doc.path, doc.name)
    },
    [openTab, scrollToAnchor, selectTab],
  )

  // 新开的标签就位后，执行「跳到命中行 / 锚点」
  useEffect(() => {
    const jump = pendingJump.current
    if (!jump || !tabs.some((item) => item.id === jump.id)) return
    pendingJump.current = null
    const line = jump.line
    if (line !== undefined) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!contentRef.current) return
          scrollPreviewToLine(contentRef.current, line)
          scrollMap.current.set(jump.id, contentRef.current.scrollTop)
        }),
      )
      return
    }
    if (jump.anchor) scrollToAnchor(jump.anchor, jump.id)
  }, [tabs, scrollToAnchor])

  /* ---------------- 编辑与保存 ---------------- */

  const applyText = useCallback((id: string, text: string) => {
    setTabs((prev) => prev.map((item) => (item.id === id ? { ...item, text } : item)))
    const pending = editTimers.current.get(id)
    if (pending !== undefined) window.clearTimeout(pending)
    const timer = window.setTimeout(() => {
      editTimers.current.delete(id)
      setTabs((prev) =>
        prev.map((item) => (item.id === id ? { ...item, html: renderMarkdown(item.text) } : item)),
      )
    }, 140)
    editTimers.current.set(id, timer)
  }, [])

  const updateText = useCallback(
    (text: string) => {
      const id = activeIdRef.current
      if (!id) return
      applyText(id, text)
    },
    [applyText],
  )

  /**
   * 粘贴图片：写进文档同目录的 assets/，再把 Markdown 插到光标处。
   * 写盘是异步的，期间用户可能继续输入甚至切走标签，所以插入前重新取一次内容与光标。
   */
  const handlePasteImage = useCallback(
    (file: File, range: { start: number; end: number }) => {
      const current = tabsRef.current.find((item) => item.id === activeIdRef.current)
      if (!current) return
      if (!imageExtension(file.type)) {
        setToast(`不支持的图片格式：${file.type || '未知'}`)
        return
      }
      if (file.size > MAX_PASTE_IMAGE_BYTES) {
        setToast('图片超过 20 MB，未保存')
        return
      }
      const writeAsset = current.lib.writeAsset
      if (!writeAsset) {
        setToast(
          current.lib.kind === 'single'
            ? '当前文档没有目录上下文，无法保存图片；请用「打开文件夹」重新打开'
            : '当前文档来源不支持写入图片',
        )
        return
      }

      void (async () => {
        try {
          const src = await writeAsset(current.path, pastedImageFileName(file.type), file)
          const latest = tabsRef.current.find((item) => item.id === current.id)
          if (!latest) return

          const active = activeIdRef.current === current.id
          const area = active ? textareaRef.current : null
          // textarea 的 value 与选区都是 LF 坐标；磁盘读进来的文本可能是 CRLF，
          // 直接拿原文本按选区偏移插入会插到错误位置（甚至插进 \r 和 \n 之间）
          const baseText = area ? area.value : normalizeNewlines(latest.text)
          const at = area
            ? { start: area.selectionStart, end: area.selectionEnd }
            : range
          const inserted = insertImageMarkdown(
            baseText,
            at.start,
            at.end,
            imageMarkdown(src),
          )
          applyText(current.id, inserted.text)

          if (area) {
            requestAnimationFrame(() => {
              const target = textareaRef.current
              if (!target) return
              target.focus()
              target.setSelectionRange(inserted.caret, inserted.caret)
            })
          }
          setToast(`图片已保存到 ${src}`)
        } catch (error) {
          setToast(`图片保存失败：${messageOf(error)}`)
        }
      })()
    },
    [applyText],
  )

  const saveActive = useCallback(async () => {
    const id = activeIdRef.current
    const current = tabsRef.current.find((item) => item.id === id)
    if (!current) return
    if (!current.write) {
      setToast('这个来源不支持写回文件，请用「打开文件夹」重新打开')
      return
    }
    try {
      await current.write(current.text)
      const stat = current.stat ? await current.stat() : null
      setTabs((prev) =>
        prev.map((item) =>
          item.id === current.id ? { ...item, savedText: current.text, mtime: stat?.mtime ?? Date.now() } : item,
        ),
      )
      setToast('已保存')
    } catch (error) {
      setToast(`保存失败：${messageOf(error)}`)
    }
  }, [])

  /* ---------------- 文件监听 ---------------- */

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || watchBusy.current) return
      const watchable = tabsRef.current.filter((item) => item.stat)
      if (watchable.length === 0) return

      watchBusy.current = true
      void (async () => {
        try {
          for (const watched of watchable) {
            const stat = await watched.stat?.()
            if (!stat) continue
            const current = tabsRef.current.find((item) => item.id === watched.id)
            if (!current || stat.mtime === current.mtime) continue

            if (current.text !== current.savedText) {
              setToast('磁盘上的文件已更新，但你有未保存的修改，先保存再刷新')
              continue
            }

            try {
              const text = await current.read()
              setTabs((prev) =>
                prev.map((item) =>
                  item.id === current.id
                    ? { ...item, text, savedText: text, html: renderMarkdown(text), mtime: stat.mtime }
                    : item,
                ),
              )
              setToast('检测到文件变化，已自动刷新')
            } catch {
              /* 文件可能被临时占用，下一轮再试 */
            }
          }
        } finally {
          watchBusy.current = false
        }
      })()
    }, WATCH_INTERVAL)

    return () => window.clearInterval(timer)
  }, [])

  /* ---------------- 滚动位置 ---------------- */

  const handleScroll = useCallback(() => {
    const element = contentRef.current
    const id = activeIdRef.current
    if (!element || !id) return
    scrollMap.current.set(id, element.scrollTop)
  }, [])

  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    element.scrollTop = activeId ? (scrollMap.current.get(activeId) ?? 0) : 0
  }, [activeId, view])

  useScrollSync({
    editorRef: textareaRef,
    mirrorRef,
    previewRef: contentRef,
    text: activeTab?.text ?? '',
    enabled: view === 'split' && activeTab !== null,
  })

  /* ---------------- 其余交互 ---------------- */

  const handleOutline = useCallback((items: OutlineItem[]) => setOutline(items), [])
  const handleActiveHeading = useCallback((id: string) => setActiveHeading(id), [])

  const openImageViewer = useCallback((images: ViewerImage[], index: number) => {
    setImageViewer({ images, index })
    // 更高层浮层打开时，收起查找条和移动端侧栏，避免抢焦点
    setFindOpen(false)
    setSidebarOpen(false)
  }, [])

  const jumpTo = useCallback((id: string) => {
    const target = document.getElementById(id)
    const scroller = contentRef.current
    if (!target || !scroller) return
    const offset = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
    scroller.scrollTo({ top: Math.max(0, offset - 20), behavior: 'smooth' })
    setActiveHeading(id)
  }, [])

  const updatePrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefs((prev) => ({ ...prev, ...patch }))
  }, [])

  /**
   * 收起 / 展开左侧栏。
   * 窄屏侧栏是抽屉，只改会话内的 sidebarOpen；宽屏写进偏好，下次打开仍保持收起。
   */
  const toggleSidebar = useCallback(() => {
    if (narrow) {
      setSidebarOpen((open) => !open)
      return
    }
    // 焦点原本在侧栏里（点箭头或 Tab 过来）时，收起后要落到工具栏按钮，
    // 否则 inert 会让焦点掉到 body；在编辑区按 Ctrl+B 则保持焦点不动。
    const focused = document.activeElement
    const fromSidebar = focused instanceof HTMLElement && Boolean(focused.closest('.sidebar'))
    setPrefs((prev) => ({ ...prev, sidebarCollapsed: !prev.sidebarCollapsed }))
    if (fromSidebar) sidebarToggleRef.current?.focus()
  }, [narrow])

  const openDemo = useCallback(() => {
    adoptLibrary(libraryFromFiles([], 'demo'))
  }, [adoptLibrary])

  const applyPaste = useCallback(
    (text: string) => {
      setPasteOpen(false)
      adoptLibrary(libraryFromText('粘贴的内容.md', text))
    },
    [adoptLibrary],
  )

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.has('demo') || window.location.hash === '#demo') openDemo()
  }, [openDemo])

  // 桌面版：启动参数里的文件、菜单打开的文件、第二个实例传入的文件
  useEffect(() => {
    if (!desktopBridge) return
    let disposed = false

    const openPaths = async (paths: string[]) => {
      for (const target of paths) {
        if (disposed) return
        try {
          const lib = await libraryFromDesktop('file', target)
          const doc = lib.docs[0]
          if (!doc) continue
          librariesRef.current.push(lib)
          setLibrary(lib)
          setQuery('')
          setTab('files')
          const id = await openTab(lib, doc.path, doc.name)
          // 会话恢复可能还在进行；pendingFocus 作为最后一道保险，确保新文件在前台
          if (id) pendingFocus.current = id
        } catch (error) {
          setToast(`打开失败：${messageOf(error)}`)
        }
      }
    }

    // 不再等会话恢复：主进程会把启动文件排队到 app:initial，
    // 渲染进程拿到就打开；前台由 activeIntentRef / focusSeq 保证新文件优先。
    void (async () => {
      const paths = await desktopBridge.initialFiles()
      if (disposed || paths.length === 0) return
      await openPaths(paths)
    })()

    const offFiles = desktopBridge.onOpenFiles((paths) => void openPaths(paths))
    const offFolder = desktopBridge.onOpenFolder((folder) => {
      void (async () => {
        try {
          const lib = await libraryFromDesktop('dir', folder)
          if (lib.docs.length === 0) {
            setToast('这个目录里没有 Markdown 文件')
            return
          }
          adoptLibrary(lib, `已打开 ${lib.docs.length} 篇 Markdown`)
        } catch (error) {
          setToast(`打开目录失败：${messageOf(error)}`)
        }
      })()
    })

    return () => {
      disposed = true
      offFiles()
      offFolder()
    }
  }, [adoptLibrary])

  // 整页拖放
  useEffect(() => {
    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')
    let depth = 0

    const onDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth += 1
      setDragging(true)
    }
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      if (event.dataTransfer) void handleDropped(event.dataTransfer)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [handleDropped])

  // 全局快捷键：Ctrl/⌘ + S 保存，Ctrl/⌘ + B 收起/展开侧栏
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key === 's') {
        event.preventDefault()
        if (imageViewer) return
        void saveActive()
        return
      }
      // Ctrl+Shift+B 留给浏览器/系统，别在这里抢
      if (key === 'b' && !event.shiftKey && !event.altKey) {
        event.preventDefault()
        if (imageViewer) return
        toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [imageViewer, saveActive, toggleSidebar])

  const dirty = activeTab ? activeTab.text !== activeTab.savedText : false
  const meta = useMemo(() => {
    if (!activeTab) return ''
    return `${countWords(activeTab.text).toLocaleString('zh-CN')} 字`
  }, [activeTab])

  const openPaths = useMemo(() => new Set(tabs.map((item) => item.path)), [tabs])

  // 桌面版按路径恢复失败说明文件不在了；只有网页句柄才需要“重新授权”
  const restoreNeedsPermission = restoreCandidates.some(
    (item) => item.kind === 'dir' || item.kind === 'file',
  )
  const restoreHasMissingPath = restoreCandidates.some((item) => item.kind === 'path')
  const restoreText =
    restoreNeedsPermission && restoreHasMissingPath
      ? `上次打开的 ${restoreCandidates.length} 个文档未能恢复（部分文件可能已被移动或删除）`
      : restoreNeedsPermission
        ? `上次打开的 ${restoreCandidates.length} 个文档需要重新授权才能读取`
        : `上次打开的 ${restoreCandidates.length} 个文档无法读取（文件可能已被移动或删除）`

  const preview = activeTab ? (
    <DocumentView
      html={activeTab.html}
      docPath={activeTab.path}
      library={activeTab.lib}
      fontScale={FONT_SCALE[prefs.fontSize]}
      wide={prefs.width === 'wide'}
      dark={prefs.theme === 'dark'}
      onOutline={handleOutline}
      onActiveHeading={handleActiveHeading}
      onOpenLink={openLinkedDoc}
      onImageOpen={openImageViewer}
      expandAll={findOpen}
      externalArticleRef={articleRef}
    />
  ) : null

  const contentPane = (
    <div className="content-shell">
      <div className="content" ref={contentRef} onScroll={handleScroll}>
        {activeTab ? (
          preview
        ) : (
          <EmptyState
            onOpenFiles={() => void openFilePicker()}
            onOpenFolder={() => void openFolderPicker()}
            onDemo={openDemo}
            onPaste={() => setPasteOpen(true)}
          />
        )}
      </div>
      {activeTab && (
        <PreviewSearch
          open={findOpen}
          docKey={activeId ?? ''}
          articleRef={articleRef}
          contentRef={contentRef}
          onOpen={() => setFindOpen(true)}
          onClose={() => setFindOpen(false)}
          blocked={Boolean(imageViewer)}
        />
      )}
    </div>
  )

  return (
    <div className={`app${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`}>
      <aside
        className={`sidebar${sidebarOpen ? ' is-open' : ''}`}
        aria-label="侧栏"
        // 侧栏滑出视野后必须 inert，否则 Tab 还能走进看不见的控件
        inert={imageViewer || !sidebarExpanded ? true : undefined}
      >
        <div className="side-brand">
          <span className="brand-mark" aria-hidden="true">
            M
          </span>
          <div className="brand-text">
            <strong>Markdown 预览器</strong>
            <span>{library ? `${library.rootName} · 仅 Markdown` : '还没有打开文档'}</span>
          </div>
          <button
            type="button"
            className="icon-btn side-collapse"
            onClick={toggleSidebar}
            aria-label="收起侧栏"
            title="收起侧栏（Ctrl / ⌘ + B）"
          >
            <Icon name="chevronLeft" />
          </button>
          <button
            type="button"
            className="icon-btn side-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="收起侧栏"
          >
            ×
          </button>
        </div>

        <div className="side-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'files'}
            className={`tab${tab === 'files' ? ' is-active' : ''}`}
            onClick={() => setTab('files')}
          >
            文件
            {library && <span className="tab-count">{library.docs.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'outline'}
            className={`tab${tab === 'outline' ? ' is-active' : ''}`}
            onClick={() => setTab('outline')}
          >
            大纲
            {outline.length > 0 && <span className="tab-count">{outline.length}</span>}
          </button>
        </div>

        <div className="side-body">
          {tab === 'files' ? (
            <FileTree
              library={library}
              activePath={activeTab?.path ?? null}
              openPaths={openPaths}
              query={query}
              onQueryChange={setQuery}
              searchMode={searchMode}
              onSearchModeChange={setSearchMode}
              searchResults={searchResults}
              searching={searching}
              onJumpToHit={handleJumpToHit}
              onSelect={(path) => {
                if (!library) return
                const doc = library.docs.find((item) => item.path === path)
                if (doc) void openTab(library, doc.path, doc.name)
              }}
              onOpenFiles={() => void openFilePicker()}
              onOpenFolder={() => void openFolderPicker()}
            />
          ) : (
            <Outline outline={outline} activeId={activeHeading} onJump={jumpTo} />
          )}
        </div>

        <div className="side-foot">
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setSidebarOpen(false)
              setPasteOpen(true)
            }}
          >
            粘贴文本
          </button>
          <span className="dot-sep" aria-hidden="true" />
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setSidebarOpen(false)
              openDemo()
            }}
          >
            示例文档
          </button>
        </div>
      </aside>

      {/* 侧栏中缝上的把手：放在 aside 外面，收起后仍能点到它恢复 */}
      <button
        type="button"
        className="sidebar-handle"
        onClick={toggleSidebar}
        aria-label={sidebarExpanded ? '收起侧栏' : '展开侧栏'}
        aria-expanded={sidebarExpanded}
        title={`${sidebarExpanded ? '收起' : '展开'}侧栏（Ctrl / ⌘ + B）`}
      >
        <Icon name={sidebarExpanded ? 'chevronLeft' : 'chevronRight'} size={14} />
      </button>

      <main className="main" inert={imageViewer ? true : undefined}>
        <Toolbar
          title={activeTab?.name ?? 'Markdown 预览器'}
          path={activeTab ? `${activeTab.rootName} / ${activeTab.path}` : ''}
          meta={meta}
          theme={prefs.theme as Theme}
          fontSize={prefs.fontSize as FontSize}
          width={prefs.width as ContentWidth}
          view={view}
          dirty={dirty}
          canSave={Boolean(activeTab?.write)}
          findOpen={findOpen}
          canFind={Boolean(activeTab)}
          sidebarExpanded={sidebarExpanded}
          toggleRef={sidebarToggleRef}
          onFind={() => setFindOpen((open) => !open)}
          onTheme={(next) => updatePrefs({ theme: next })}
          onFontSize={(next) => updatePrefs({ fontSize: next })}
          onWidth={(next) => updatePrefs({ width: next })}
          onView={setView}
          onSave={() => void saveActive()}
          onToggleSidebar={toggleSidebar}
        />

        <TabBar
          tabs={tabs}
          activeId={activeId}
          onSelect={selectTab}
          onClose={closeTab}
          onCloseOthers={closeOthers}
          onCloseAll={closeAll}
        />

        {restoreCandidates.length > 0 && (
          <div className="restore-bar">
            <span>{restoreText}</span>
            <button type="button" className="btn btn-primary btn-xs" onClick={() => void resumeRestore()}>
              {restoreNeedsPermission ? '恢复' : '重试'}
            </button>
            <button type="button" className="btn btn-xs" onClick={() => setRestoreCandidates([])}>
              忽略
            </button>
          </div>
        )}

        {loading && <div className="loading-bar" aria-hidden="true" />}

        {view === 'split' && activeTab ? (
          <div className="workspace">
            <Editor
              value={activeTab.text}
              dirty={dirty}
              onChange={updateText}
              onSave={() => void saveActive()}
              onPasteImage={handlePasteImage}
              textareaRef={textareaRef}
              mirrorRef={mirrorRef}
            />
            {contentPane}
          </div>
        ) : (
          contentPane
        )}
      </main>

      {imageViewer && (
        <ImageViewer
          images={imageViewer.images}
          index={imageViewer.index}
          theme={prefs.theme as Theme}
          onTheme={(next) => updatePrefs({ theme: next })}
          onIndexChange={(index) =>
            setImageViewer((current) => (current ? { ...current, index } : current))
          }
          onClose={() => setImageViewer(null)}
        />
      )}

      {sidebarOpen && (
        <button
          type="button"
          className="scrim"
          aria-label="收起侧栏"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <strong>松手即可预览</strong>
            <span>支持单个 .md 文件，也支持整个文档目录</span>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}

      {pasteOpen && <PasteDialog onClose={() => setPasteOpen(false)} onApply={applyPaste} />}

      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.markdown,.mdown,.mkd,text/markdown"
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void openFiles(files)
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        hidden
        // @ts-expect-error webkitdirectory 是 Chromium/Safari 的非标准属性，React 类型里没有
        webkitdirectory=""
        directory=""
        multiple
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void openFiles(files)
        }}
      />
    </div>
  )
}

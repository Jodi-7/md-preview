import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'
import type { Library, OutlineItem } from '../types'
import { loadMermaid } from '../lib/mermaid'
import { loadKatex } from '../lib/katex'
import { splitIntoChunks } from '../lib/chunks'
import {
  collectViewerImages,
  isAbsoluteImageSource,
  type ViewerImage,
} from '../lib/imageViewer'

interface Props {
  html: string
  docPath: string
  library: Library
  fontScale: number
  wide: boolean
  dark: boolean
  onOutline(items: OutlineItem[]): void
  onActiveHeading(id: string): void
  /** 点击正文里的站内链接（相对路径），由上层决定打开哪个文档 */
  onOpenLink(href: string): void
  /** 点击正文图片，交给上层打开窗口内查看器 */
  onImageOpen(images: ViewerImage[], index: number): void
  /** 查找条打开时一次性挂完所有分块，让全文可搜 */
  expandAll?: boolean
  /** 上层需要拿到正文根节点做查找/高亮 */
  externalArticleRef?: RefObject<HTMLElement | null>
}

const HEADING_SELECTOR = 'h1[id], h2[id], h3[id], h4[id]'

/** 站外网页链接：新开标签 / 系统浏览器，绝不在当前页导航 */
const WEB_HREF_RE = /^(?:https?:)?\/\//i
/** 交给系统处理的协议（邮件、电话） */
const SYSTEM_HREF_RE = /^(?:mailto|tel):/i

export function DocumentView({
  html,
  docPath,
  library,
  fontScale,
  wide,
  dark,
  onOutline,
  onActiveHeading,
  onOpenLink,
  onImageOpen,
  expandAll = false,
  externalArticleRef,
}: Props) {
  const articleRef = useRef<HTMLElement>(null)
  const plan = useMemo(() => splitIntoChunks(html), [html])
  const empty = useMemo(() => plan.chunks.every((chunk) => chunk.trim() === ''), [plan])
  // 大文档先挂首块出首屏，其余块逐帧补齐；小文档一次挂完，行为与过去一致
  const [mounted, setMounted] = useState(() => (plan.chunked ? 1 : plan.chunks.length))

  const attachArticle = useCallback(
    (node: HTMLElement | null) => {
      articleRef.current = node
      if (externalArticleRef) externalArticleRef.current = node
    },
    [externalArticleRef],
  )

  useEffect(() => {
    setMounted(plan.chunked ? 1 : plan.chunks.length)
  }, [plan])

  // 查找一打开就把剩余分块全部挂上，索引才能覆盖全文。
  // 关掉查找后不缩回，避免正在读的位置突然跳走。
  useEffect(() => {
    if (expandAll) setMounted(plan.chunks.length)
  }, [expandAll, plan])

  // 自适应批量补块：两次调度间隔（≈上一块的提交耗时 + 帧等待）超过 120ms 说明
  // 单帧太重，批量减半；低于 60ms 则加 1。文档越大重排越贵，批量会自动收敛。
  const batchRef = useRef(2)
  const lastTickRef = useRef(0)
  useEffect(() => {
    if (expandAll) return
    if (mounted >= plan.chunks.length) return
    const now = performance.now()
    if (lastTickRef.current > 0) {
      const gap = now - lastTickRef.current
      if (gap > 120) batchRef.current = Math.max(1, Math.floor(batchRef.current / 2))
      else if (gap < 60) batchRef.current = Math.min(8, batchRef.current + 1)
    }
    lastTickRef.current = now

    let cancelled = false
    const frame = requestAnimationFrame(() => {
      if (cancelled) return
      setMounted(Math.min(mounted + batchRef.current, plan.chunks.length))
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [plan, mounted, expandAll])

  // 后置增强在「每挂一块」后都要跑一遍；内部各自有幂等保护
  const enhanceKey = `${html}::${mounted}`

  // 代码块复制按钮
  useEffect(() => {
    const root = articleRef.current
    if (!root) return
    const blocks = root.querySelectorAll<HTMLPreElement>('pre.hljs')
    const listeners: Array<() => void> = []

    blocks.forEach((pre) => {
      if (pre.dataset.enhanced === '1') return
      pre.dataset.enhanced = '1'

      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'code-copy'
      button.textContent = '复制'

      const onClick = async () => {
        const code = pre.querySelector('code')?.textContent ?? ''
        try {
          await navigator.clipboard.writeText(code)
          button.textContent = '已复制'
        } catch {
          button.textContent = '复制失败'
        }
        window.setTimeout(() => {
          button.textContent = '复制'
        }, 1600)
      }

      button.addEventListener('click', onClick)
      pre.appendChild(button)
      listeners.push(() => button.removeEventListener('click', onClick))
    })

    return () => {
      for (const off of listeners) off()
    }
  }, [enhanceKey])

  // 相对路径图片：解析成 blob URL
  useEffect(() => {
    const root = articleRef.current
    if (!root) return
    let cancelled = false

    root.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      const src = img.getAttribute('src') ?? ''
      if (!src || img.dataset.local === '1') return
      // 网络图 / data: / blob: 等绝对地址不归本地资源解析管，原样交给渲染器
      if (isAbsoluteImageSource(src)) {
        img.dataset.local = '1'
        return
      }
      void library.resolveAsset(docPath, src).then((url) => {
        if (cancelled) return
        img.dataset.local = '1'
        if (url) {
          img.src = url
        } else {
          img.classList.add('is-missing')
          img.removeAttribute('tabindex')
          img.removeAttribute('role')
          img.removeAttribute('aria-haspopup')
          img.removeAttribute('aria-label')
        }
      })
    })

    return () => {
      cancelled = true
    }
  }, [enhanceKey, docPath, library])

  // 正文图片可点击放大：补上键盘可达性与语义，缺失图不参与
  useEffect(() => {
    const root = articleRef.current
    if (!root) return
    root.querySelectorAll<HTMLImageElement>('.md-body img').forEach((img) => {
      if (img.classList.contains('is-missing')) return
      img.tabIndex = 0
      img.setAttribute('role', 'button')
      img.setAttribute('aria-haspopup', 'dialog')
      if (!img.getAttribute('aria-label')) {
        const alt = (img.getAttribute('alt') ?? '').trim()
        img.setAttribute('aria-label', alt ? `查看图片：${alt}` : '查看图片')
      }
    })
  }, [enhanceKey])

  // Mermaid：只有出现图表时才加载渲染器
  useEffect(() => {
    const root = articleRef.current
    if (!root) return
    const blocks = Array.from(root.querySelectorAll<HTMLPreElement>('pre.mermaid-src'))
    if (blocks.length === 0) return

    let cancelled = false
    void (async () => {
      const mermaid = await loadMermaid(dark)
      for (const [index, pre] of blocks.entries()) {
        if (cancelled) return
        const source = pre.textContent ?? ''
        try {
          const result = await mermaid.render(`mermaid-${Date.now()}-${index}`, source)
          if (cancelled) return
          const figure = document.createElement('div')
          figure.className = 'mermaid-figure'
          figure.innerHTML = typeof result === 'string' ? result : result.svg
          pre.replaceWith(figure)
        } catch (error) {
          if (cancelled) return
          const note = document.createElement('div')
          note.className = 'mermaid-error'
          note.textContent = `Mermaid 渲染失败：${(error as Error).message}`
          pre.replaceWith(note)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [enhanceKey, dark])

  // 公式：KaTeX 同样按需加载
  useEffect(() => {
    const root = articleRef.current
    if (!root) return
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('.math-inline, .math-block'))
    if (nodes.length === 0) return

    let cancelled = false
    void (async () => {
      const katex = await loadKatex()
      if (cancelled) return
      for (const node of nodes) {
        if (node.dataset.katexDone === '1') continue
        const tex = decodeURIComponent(node.dataset.tex ?? '')
        try {
          katex.render(tex, node, {
            displayMode: node.classList.contains('math-block'),
            throwOnError: false,
            output: 'html',
          })
          node.dataset.katexDone = '1'
        } catch {
          node.textContent = `公式错误：${tex}`
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [enhanceKey])

  // 大纲：分块挂载完成后重算，保证大纲完整
  useEffect(() => {
    const root = articleRef.current
    if (!root) return
    const items: OutlineItem[] = Array.from(root.querySelectorAll<HTMLElement>(HEADING_SELECTOR)).map(
      (heading) => ({
        id: heading.id,
        text: heading.textContent?.trim() ?? '',
        level: Number(heading.tagName.slice(1)),
      }),
    )
    onOutline(items)
  }, [enhanceKey, onOutline])

  // 滚动联动：取当前视口内最靠上的标题
  useEffect(() => {
    const root = articleRef.current
    if (!root) return
    const scroller = root.closest('.content')
    const headings = Array.from(root.querySelectorAll<HTMLElement>(HEADING_SELECTOR))
    if (headings.length === 0) return

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible[0]) onActiveHeading(visible[0].target.id)
      },
      { root: scroller, rootMargin: '-16px 0px -68% 0px', threshold: 0 },
    )

    headings.forEach((heading) => observer.observe(heading))
    return () => observer.disconnect()
  }, [enhanceKey, onActiveHeading])

  const style = { '--doc-scale': String(fontScale) } as CSSProperties

  const openImage = useCallback(
    (img: HTMLImageElement) => {
      const root = articleRef.current
      if (!root || img.classList.contains('is-missing')) return false
      const images = collectViewerImages(root)
      const index = images.findIndex((item) => item.element === img)
      if (index < 0) return false
      onImageOpen(images, index)
      return true
    },
    [onImageOpen],
  )

  // 站内链接必须在应用内消化：一旦让浏览器整页导航到 .md，
  // 整个 SPA 会被卸载，界面变成白屏且无法恢复
  const handleContentClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return
    const target = event.target as Element | null
    // 图片优先于图片外层链接：先开查看器，链接在查看器里再提供。
    // 即使图片缺失/未入图集也要拦下默认行为，绝不让外层 <a> 触发整页导航（白屏）。
    if (event.button === 0) {
      const image = target?.closest?.('img') as HTMLImageElement | null
      if (image) {
        event.preventDefault()
        openImage(image)
        return
      }
    }
    const anchor = target?.closest?.('a[href]')
    if (!anchor) return
    const href = (anchor.getAttribute('href') ?? '').trim()
    if (!href || href.startsWith('#')) return
    if (SYSTEM_HREF_RE.test(href)) return

    if (WEB_HREF_RE.test(href)) {
      // 带修饰键 / 中键时交给浏览器按「新标签」处理
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1) return
      // 站外网页链接：强制新开，防止当前页被导航走
      if (anchor.getAttribute('target') !== '_blank') {
        event.preventDefault()
        window.open(href, '_blank', 'noopener,noreferrer')
      }
      return
    }

    // 站内相对链接：无论是否按修饰键都在应用内打开，
    // 否则新标签页会落到不存在的路由（同样白屏）
    event.preventDefault()
    onOpenLink(href)
  }

  const handleContentKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    const image = (event.target as Element | null)?.closest?.('img') as HTMLImageElement | null
    if (!image) return
    event.preventDefault()
    openImage(image)
  }

  return (
    <article
      ref={attachArticle}
      className={`md${wide ? ' is-wide' : ''}`}
      style={style}
      onClick={handleContentClick}
      onAuxClick={handleContentClick}
      onKeyDown={handleContentKeyDown}
    >
      <div className="md-body">
        {empty ? (
          <p className="md-empty">这个文件是空的。</p>
        ) : (
          plan.chunks.slice(0, mounted).map((chunk, index) => (
            <div key={index} className="md-chunk" dangerouslySetInnerHTML={{ __html: chunk }} />
          ))
        )}
      </div>
    </article>
  )
}

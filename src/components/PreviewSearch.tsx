import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import { Icon } from './Icon'
import { buildFindRegex, findTextMatches } from '../lib/find'

const HIGHLIGHT_ALL = 'md-find-all'
const HIGHLIGHT_ACTIVE = 'md-find-active'
const MAX_HITS = 500
const MAX_LIST_ROWS = 200
const SNIPPET_BEFORE = 34
const SNIPPET_AFTER = 52
const MUTATION_DELAY = 220

/** 这些容器里的文字不参与查找：按钮、公式、图表、代码复制按钮等 */
const SKIP_SELECTOR =
  'script, style, button, svg, .katex, .math-inline, .math-block, .code-copy, .mermaid-figure, .md-empty'

interface Props {
  open: boolean
  /** 切换文档时重新建索引；用标签 id 即可 */
  docKey: string
  articleRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLDivElement | null>
  onOpen(): void
  onClose(): void
  /** 有更高层浮层（如图片查看器）时让出 Ctrl/⌘+F 和 Esc */
  blocked?: boolean
}

interface Hit {
  range: Range
  snippet: string
}

function supportsHighlightApi(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'
}

function clearHighlights(): void {
  if (!supportsHighlightApi()) return
  CSS.highlights.delete(HIGHLIGHT_ALL)
  CSS.highlights.delete(HIGHLIGHT_ACTIVE)
}

function paintHighlights(hits: Hit[], active: number): void {
  if (!supportsHighlightApi()) return
  if (hits.length === 0) {
    clearHighlights()
    return
  }

  const all = new Highlight()
  const current = new Highlight()
  hits.forEach((hit, index) => {
    if (index === active) current.add(hit.range)
    else all.add(hit.range)
  })
  CSS.highlights.set(HIGHLIGHT_ALL, all)
  CSS.highlights.set(HIGHLIGHT_ACTIVE, current)
}

/** 命中词前后各留一点上下文；换行压成空格，方便列表单行展示 */
function makeSnippet(text: string, start: number, end: number): string {
  const from = Math.max(0, start - SNIPPET_BEFORE)
  const to = Math.min(text.length, end + SNIPPET_AFTER)
  const body = text.slice(from, to).replace(/\s+/g, ' ').trim()
  return `${from > 0 ? '…' : ''}${body}${to < text.length ? '…' : ''}`
}

export function PreviewSearch({
  open,
  docKey,
  articleRef,
  contentRef,
  onOpen,
  onClose,
  blocked = false,
}: Props) {
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [regexMode, setRegexMode] = useState(false)
  const [hits, setHits] = useState<Hit[]>([])
  const [active, setActive] = useState(0)
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState('')
  const [listOpen, setListOpen] = useState(false)

  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const hitsRef = useRef<Hit[]>([])
  const activeRef = useRef(0)
  const runRef = useRef<(keepActive: boolean) => void>(() => {})

  const scrollToHit = useCallback(
    (hit: Hit, behavior: ScrollBehavior = 'smooth') => {
      const scroller = contentRef.current
      if (!scroller) return
      const rect = hit.range.getBoundingClientRect()
      const box = scroller.getBoundingClientRect()
      const top = scroller.scrollTop + rect.top - box.top - (scroller.clientHeight - rect.height) / 2
      scroller.scrollTo({ top: Math.max(0, top), behavior })
    },
    [contentRef],
  )

  const goTo = useCallback(
    (index: number) => {
      const list = hitsRef.current
      if (list.length === 0) return
      const next = ((index % list.length) + list.length) % list.length
      activeRef.current = next
      setActive(next)
      paintHighlights(list, next)
      scrollToHit(list[next])
    },
    [scrollToHit],
  )

  const runSearch = useCallback(
    (keepActive: boolean) => {
      const article = articleRef.current
      if (!open || !article) return

      clearHighlights()
      const keyword = query.trim()
      if (!keyword) {
        hitsRef.current = []
        activeRef.current = 0
        setHits([])
        setActive(0)
        setTruncated(false)
        setError('')
        return
      }

      const compiled = buildFindRegex(keyword, { caseSensitive, wholeWord, regex: regexMode })
      if (!compiled.regex) {
        hitsRef.current = []
        activeRef.current = 0
        setHits([])
        setActive(0)
        setTruncated(false)
        setError(compiled.error ?? '')
        return
      }

      const found: Hit[] = []
      let cut = false
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const text = node.nodeValue
          if (!text) return NodeFilter.FILTER_REJECT
          const parent = node.parentElement
          if (!parent || parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT
          return NodeFilter.FILTER_ACCEPT
        },
      })

      while (walker.nextNode()) {
        const node = walker.currentNode
        const text = node.nodeValue ?? ''
        const matches = findTextMatches(text, compiled.regex, wholeWord)
        for (const match of matches) {
          if (found.length >= MAX_HITS) {
            cut = true
            break
          }
          const range = document.createRange()
          range.setStart(node, match.start)
          range.setEnd(node, match.end)
          found.push({ range, snippet: makeSnippet(text, match.start, match.end) })
        }
        if (cut) break
      }

      const nextActive = found.length === 0 ? 0 : keepActive ? Math.min(activeRef.current, found.length - 1) : 0
      hitsRef.current = found
      activeRef.current = nextActive
      setHits(found)
      setActive(nextActive)
      setTruncated(cut)
      setError('')
      paintHighlights(found, nextActive)
      if (!keepActive && found.length > 0) scrollToHit(found[0], 'auto')
    },
    [open, query, caseSensitive, wholeWord, regexMode, articleRef, scrollToHit],
  )

  useEffect(() => {
    runRef.current = runSearch
  }, [runSearch])

  // 关键字/选项/文档变化：从第一处重新找
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => runSearch(false))
    return () => cancelAnimationFrame(frame)
  }, [open, docKey, query, caseSensitive, wholeWord, regexMode, runSearch])

  // 关闭时清掉高亮与结果，保留关键字，下次打开继续用
  useEffect(() => {
    if (open) return
    clearHighlights()
    hitsRef.current = []
    activeRef.current = 0
    setHits([])
    setActive(0)
    setTruncated(false)
    setError('')
    setListOpen(false)
  }, [open])

  // 分块补齐、Mermaid/KaTeX 异步替换都会改 DOM：防抖后重建索引，保留当前条
  useEffect(() => {
    if (!open) return
    const article = articleRef.current
    if (!article) return

    let timer = 0
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => runRef.current(true), MUTATION_DELAY)
    })
    observer.observe(article, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [open, docKey, articleRef])

  // Ctrl/⌘+F 全局打开；Esc 关闭。搜索条不在时由浏览器接管默认查找。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (blocked) return
      const mod = event.ctrlKey || event.metaKey
      if (mod && event.key.toLowerCase() === 'f') {
        if (!articleRef.current) return
        event.preventDefault()
        if (!open) onOpen()
        inputRef.current?.focus()
        inputRef.current?.select()
        return
      }
      if (open && event.key === 'Escape') {
        event.preventDefault()
        if (listOpen) setListOpen(false)
        else onClose()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, listOpen, onOpen, onClose, articleRef, blocked])

  // 打开时聚焦输入框；切换文档也重新聚焦，保持连续查找
  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [open, docKey])

  // 点搜索条外面只收起结果列表，不关闭整个查找
  useEffect(() => {
    if (!listOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current
      if (root && !root.contains(event.target as Node)) setListOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [listOpen])

  // 列表打开时把当前条滚进可视区
  useEffect(() => {
    if (!listOpen) return
    const row = listRef.current?.querySelector<HTMLElement>('.findbar-item.is-active')
    row?.scrollIntoView({ block: 'nearest' })
  }, [listOpen, active])

  if (!open) return null

  const total = hits.length
  const countText = error ? '正则无效' : !query.trim() ? '输入关键字' : total === 0 ? '无结果' : `${active + 1} / ${total}${truncated ? '+' : ''}`
  const shown = hits.slice(0, MAX_LIST_ROWS)
  const canNav = total > 0 && !error

  const handleListClick = (event: ReactPointerEvent<HTMLButtonElement>) => {
    // 保持输入框焦点，点完列表还能继续按 Enter 往下跳
    event.preventDefault()
    inputRef.current?.focus({ preventScroll: true })
  }

  return (
    <div className="findbar" role="search" aria-label="在文档内查找" ref={rootRef}>
      <div className="findbar-row">
        <span className="findbar-icon" aria-hidden="true">
          <Icon name="search" size={15} />
        </span>
        <input
          ref={inputRef}
          className={`findbar-input${error ? ' is-error' : ''}`}
          type="text"
          value={query}
          placeholder="在文档中查找"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              goTo(activeRef.current + (event.shiftKey ? -1 : 1))
            } else if (event.key === 'ArrowDown') {
              event.preventDefault()
              goTo(activeRef.current + 1)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              goTo(activeRef.current - 1)
            }
          }}
        />
        <span className={`findbar-count${error ? ' is-error' : ''}`} aria-live="polite">
          {countText}
        </span>
        <button
          type="button"
          className="findbar-btn"
          title="上一处（Shift+Enter）"
          aria-label="上一处"
          disabled={!canNav}
          onClick={() => goTo(activeRef.current - 1)}
        >
          ↑
        </button>
        <button
          type="button"
          className="findbar-btn"
          title="下一处（Enter）"
          aria-label="下一处"
          disabled={!canNav}
          onClick={() => goTo(activeRef.current + 1)}
        >
          ↓
        </button>
        <button
          type="button"
          className={`findbar-btn findbar-list-btn${listOpen ? ' is-on' : ''}`}
          title={listOpen ? '收起结果列表' : '展开结果列表'}
          aria-label="结果列表"
          aria-expanded={listOpen}
          onClick={() => setListOpen((value) => !value)}
        >
          列表
        </button>
        <button type="button" className="findbar-btn findbar-close" title="关闭（Esc）" aria-label="关闭查找" onClick={onClose}>
          ×
        </button>
      </div>

      <div className="findbar-row findbar-options">
        <button
          type="button"
          className={`findbar-opt${caseSensitive ? ' is-on' : ''}`}
          aria-pressed={caseSensitive}
          title="区分大小写"
          onClick={() => setCaseSensitive((value) => !value)}
        >
          Aa
        </button>
        <button
          type="button"
          className={`findbar-opt${wholeWord ? ' is-on' : ''}`}
          aria-pressed={wholeWord}
          title="全词匹配（对英文/数字生效）"
          onClick={() => setWholeWord((value) => !value)}
        >
          整词
        </button>
        <button
          type="button"
          className={`findbar-opt${regexMode ? ' is-on' : ''}`}
          aria-pressed={regexMode}
          title="按正则表达式查找"
          onClick={() => setRegexMode((value) => !value)}
        >
          .*
        </button>
        <span className="findbar-spacer" />
        {error && <span className="findbar-error">{error}</span>}
        {truncated && !error && <span className="findbar-hint">仅高亮前 {MAX_HITS} 处</span>}
      </div>

      {listOpen && (
        <div className="findbar-list" ref={listRef} role="listbox" aria-label="查找结果">
          {error ? (
            <p className="findbar-empty">{error}</p>
          ) : total === 0 ? (
            <p className="findbar-empty">{query.trim() ? '没有匹配项' : '输入关键字开始查找'}</p>
          ) : (
            <>
              {shown.map((hit, index) => (
                <button
                  key={index}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  className={`findbar-item${index === active ? ' is-active' : ''}`}
                  onPointerDown={handleListClick}
                  onClick={() => {
                    goTo(index)
                    setListOpen(false)
                  }}
                >
                  <span className="findbar-item-idx">{index + 1}</span>
                  <span className="findbar-item-text">{hit.snippet}</span>
                </button>
              ))}
              {total > MAX_LIST_ROWS && (
                <p className="findbar-empty">共 {total} 处，仅列出前 {MAX_LIST_ROWS} 条</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

import { useEffect, useState } from 'react'

/**
 * 订阅一条媒体查询，返回当前是否命中。
 *
 * 侧栏要区分两套交互：桌面端（>880px）是「收起 / 展开」固定栏，
 * 移动端是抽屉。仅靠 CSS 没法让按钮的 aria 状态跟着变，
 * 所以这里用 matchMedia 把宽度事实交给 React；没有 matchMedia 的环境一律按 false 处理。
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => readMatches(query))

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const list = window.matchMedia(query)
    const sync = () => setMatches(list.matches)
    // 查询条件变化或跨断点缩放窗口时都要立刻对齐一次，避免先用旧值渲染
    sync()
    if (typeof list.addEventListener === 'function') {
      list.addEventListener('change', sync)
      return () => list.removeEventListener('change', sync)
    }
    // 老版 Safari 只有已废弃的 addListener
    list.addListener(sync)
    return () => list.removeListener(sync)
  }, [query])

  return matches
}

function readMatches(query: string): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia(query).matches
}

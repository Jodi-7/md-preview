/** 图片查看器的纯函数与图集收集，便于单测 */

export interface ViewerImage {
  /** 最终可显示的地址（相对资源已被解析成 blob URL） */
  src: string
  alt: string
  /** 图片外层链接，只保留 http(s) / 协议相对地址 */
  href?: string
  /** 原 <img> 节点，用来在文档里反查图集下标 */
  element: HTMLImageElement
}

export const MIN_IMAGE_SCALE = 0.1
export const MAX_IMAGE_SCALE = 4
/** 适应窗口时四周留白，避免图片贴死边缘 */
export const IMAGE_FIT_PADDING = 24

const WEB_HREF_RE = /^(?:https?:)?\/\//i
const ABSOLUTE_IMAGE_RE = /^(?:https?:|data:|blob:|file:|mailto:|tel:|\/\/)/i

/**
 * 带协议的地址直接交给渲染器，不能按“相对本地路径”解析。
 * 否则网络图片会被误标成缺图占位，既显示异常也点不开查看器。
 */
export function isAbsoluteImageSource(src: string): boolean {
  return ABSOLUTE_IMAGE_RE.test(src.trim())
}

/**
 * 收集正文里可放大的图片。缺图占位、公式/图表内部的图片都不进图集，
 * 否则查看器里会出现打不开的破图。
 */
export function collectViewerImages(root: HTMLElement): ViewerImage[] {
  const result: ViewerImage[] = []
  root.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
    if (img.closest('.mermaid-figure, .katex')) return
    if (img.classList.contains('is-missing')) return

    const src = (img.currentSrc || img.src || img.getAttribute('src') || '').trim()
    if (!src) return

    const anchor = img.closest('a[href]')
    const rawHref = anchor?.getAttribute('href')?.trim() ?? ''
    result.push({
      src,
      alt: (img.getAttribute('alt') ?? '').trim(),
      href: rawHref && WEB_HREF_RE.test(rawHref) ? rawHref : undefined,
      element: img,
    })
  })
  return result
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1
  return Math.min(MAX_IMAGE_SCALE, Math.max(MIN_IMAGE_SCALE, scale))
}

/** 让整张图落进舞台的缩放比例；小图不放大，最多 1:1 */
export function fitScale(
  naturalWidth: number,
  naturalHeight: number,
  boxWidth: number,
  boxHeight: number,
  padding = IMAGE_FIT_PADDING,
): number {
  if (naturalWidth <= 0 || naturalHeight <= 0 || boxWidth <= 0 || boxHeight <= 0) return 1
  const width = Math.max(1, boxWidth - padding * 2)
  const height = Math.max(1, boxHeight - padding * 2)
  return clampScale(Math.min(1, width / naturalWidth, height / naturalHeight))
}

/** 图集前后切换，首尾循环 */
export function stepImageIndex(index: number, delta: number, count: number): number {
  if (count <= 0) return 0
  return ((index + delta) % count + count) % count
}

export function scalePercent(scale: number): number {
  return Math.round(scale * 100)
}

/**
 * 正文链接解析：把 Markdown 里的相对链接解析成「库内路径」。
 * 纯函数，不碰 DOM / React；由界面层决定是否在应用内打开。
 */

/** 带协议（https:、mailto:、file:…）或协议相对地址（//cdn…） */
const EXTERNAL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

function dirOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}

/** 外部链接：交给浏览器 / 系统默认程序，不在应用内打开 */
export function isExternalHref(href: string): boolean {
  return EXTERNAL_RE.test(href.trim())
}

/** 纯页内锚点（#xxx）：保持浏览器默认的跳转行为 */
export function isAnchorHref(href: string): boolean {
  return href.trim().startsWith('#')
}

/**
 * 解析库内相对链接：返回以 / 分隔的库内路径。
 * 外部链接、纯锚点、空链接、以及越出库根的 ../ 都返回 null。
 * 规则与相对图片一致：`/x.md` 相对库根，反斜杠按分隔符处理。
 */
export function resolveDocHref(docPath: string, href: string): string | null {
  const raw = href.trim()
  if (!raw || isExternalHref(raw) || isAnchorHref(raw)) return null

  // 查询串和锚点不参与路径解析；只留下 #/ ? 之前的部分
  const withoutSuffix = raw.split('#')[0].split('?')[0]
  if (!withoutSuffix) return null

  let decoded = withoutSuffix
  try {
    decoded = decodeURIComponent(withoutSuffix)
  } catch {
    /* 非法百分号编码按原样处理，交给后续匹配去判断 */
  }
  decoded = decoded.replace(/\\/g, '/')

  const startDir = decoded.startsWith('/') ? '' : dirOf(docPath)
  const segments = `${startDir}/${decoded.replace(/^\/+/, '')}`.split('/')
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

  return stack.length > 0 ? stack.join('/') : null
}

/** 取出链接里的锚点（不含 #）；解码失败时按原样返回 */
export function hrefAnchor(href: string): string {
  const index = href.indexOf('#')
  if (index < 0) return ''
  const raw = href.slice(index + 1)
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * 编辑模式粘贴图片的纯逻辑：决定存成什么名字、生成 Markdown、算插入位置。
 * 真正的写盘由 Library.writeAsset 负责，这里不碰 IO 与 DOM。
 */

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
}

/** 剪贴板 MIME → 文件扩展名；不认识的图片格式返回 null */
export function imageExtension(mime: string): string | null {
  const normalized = (mime || '').split(';')[0].trim().toLowerCase()
  return MIME_EXT[normalized] ?? null
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

/**
 * 生成粘贴图片的文件名：image-年月日-时分秒-随机串.ext。
 * 随机串是为了同一秒连粘多张图时不会互相覆盖。
 */
export function pastedImageFileName(
  mime: string,
  now: Date = new Date(),
  random: () => number = Math.random,
): string {
  const ext = imageExtension(mime)
  if (!ext) throw new Error(`不支持的图片格式：${mime || '未知'}`)

  const stamp = [
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`,
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
  ].join('-')
  const suffix = Math.floor(random() * 0x10000)
    .toString(16)
    .padStart(4, '0')
  return `image-${stamp}-${suffix}.${ext}`
}

/** 生成 Markdown 图片语法；alt 里的方括号要转义，否则会提前闭合 */
export function imageMarkdown(src: string, alt = '粘贴的图片'): string {
  const safeAlt = alt
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/[[\]]/g, (char) => `\\${char}`)
  return `![${safeAlt}](${src})`
}

/**
 * textarea 的 value / 选区永远按 LF 计；磁盘读进来的文本可能是 CRLF。
 * 用 LF 坐标插入前先归一，否则会插进 `\r` 和 `\n` 之间。
 */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

/**
 * 把图片语法插入到选区，并尽量让它独占一段：
 * 光标在行中间时前后补空行；已经处在空行上时不重复补。
 * 返回新文本与插入后的光标位置，供 textarea 恢复焦点。
 */
export function insertImageMarkdown(
  text: string,
  start: number,
  end: number,
  snippet: string,
): { text: string; caret: number } {
  const length = text.length
  const from = Math.max(0, Math.min(start, end, length))
  const to = Math.max(0, Math.min(Math.max(start, end), length))
  const before = text.slice(0, from)
  const after = text.slice(to)

  let prefix = ''
  if (before !== '' && !before.endsWith('\n\n')) {
    prefix = before.endsWith('\n') ? '\n' : '\n\n'
  }

  let suffix = ''
  if (after !== '' && !after.startsWith('\n\n')) {
    suffix = after.startsWith('\n') ? '\n' : '\n\n'
  }

  return {
    text: `${before}${prefix}${snippet}${suffix}${after}`,
    caret: from + prefix.length + snippet.length,
  }
}

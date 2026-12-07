/**
 * 预览区查找的纯匹配逻辑：只处理字符串与正则，不碰 DOM。
 * 界面层负责把命中的 start/end 映射成 Range 并交给 CSS Custom Highlight API。
 */

export interface FindOptions {
  /** 区分大小写，默认关闭 */
  caseSensitive?: boolean
  /** 全词匹配；只对英文/数字/下划线生效，中文按普通子串处理 */
  wholeWord?: boolean
  /** 把关键字当作正则表达式 */
  regex?: boolean
}

export interface TextMatch {
  /** 相对文本节点的起始偏移 */
  start: number
  /** 相对文本节点的结束偏移（不含） */
  end: number
}

export interface CompiledFind {
  /** 关键字为空或正则非法时为 null */
  regex: RegExp | null
  /** 正则非法时的中文提示；其余情况为 null */
  error: string | null
}

const WORD_CHAR_RE = /[A-Za-z0-9_]/

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 编译查找规则。空关键字返回 null，不当作错误。
 * 每次调用都返回新的 RegExp，避免 g 标志的 lastIndex 在多次查找间串状态。
 */
export function buildFindRegex(query: string, options: FindOptions = {}): CompiledFind {
  const keyword = query.trim()
  if (!keyword) return { regex: null, error: null }

  const flags = options.caseSensitive ? 'g' : 'gi'
  try {
    const pattern = options.regex ? keyword : escapeRegExp(keyword)
    return { regex: new RegExp(pattern, flags), error: null }
  } catch {
    return { regex: null, error: '正则表达式无效' }
  }
}

/** 全词匹配：只看关键字首尾是否紧邻英文/数字/下划线 */
export function isWholeWord(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : ''
  const after = end < text.length ? text[end] : ''
  return !WORD_CHAR_RE.test(before) && !WORD_CHAR_RE.test(after)
}

/**
 * 在一段文本里找出所有命中。regex 必须是带 g 标志的规则；
 * 零长度匹配会跳过并手动推进 lastIndex，防止 execute 死循环。
 */
export function findTextMatches(text: string, regex: RegExp, wholeWord = false): TextMatch[] {
  const matches: TextMatch[] = []
  regex.lastIndex = 0

  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1
      continue
    }

    const start = match.index
    const end = start + match[0].length
    if (!wholeWord || isWholeWord(text, start, end)) matches.push({ start, end })
  }

  regex.lastIndex = 0
  return matches
}

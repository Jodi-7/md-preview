import { describe, expect, it } from 'vitest'
import {
  imageExtension,
  imageMarkdown,
  insertImageMarkdown,
  normalizeNewlines,
  pastedImageFileName,
} from '../src/lib/assets'

describe('imageExtension', () => {
  it('把常见剪贴板 MIME 映射成扩展名', () => {
    expect(imageExtension('image/png')).toBe('png')
    expect(imageExtension('image/jpeg')).toBe('jpg')
    expect(imageExtension('image/jpg')).toBe('jpg')
    expect(imageExtension('image/webp')).toBe('webp')
    expect(imageExtension('image/svg+xml')).toBe('svg')
  })

  it('忽略大小写与 charset 参数', () => {
    expect(imageExtension('IMAGE/PNG; charset=binary')).toBe('png')
  })

  it('不是图片时返回 null', () => {
    expect(imageExtension('text/plain')).toBeNull()
    expect(imageExtension('')).toBeNull()
  })
})

describe('pastedImageFileName', () => {
  it('按时间与随机串生成可读文件名', () => {
    const now = new Date(2026, 11, 2, 16, 0, 35)
    expect(pastedImageFileName('image/png', now, () => 0.5)).toBe(
      'image-20261202-160035-8000.png',
    )
  })

  it('同一秒粘贴多张图也不会重名', () => {
    const now = new Date(2026, 0, 1, 9, 8, 7)
    const a = pastedImageFileName('image/png', now, () => 0.1)
    const b = pastedImageFileName('image/png', now, () => 0.9)
    expect(a).not.toBe(b)
  })

  it('不支持的格式直接抛错', () => {
    expect(() => pastedImageFileName('application/pdf')).toThrow()
  })
})

describe('imageMarkdown', () => {
  it('生成带默认 alt 的图片语法', () => {
    expect(imageMarkdown('assets/a.png')).toBe('![粘贴的图片](assets/a.png)')
  })

  it('转义 alt 里的方括号与反斜杠', () => {
    expect(imageMarkdown('assets/a.png', 'a]b\\c')).toBe('![a\\]b\\\\c](assets/a.png)')
  })
})

describe('normalizeNewlines', () => {
  it('把 CRLF 与单独的 CR 都归一成 LF', () => {
    expect(normalizeNewlines('a\r\nb\rc\nd')).toBe('a\nb\nc\nd')
  })

  it('归一后选区偏移才能按 textarea 的坐标使用', () => {
    const diskText = '# 标题\r\n\r\n正文。\r\n'
    const text = normalizeNewlines(diskText)
    const result = insertImageMarkdown(text, text.length, text.length, '![图](assets/a.png)')
    expect(result.text.endsWith('![图](assets/a.png)')).toBe(true)
    expect(result.text).not.toContain('\r')
  })
})

describe('insertImageMarkdown', () => {
  const snippet = '![图](assets/a.png)'

  it('空文档直接插入', () => {
    const result = insertImageMarkdown('', 0, 0, snippet)
    expect(result.text).toBe(snippet)
    expect(result.caret).toBe(snippet.length)
  })

  it('光标在行中间时前后补空行，让图片独占一段', () => {
    const result = insertImageMarkdown('hello', 5, 5, snippet)
    expect(result.text).toBe(`hello\n\n${snippet}`)
    expect(result.caret).toBe(5 + 2 + snippet.length)
  })

  it('光标在段落下一行行首时补一个换行形成空行', () => {
    const result = insertImageMarkdown('hello\nworld', 6, 6, snippet)
    expect(result.text).toBe(`hello\n\n${snippet}\n\nworld`)
    expect(result.caret).toBe(6 + 1 + snippet.length)
  })

  it('光标已处在空行上时不会多补空行', () => {
    const result = insertImageMarkdown('a\n\nb', 2, 2, snippet)
    expect(result.text).toBe(`a\n\n${snippet}\n\nb`)
    expect(result.caret).toBe(2 + 1 + snippet.length)
  })

  it('有选区时替换选区内容', () => {
    const result = insertImageMarkdown('abc\ndef', 4, 7, snippet)
    expect(result.text).toBe(`abc\n\n${snippet}`)
    expect(result.caret).toBe(4 + 1 + snippet.length)
  })

  it('越界的光标位置会被夹到文本范围内', () => {
    const result = insertImageMarkdown('abc', 99, 99, snippet)
    expect(result.text).toBe(`abc\n\n${snippet}`)
    expect(result.caret).toBe(3 + 2 + snippet.length)
  })

  it('起点大于终点时按选区处理', () => {
    const result = insertImageMarkdown('abc', 2, 1, snippet)
    expect(result.text).toBe(`a\n\n${snippet}\n\nc`)
    expect(result.caret).toBe(1 + 2 + snippet.length)
  })
})

import { describe, expect, it } from 'vitest'
import { hrefAnchor, isAnchorHref, isExternalHref, resolveDocHref } from '../src/lib/links'

describe('外部链接判定', () => {
  it('带协议的地址算外部链接', () => {
    expect(isExternalHref('https://example.com/a.md')).toBe(true)
    expect(isExternalHref('http://example.com')).toBe(true)
    expect(isExternalHref('mailto:me@example.com')).toBe(true)
    expect(isExternalHref('//cdn.example.com/a.md')).toBe(true)
  })

  it('相对路径与纯锚点不算外部链接', () => {
    expect(isExternalHref('./a.md')).toBe(false)
    expect(isExternalHref('../a.md')).toBe(false)
    expect(isExternalHref('guide/a.md')).toBe(false)
    expect(isExternalHref('#section')).toBe(false)
  })

  it('纯锚点单独识别', () => {
    expect(isAnchorHref('#用法')).toBe(true)
    expect(isAnchorHref('a.md#用法')).toBe(false)
  })
})

describe('resolveDocHref', () => {
  it('解析同目录与子目录', () => {
    expect(resolveDocHref('a.md', 'b.md')).toBe('b.md')
    expect(resolveDocHref('docs/a.md', 'b.md')).toBe('docs/b.md')
    expect(resolveDocHref('docs/a.md', 'guide/b.md')).toBe('docs/guide/b.md')
    expect(resolveDocHref('docs/a.md', './guide/../b.md')).toBe('docs/b.md')
  })

  it('向上跳出子目录但不越过库根', () => {
    expect(resolveDocHref('docs/guide/a.md', '../b.md')).toBe('docs/b.md')
    expect(resolveDocHref('a.md', '../b.md')).toBeNull()
    expect(resolveDocHref('docs/a.md', '../../b.md')).toBeNull()
  })

  it('以 / 开头按库根解析', () => {
    expect(resolveDocHref('docs/a.md', '/guide/b.md')).toBe('guide/b.md')
    expect(resolveDocHref('docs/a.md', '/b.md')).toBe('b.md')
  })

  it('反斜杠按分隔符处理，不能绕过越界检查', () => {
    expect(resolveDocHref('docs/a.md', 'guide\\b.md')).toBe('docs/guide/b.md')
    expect(resolveDocHref('docs/a.md', '..\\..\\secret.md')).toBeNull()
  })

  it('剥掉查询串与锚点', () => {
    expect(resolveDocHref('docs/a.md', 'b.md?x=1')).toBe('docs/b.md')
    expect(resolveDocHref('docs/a.md', 'b.md#用法')).toBe('docs/b.md')
    expect(resolveDocHref('docs/a.md', 'b.md?x=1#用法')).toBe('docs/b.md')
  })

  it('百分号编码能还原成中文与空格', () => {
    expect(resolveDocHref('docs/a.md', '%E7%94%A8%E6%B3%95.md')).toBe('docs/用法.md')
    expect(resolveDocHref('docs/a.md', 'my%20note.md')).toBe('docs/my note.md')
  })

  it('外部链接、纯锚点、空链接一律不处理', () => {
    expect(resolveDocHref('a.md', 'https://example.com/b.md')).toBeNull()
    expect(resolveDocHref('a.md', 'mailto:me@example.com')).toBeNull()
    expect(resolveDocHref('a.md', '#用法')).toBeNull()
    expect(resolveDocHref('a.md', '')).toBeNull()
    expect(resolveDocHref('a.md', '   ')).toBeNull()
    expect(resolveDocHref('a.md', '?x=1')).toBeNull()
  })
})

describe('hrefAnchor', () => {
  it('取出并解码锚点', () => {
    expect(hrefAnchor('b.md#用法')).toBe('用法')
    expect(hrefAnchor('b.md#%E7%94%A8%E6%B3%95')).toBe('用法')
    expect(hrefAnchor('b.md')).toBe('')
    expect(hrefAnchor('#')).toBe('')
  })
})
